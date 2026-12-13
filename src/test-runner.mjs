// Runs every configured suite and collects the results in one Allure report.
// All suites run even if an earlier one fails; the exit code is non-zero if any failed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateAllureReport } from "./allure-report.mjs";
import { expandFiles, resolvePackageRoot } from "./config.mjs";
import { acquireLock, assertInactiveRun, lockPath } from "./locks.mjs";
import { pythonExecutable } from "./python.mjs";

const REPORTER = fileURLToPath(new URL("./allure-node-reporter.mjs", import.meta.url));
const REPORT_STEP = "Generating Allure report";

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
    default:
      return { command: suite.command, args: suite.args, env, shell: process.platform === "win32" };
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
        const result = spawnSync(plan.command, plan.args, {
          cwd: config.root, stdio: "inherit", shell: plan.shell ?? false, env: { ...process.env, ...plan.env },
        });
        if (result.error) console.error(result.error.message);
        passed = result.status === 0;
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
