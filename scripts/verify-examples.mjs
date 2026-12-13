// Installs the packed kit into a scratch copy of each example and checks that `qa test` reports the expected
// passing test counts (and, with --coverage, that `qa coverage` writes reports). Usage:
//   node scripts/verify-examples.mjs [--coverage] [--keep] [example ...]
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const coverage = args.includes("--coverage");
const keep = args.includes("--keep");
const requested = args.filter((arg) => !arg.startsWith("--"));
const examples = requested.length ? requested : readdirSync(path.join(root, "examples"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const skipped = new Set(["node_modules", "bin", "obj", "target", ".qa-kit", "allure-results", "allure-report", "coverage", "test-results"]);

function run(command, commandArgs, cwd) {
  const result = spawnSync(command, commandArgs, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) throw new Error(`${command} ${commandArgs.join(" ")} failed in ${cwd} (exit ${result.status ?? result.error?.message})`);
}

const scratch = mkdtempSync(path.join(os.tmpdir(), "qa-kit-examples-"));
const failures = [];
try {
  run(npm, ["pack", "--silent", "--pack-destination", scratch], root);
  const tarball = path.join(scratch, readdirSync(scratch).find((file) => file.endsWith(".tgz")));
  for (const name of examples) {
    console.log(`\n##### ${name} #####`);
    const project = path.join(scratch, name);
    try {
      cpSync(path.join(root, "examples", name), project, { recursive: true, filter: (source) => !skipped.has(path.basename(source)) });
      run(npm, ["install", "--no-audit", "--no-fund", "--loglevel=error", tarball], project);
      const qa = [path.join(project, "node_modules", "@tosornmo", "qa-kit", "bin", "qa.mjs")];
      run(process.execPath, [...qa, "test"], project);
      const expected = JSON.parse(readFileSync(path.join(project, "expected.json"), "utf8"));
      const status = JSON.parse(readFileSync(path.join(project, ".qa-kit", "test-status.json"), "utf8"));
      for (const [suite, passed] of Object.entries(expected)) {
        const counts = status.suites[suite]?.counts;
        if (counts?.passed !== passed || counts.failed || counts.broken) throw new Error(`${suite}: expected ${passed} passed, got ${JSON.stringify(counts)}`);
      }
      if (coverage && JSON.parse(readFileSync(path.join(project, "package.json"), "utf8")).scripts?.["test:coverage"]) {
        run(process.execPath, [...qa, "coverage"], project);
        if (!existsSync(path.join(project, "coverage")) && !existsSync(path.join(project, "target", "site", "jacoco", "jacoco.xml"))) throw new Error("qa coverage wrote no reports");
      }
      console.log(`PASS ${name}`);
    } catch (error) {
      failures.push(name);
      console.error(`FAIL ${name}: ${error.message}`);
    }
  }
} finally {
  if (keep) console.log(`Scratch kept at ${scratch}`);
  else rmSync(scratch, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`\nFailed examples: ${failures.join(", ")}`);
  process.exit(1);
}
console.log(`\nAll ${examples.length} examples passed.`);
