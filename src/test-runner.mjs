// Runs every configured suite and collects the results in one Allure report.
// All suites run even if an earlier one fails; the exit code is non-zero if any failed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateAllureReport } from "./allure-report.mjs";
import { expandFiles, resolvePackageRoot } from "./config.mjs";
import { acquireLock, assertInactiveRun, lockPath } from "./locks.mjs";
import { pythonExecutable } from "./python.mjs";
import { importReports } from "./report-import.mjs";

const REPORTER = fileURLToPath(new URL("./allure-node-reporter.mjs", import.meta.url));
const REPORT_STEP = "Generating Allure report";

const onPath = (name) => spawnSync(name, ["--version"], { stdio: "ignore", shell: process.platform === "win32" }).status === 0;

/** Finds the .NET CLI: QA_DOTNET, then PATH, then the per-user install location used by dotnet-install. */
export function dotnetExecutable() {
  if (process.env.QA_DOTNET) return process.env.QA_DOTNET;
  if (onPath("dotnet")) return "dotnet";
  const local = path.join(os.homedir(), ".dotnet", process.platform === "win32" ? "dotnet.exe" : "dotnet");
  return existsSync(local) ? local : "dotnet";
}

/** Prefers the project's build wrapper (mvnw/gradlew) so builds use the version the project pins. */
function wrapper(root, name) {
  const file = process.platform === "win32" ? `${name}.cmd` : name;
  return existsSync(path.join(root, file)) ? path.join(root, file) : null;
}

const slugify = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "suite";

/** Translates a suite definition into the process to start. Returns { error } when it cannot run. */
export function suiteCommand(config, suite, extraArgs = []) {
  const resultsDir = path.resolve(config.root, config.allure.resultsDir);
  const env = { ...suite.env, ALLURE_RESULTS_DIR: resultsDir, QA_ALLURE_EPIC: suite.epic };
  switch (suite.type) {
    case "node": {
      const files = expandFiles(config.root, suite.files);
      if (!files.length) return { error: `No files match ${suite.files.join(", ")}` };
      return { command: process.execPath, env, args: [
        "--test", "--test-reporter=spec", "--test-reporter-destination=stdout",
        `--test-reporter=${REPORTER}`, "--test-reporter-destination=stdout", ...suite.args, ...files,
      ] };
    }
    case "pytest": {
      const python = pythonExecutable(config.root, config.python.venv);
      if (spawnSync(python, ["-c", "import pytest, allure_pytest"]).status !== 0) {
        return { error: `${python} is missing pytest/allure-pytest. Install them in the project environment.` };
      }
      return { command: python, env, args: ["-m", "pytest", `--alluredir=${resultsDir}`, ...suite.args] };
    }
    case "playwright":
      return { command: process.execPath, env, args: [
        path.join(resolvePackageRoot(config.root, "@playwright/test"), "cli.js"), "test", ...suite.args, ...extraArgs,
      ] };
    case "dotnet": {
      const trxDir = path.join(config.stateDir, "reports", slugify(suite.name));
      const args = suite.args.length ? suite.args : [...(suite.project ? [suite.project] : [])];
      return { command: suite.command ?? dotnetExecutable(), env, clean: trxDir,
        args: ["test", ...args, "--logger", "trx", "--results-directory", trxDir],
        reports: { patterns: [path.relative(config.root, path.join(trxDir, "*.trx")).split(path.sep).join("/")], format: "trx", language: "csharp" } };
    }
    case "maven": {
      const mvn = wrapper(config.root, "mvnw");
      return { command: suite.command ?? mvn ?? "mvn", args: suite.args.length ? suite.args : ["-B", "test"], env,
        shell: process.platform === "win32",
        reports: { patterns: suite.reports ?? ["**/target/surefire-reports/TEST-*.xml"], format: "junit", language: "java" } };
    }
    case "gradle": {
      const gradle = wrapper(config.root, "gradlew");
      return { command: suite.command ?? gradle ?? "gradle", args: suite.args.length ? suite.args : ["test"], env,
        shell: process.platform === "win32",
        reports: { patterns: suite.reports ?? ["**/build/test-results/**/TEST-*.xml"], format: "junit", language: "java" } };
    }
    default:
      return { command: suite.command, args: suite.args, env, shell: process.platform === "win32",
        ...(suite.reports ? { reports: { patterns: suite.reports, format: suite.format ?? "junit", language: suite.language } } : {}) };
  }
}

export function countResults(resultsDir, suite) {
  const counts = { passed: 0, failed: 0, broken: 0, skipped: 0 };
  if (!existsSync(resultsDir)) return counts;
  for (const file of readdirSync(resultsDir).filter((name) => name.endsWith("-result.json") && !name.startsWith("performance-"))) {
    const result = JSON.parse(readFileSync(path.join(resultsDir, file), "utf8"));
    const belongs = result.labels?.some((item) => (item.name === "epic" && item.value === suite.epic)
      || (suite.type === "playwright" && item.name === "framework" && item.value === "playwright"));
    if (belongs && Object.hasOwn(counts, result.status)) counts[result.status]++;
  }
  return counts;
}

export async function runTests(config, { extraArgs = [], only } = {}) {
  const suites = only ? config.suites.filter((suite) => only.includes(suite.name)) : config.suites;
  if (!suites.length) throw new Error(only ? `No suites named ${only.join(", ")}` : "qa.config has no suites.");
  assertInactiveRun(lockPath(config, "performance"), "Performance tests");
  assertInactiveRun(lockPath(config, "allure"), "Allure report generation");
  const releaseLock = acquireLock(lockPath(config, "test"), "Another test run");
  const statusFile = path.join(config.stateDir, "test-status.json");
  const resultsDir = path.resolve(config.root, config.allure.resultsDir);
  const status = {
    state: "running", startedAt: new Date().toISOString(),
    suites: Object.fromEntries([...suites.map((suite) => suite.name), REPORT_STEP].map((name) => [name, { state: "pending" }])),
  };
  const save = () => {
    writeFileSync(`${statusFile}.tmp`, JSON.stringify(status, null, 2));
    renameSync(`${statusFile}.tmp`, statusFile);
  };
  const interrupted = () => {
    if (status.state === "running") {
      status.state = "interrupted";
      status.finishedAt = new Date().toISOString();
      save();
    }
    releaseLock();
  };
  process.on("exit", interrupted);
  try {
    rmSync(resultsDir, { recursive: true, force: true });
    mkdirSync(resultsDir, { recursive: true });
    save();
    const outcomes = {};
    for (const suite of suites) {
      status.suites[suite.name] = { state: "running" };
      save();
      console.log(`\n=== ${suite.name} ===`);
      const plan = suiteCommand(config, suite, suite.type === "playwright" ? extraArgs : []);
      let passed = false;
      if (plan.error) console.error(plan.error);
      else {
        if (plan.clean) rmSync(plan.clean, { recursive: true, force: true });
        // File systems store mtimes with coarse precision; allow a small margin so fresh reports are never skipped.
        const startedAt = Date.now() - 2000;
        const result = spawnSync(plan.command, plan.args, {
          cwd: config.root, stdio: "inherit", shell: plan.shell ?? false, env: { ...process.env, ...plan.env },
        });
        if (result.error) console.error(result.error.message);
        passed = result.status === 0;
        if (plan.reports) {
          const imported = importReports({ root: config.root, ...plan.reports, since: startedAt, resultsDir, epic: suite.epic });
          console.log(`Imported ${imported} ${plan.reports.format.toUpperCase()} test results into Allure.`);
          if (!imported) {
            console.error(`No test reports matched ${plan.reports.patterns.join(", ")}; treating the suite as failed.`);
            passed = false;
          }
        }
      }
      outcomes[suite.name] = passed;
      status.suites[suite.name] = { state: passed ? "passed" : "failed", counts: countResults(resultsDir, suite) };
      save();
    }

    console.log("\n=== Allure report ===");
    status.suites[REPORT_STEP] = { state: "running" };
    save();
    let generated = false;
    try { await generateAllureReport(config); generated = true; }
    catch (error) { console.error(error.message); }
    status.suites[REPORT_STEP] = { state: generated ? "passed" : "failed" };

    console.log("\n=== Summary ===");
    for (const [suite, passed] of Object.entries(outcomes)) console.log(`${passed ? "PASS" : "FAIL"}  ${suite}`);
    if (generated) console.log(`\nReport: ${path.resolve(config.root, config.allure.reportDir, "index.html")}`);
    const passed = Object.values(outcomes).every(Boolean) && generated;
    status.state = passed ? "passed" : "failed";
    status.finishedAt = new Date().toISOString();
    save();
    return passed;
  } finally {
    process.off("exit", interrupted);
    interrupted();
  }
}
