import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { resolvePackageRoot } from "./config.mjs";
import { acquireLock, assertInactiveRun, lockPath } from "./locks.mjs";
import { performanceHistory, writePerformanceAllure } from "./performance-report.mjs";

export { assertInactiveRun } from "./locks.mjs";

const ANALYTICS = /\s*<script async src="https:\/\/www\.googletagmanager\.com\/gtag\/js[^"]*"><\/script>\s*<script>[\s\S]*?gtag\('config'[\s\S]*?<\/script>/g;

export async function mergePerformanceResults(root, resultsDir = "allure-results") {
  const history = performanceHistory(root);
  const latest = history.at(-1);
  if (!latest) return;
  const source = path.join(root, "performance-results", latest.id, "allure-results");
  if (!existsSync(source)) await writePerformanceAllure(latest, path.dirname(source), { history });
  const target = path.resolve(root, resultsDir);
  mkdirSync(target, { recursive: true });
  for (const file of readdirSync(target).filter((name) => name.startsWith("performance-"))) rmSync(path.join(target, file));
  for (const file of readdirSync(source)) {
    if (!/^performance-[a-f0-9]{32}-[\w.-]+$/.test(file) || !statSync(path.join(source, file)).isFile()) throw new Error(`Invalid performance Allure file: ${file}`);
    copyFileSync(path.join(source, file), path.join(target, file));
  }
}

export function stripAnalytics(directory) {
  if (!existsSync(directory)) return;
  for (const name of readdirSync(directory)) {
    const file = path.join(directory, name);
    if (statSync(file).isDirectory()) stripAnalytics(file);
    else if (name.endsWith(".html")) {
      const html = readFileSync(file, "utf8");
      const stripped = html.replace(ANALYTICS, "");
      if (stripped !== html) writeFileSync(file, stripped);
    }
  }
}

export async function generateAllureReport(config) {
  const { root } = config;
  const release = acquireLock(lockPath(config, "allure"), "Allure report generation");
  try {
    assertInactiveRun(lockPath(config, "test"), "Ordinary tests", process.pid);
    assertInactiveRun(lockPath(config, "performance"), "Performance tests", process.pid);
    await mergePerformanceResults(root, config.allure.resultsDir);
    const cli = path.join(resolvePackageRoot(root, "allure"), "cli.js");
    const generated = spawnSync(process.execPath, [cli, "generate", config.allure.resultsDir, "--clean"], { cwd: root, stdio: "inherit" });
    if (generated.error) throw generated.error;
    if (generated.status !== 0) throw new Error(`Allure report generation failed (${generated.status ?? generated.signal}).`);
    stripAnalytics(path.resolve(root, config.allure.reportDir));
  } finally {
    release();
  }
}
