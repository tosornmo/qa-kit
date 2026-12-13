import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { performanceCharts, performanceHistory, writePerformanceAllure } from "../src/performance-report.mjs";
import { assertInactiveRun, generateAllureReport, mergePerformanceResults } from "../src/allure-report.mjs";
import { networkProfiles, summarizePerformance } from "../src/performance-metrics.mjs";
import { normalizeConfig } from "../src/config.mjs";

const projectConfig = (root) => normalizeConfig({ name: "Report test" }, root);
function fakeAllure(root, source) {
  const cli = path.join(root, "node_modules", "allure");
  mkdirSync(cli, { recursive: true });
  writeFileSync(path.join(cli, "package.json"), '{"name":"allure","main":"cli.js"}');
  writeFileSync(path.join(cli, "cli.js"), source);
}

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-performance-report-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const samples = ["baseline", "slow"].map((profile, index) => ({
    profile, iteration: 1, state: "passed", start: 1000, stop: 2000,
    metrics: { createTask: 100 + index * 200 },
    checks: [{ name: "Task +1", before: 0, expected: 1, actual: 1, expectedType: "number", actualType: "number", state: "passed" }],
    calibration: { latencyMs: 1 + index * 200, effectiveDownloadMbps: 20 - index * 18, effectiveUploadMbps: 10 - index * 9.5 },
    requests: [], requestSummary: { total: 0, failed: 0, canceled: 0, timings: null },
  }));
  const result = { id: "a".repeat(32), startedAt: "2026-12-12T12:00:00.000Z", finishedAt: "2026-12-12T12:01:00.000Z",
    state: "passed", conditions: { baseline: networkProfiles.baseline, slow: networkProfiles.slow }, samples,
    summaries: summarizePerformance(samples) };
  const directory = path.join(root, "performance-results", result.id);
  mkdirSync(directory, { recursive: true });
  for (const sample of samples) writeFileSync(path.join(directory, `${sample.profile}-1-createTask.png`), Buffer.from("screenshot"));
  const save = () => writeFileSync(path.join(directory, "summary.json"), JSON.stringify(result));
  save();
  return { root, directory, result, save };
}

const render = async (charts) => Object.fromEntries(Object.keys(charts).map((name) => [name, Buffer.from(`PNG ${name}`)]));

test("performance charts show numeric comparisons, observed calibration and real run history", (t) => {
  const { result } = fixture(t);
  const previous = { ...result, id: "b".repeat(32), startedAt: "2026-12-11T12:00:00.000Z" };
  const failed = { ...result, id: "c".repeat(32), state: "failed" };
  const charts = performanceCharts(result, [previous, failed, result]);
  assert.match(charts.comparison, /median 300\.00; p95 300\.00; n=1; delta 200\.00/);
  assert.match(charts.calibration, /median 201\.00; p95 201\.00; n=1/);
  assert.match(charts.calibration, /Configured: baseline: unrestricted; slow: 2/);
  assert.match(charts.trends, /2026-12-11T12:00:00\.000Z/);
  assert.ok(!charts.trends.includes(failed.id), "Failed runs must not enter trend graphs");
  assert.match(charts.trends, /medianMs 300\.00 ms; n=1/);
  const invalid = { ...result, samples: [{ ...result.samples[0], calibration: { latencyMs: "1" } }] };
  assert.throws(() => performanceCharts(invalid, []), /finite/);
});

test("Allure export includes screenshots, typed checks, graphs and failed-sample evidence", async (t) => {
  const { directory, result } = fixture(t);
  result.state = "failed";
  result.error = "Task count mismatch";
  result.samples[1].state = "failed";
  Object.assign(result.samples[1].checks[0], { actual: "1", actualType: "string", state: "failed" });
  result.samples[1].error = "Expected number; received string";
  result.summaries = summarizePerformance(result.samples);
  await writePerformanceAllure(result, directory, { render });
  const output = path.join(directory, "allure-results");
  const records = readdirSync(output).filter((name) => name.endsWith("-result.json")).map((name) => JSON.parse(readFileSync(path.join(output, name))));
  assert.equal(records.length, 3);
  const summary = records.find((record) => record.name === "Performance graphs and run summary");
  assert.equal(summary.status, "failed");
  assert.equal(summary.attachments.filter((item) => item.type === "image/png").length, 3);
  const failed = records.find((record) => record.name === "slow / sample 1");
  assert.equal(failed.status, "failed");
  assert.match(failed.steps[1].name, /before=0, expected=1 \(number\), actual="1" \(string\)/);
  assert.equal(failed.steps[1].status, "failed");
  for (const record of records) {
    for (const attachment of [...record.attachments, ...record.steps.flatMap((step) => step.attachments || [])]) {
      assert.ok(existsSync(path.join(output, attachment.source)), attachment.source);
    }
  }
  const evidence = failed.attachments[0];
  assert.equal(JSON.parse(readFileSync(path.join(output, evidence.source))).checks[0].actual, "1");
});

test("report regeneration preserves ordinary results and imports only the latest performance run", async (t) => {
  const { root, directory, result } = fixture(t);
  await writePerformanceAllure(result, directory, { render });
  const target = path.join(root, "allure-results");
  mkdirSync(target);
  writeFileSync(path.join(target, "ordinary-result.json"), '{"status":"passed"}');
  writeFileSync(path.join(target, "performance-old-result.json"), "old");
  await mergePerformanceResults(root);
  const before = readdirSync(target).sort();
  await mergePerformanceResults(root);
  assert.deepEqual(readdirSync(target).sort(), before, "Reimporting must not duplicate tests");
  assert.equal(readFileSync(path.join(target, "ordinary-result.json"), "utf8"), '{"status":"passed"}');
  assert.equal(existsSync(path.join(target, "performance-old-result.json")), false);
  fakeAllure(root, `const fs = require("node:fs"); fs.mkdirSync("allure-report/awesome", {recursive:true});
fs.writeFileSync("allure-report/awesome/index.html", '<h1>Report</h1><script async src="https://www.googletagmanager.com/gtag/js?id=test"></script><script>gtag(\\'config\\', \\'test\\')</script>');`);
  await generateAllureReport(projectConfig(root));
  assert.equal(readFileSync(path.join(root, "allure-report", "awesome", "index.html"), "utf8"), "<h1>Report</h1>");
  assert.equal(existsSync(path.join(root, ".qa-kit", "allure.lock")), false);
});

test("report failures release their lock and active generators never mutate results", async (t) => {
  const { root, directory, result } = fixture(t);
  await writePerformanceAllure(result, directory, { render });
  const lock = path.join(root, ".qa-kit", "allure.lock");
  mkdirSync(path.dirname(lock));
  writeFileSync(lock, String(process.pid));
  await assert.rejects(generateAllureReport(projectConfig(root)), /generation is active/);
  assert.equal(existsSync(path.join(root, "allure-results")), false);
  assert.throws(() => assertInactiveRun(lock, "Ordinary tests"), /Ordinary tests is active/);
  rmSync(lock);
  fakeAllure(root, "process.exit(2)");
  await assert.rejects(generateAllureReport(projectConfig(root)), /generation failed \(2\)/);
  assert.equal(existsSync(lock), false);
});

test("standalone report generation rejects another live test run before merging results", async (t) => {
  const { root } = fixture(t);
  const runner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  await once(runner, "spawn");
  t.after(async () => { runner.kill(); await once(runner, "close"); });
  const state = path.join(root, ".qa-kit");
  mkdirSync(state);
  writeFileSync(path.join(state, "test.lock"), String(runner.pid));
  await assert.rejects(generateAllureReport(projectConfig(root)), /Ordinary tests is active/);
  assert.equal(existsSync(path.join(root, "allure-results")), false);
  assert.equal(existsSync(path.join(state, "allure.lock")), false);
});

test("history excludes unfinished runs and a passed sample cannot silently lose its screenshot", async (t) => {
  const { root, directory, result, save } = fixture(t);
  const incomplete = path.join(root, "performance-results", "d".repeat(32));
  mkdirSync(incomplete);
  writeFileSync(path.join(incomplete, "summary.json"), JSON.stringify({ state: "running" }));
  assert.deepEqual(performanceHistory(root).map((run) => run.id), [result.id]);
  rmSync(path.join(directory, "baseline-1-createTask.png"));
  await assert.rejects(writePerformanceAllure(result, directory, { render }), /Missing performance screenshot/);
  result.state = "failed"; result.samples[0].state = "failed"; save();
  await writePerformanceAllure(result, directory, { render });
  const records = readdirSync(path.join(directory, "allure-results")).filter((name) => name.endsWith("-result.json"))
    .map((name) => JSON.parse(readFileSync(path.join(directory, "allure-results", name))));
  assert.equal(records.find((record) => record.name === "baseline / sample 1").steps[0].status, "broken");
});
