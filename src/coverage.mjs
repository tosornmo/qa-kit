import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expandFiles, resolvePackageRoot } from "./config.mjs";
import { E2E_COVERAGE_ENV, e2eCoverageReport } from "./e2e-coverage.mjs";
import { pythonExecutable } from "./python.mjs";

// The Sonar scanner runs in Docker with the repository mounted elsewhere, so report paths must be repository-relative.
export function relativeLcov(lcov, root) {
  const prefix = path.resolve(root) + path.sep;
  return lcov.replace(/^SF:(.*)$/gm, (line, file) => {
    const resolved = path.resolve(root, file);
    return resolved.startsWith(prefix) ? `SF:${path.relative(root, resolved).split(path.sep).join("/")}` : line;
  });
}

function run(command, args, root, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${args.slice(0, 2).join(" ")} failed (exit ${result.status ?? result.signal})`);
}

/**
 * Produces LCOV for node:test and E2E browser coverage, plus Cobertura XML for Python (unit and E2E API runs combined).
 * Configure under `coverage.node`, `coverage.python` and `coverage.e2e` in qa.config.mjs.
 */
export async function generateCoverage(config, { e2e = true } = {}) {
  const { root, coverage } = config;
  const output = path.resolve(root, coverage.dir);
  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });
  const reports = {};

  if (coverage.node) {
    const files = expandFiles(root, coverage.node.files);
    if (!files.length) throw new Error(`coverage.node.files matched no tests: ${coverage.node.files.join(", ")}`);
    reports.lcov = path.join(output, "lcov.info");
    run(process.execPath, [
      "--test", "--experimental-test-coverage",
      ...(coverage.node.include ?? []).map((glob) => `--test-coverage-include=${glob}`),
      ...(coverage.node.exclude ?? []).map((glob) => `--test-coverage-exclude=${glob}`),
      "--test-reporter=dot", "--test-reporter-destination=stdout",
      "--test-reporter=lcov", `--test-reporter-destination=${reports.lcov}`,
      ...files,
    ], root);
    writeFileSync(reports.lcov, relativeLcov(readFileSync(reports.lcov, "utf8"), root));
  }

  const python = coverage.python && pythonExecutable(root, config.python.venv);
  const rcfile = coverage.python && `--rcfile=${path.resolve(root, coverage.python.rcfile ?? ".coveragerc")}`;
  if (python) {
    run(python, ["-m", "coverage", "run", rcfile, "--parallel-mode", "-m", "pytest", "-q", "-p", "no:cacheprovider", ...(coverage.python.args ?? [])], root);
  }

  if (e2e && coverage.e2e) {
    // The project's Playwright config reads QA_E2E_COVERAGE to run its servers under coverage.
    run(process.execPath, [path.join(resolvePackageRoot(root, "@playwright/test"), "cli.js"), "test", ...(coverage.e2e.args ?? [])], root,
      { ...process.env, [E2E_COVERAGE_ENV]: "1", QA_PROJECT_ROOT: root });
    await e2eCoverageReport(config, { logging: "error" }).generate();
    reports.e2eLcov = path.join(output, "e2e", "lcov.info");
    if (!existsSync(reports.e2eLcov)) throw new Error("E2E coverage produced no LCOV. Do the specs import test from @tosornmo/qa-kit/playwright?");
    writeFileSync(reports.e2eLcov, relativeLcov(readFileSync(reports.e2eLcov, "utf8"), root));
  }

  if (python) {
    run(python, ["-m", "coverage", "combine", rcfile, "--quiet"], root);
    reports.python = path.join(output, "python.xml");
    run(python, ["-m", "coverage", "xml", rcfile, "-o", reports.python], root);
  }
  return reports;
}
