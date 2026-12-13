import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium, expect as playwrightExpect } from "@playwright/test";
import { generateAllureReport } from "./allure-report.mjs";
import { acquireLock, assertInactiveRun, lockPath } from "./locks.mjs";
import { waitForValue } from "./playwright/evidence.mjs";
import { pythonExecutable } from "./python.mjs";
import { distribution, networkConditions, networkProfiles, performanceOptions, summarizePerformance } from "./performance-metrics.mjs";
import { performanceHistory, writePerformanceAllure } from "./performance-report.mjs";

const expect = playwrightExpect.configure({ timeout: 30_000 });

function launch({ command, args = [], env = {} }, root, signal) {
  const child = spawn(command, args, { cwd: root, stdio: "inherit", signal, env: { ...process.env, ...env } });
  const record = { child, done: false, error: null };
  record.finished = new Promise((resolve) => {
    child.once("error", (error) => { record.error = error; });
    child.once("close", (code) => { record.done = true; record.code = code; resolve(); });
  });
  return record;
}

async function ready(record, url, signal) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    if (record.done) throw record.error || new Error(`Performance server exited ${record.code} before becoming ready`);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return;
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== "TimeoutError") throw error;
    }
    await delay(200, undefined, { signal });
  }
  throw new Error(`Performance server did not become ready: ${url}`);
}

async function freePort(port) {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  await new Promise((resolve) => server.close(resolve));
}

async function sample(browser, journey, { baseURL, profile, iteration, directory, signal, viewport }) {
  const context = await browser.newContext({ viewport, baseURL });
  const result = { profile, iteration, state: "running", start: Date.now(), metrics: {}, checks: [], requests: [] };
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const cdp = await context.newCDPSession(page);
  const requests = new Map();
  cdp.on("Network.requestWillBeSent", (event) => {
    const url = new URL(event.request.url);
    if (url.origin === new URL(baseURL).origin && (journey.trackRequest ?? ((path) => path.startsWith("/api/")))(url.pathname)) {
      requests.set(event.requestId, { path: url.pathname, method: event.request.method, start: event.timestamp });
    }
  });
  cdp.on("Network.responseReceived", (event) => {
    const request = requests.get(event.requestId);
    if (request) request.status = event.response.status;
  });
  cdp.on("Network.loadingFinished", (event) => {
    const request = requests.get(event.requestId);
    if (request) {
      result.requests.push({ path: request.path, method: request.method, status: request.status,
        durationMs: (event.timestamp - request.start) * 1000, bytes: event.encodedDataLength });
      requests.delete(event.requestId);
    }
  });
  cdp.on("Network.loadingFailed", (event) => {
    const request = requests.get(event.requestId);
    if (request) {
      result.requests.push({ path: request.path, method: request.method, error: event.errorText, canceled: Boolean(event.canceled) });
      requests.delete(event.requestId);
    }
  });
  const check = (name, before, expected, actual) => {
    const evidence = { name, before, expected, actual, expectedType: typeof expected, actualType: typeof actual,
      state: "failed" };
    result.checks.push(evidence);
    expect(actual, name).toStrictEqual(expected);
    evidence.state = "passed";
  };
  const measure = async (name, action, highlight) => {
    if (!/^[A-Za-z][\w-]{0,63}$/.test(name)) throw new Error(`Invalid metric name "${name}": use letters, digits, _ or -.`);
    signal.throwIfAborted();
    const start = performance.now();
    await action();
    result.metrics[name] = performance.now() - start;
    const originalStyle = await highlight.getAttribute("style");
    await highlight.evaluate((element) => { element.style.outline = "3px solid #e87500"; element.style.outlineOffset = "3px"; });
    try {
      await page.screenshot({ path: path.join(directory, `${profile}-${iteration}-${name}.png`), fullPage: true });
    } finally {
      await highlight.evaluate((element, style) => {
        if (style === null) element.removeAttribute("style");
        else element.setAttribute("style", style);
      }, originalStyle);
    }
  };
  const loadedCount = async (locator) => {
    const { value } = await waitForValue(async () => {
      const text = await locator.textContent();
      return /^\d+$/.test(text?.trim() || "") ? Number(text) : null;
    }, (value) => Number.isSafeInteger(value));
    expect(Number.isSafeInteger(value)).toBe(true);
    return value;
  };
  // `state` is shared between run() and cleanup() so journeys can remove the data they created.
  const ctx = { page, context, cdp, profile, iteration, baseURL, expect, measure, check, loadedCount, waitForValue, state: {} };
  try {
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", networkConditions(networkProfiles[profile]));
    await page.goto("/__performance/page");
    result.calibration = await page.evaluate(async () => {
      const timed = async (url, options) => {
        const start = performance.now();
        const response = await fetch(url, options);
        if (!response.ok) throw new Error(`Calibration returned HTTP ${response.status}`);
        const body = await response.arrayBuffer();
        return { durationMs: performance.now() - start, body };
      };
      const ping = await timed("/__performance/ping");
      const download = await timed("/__performance/download");
      const upload = await timed("/__performance/upload", { method: "POST", body: new Uint8Array(128 * 1024) });
      const uploadedBytes = JSON.parse(new TextDecoder().decode(upload.body)).bytes;
      return {
        latencyMs: ping.durationMs,
        downloadedBytes: download.body.byteLength, uploadedBytes,
        downloadMs: download.durationMs, uploadMs: upload.durationMs,
        effectiveDownloadMbps: download.body.byteLength * 8 / download.durationMs / 1000,
        effectiveUploadMbps: uploadedBytes * 8 / upload.durationMs / 1000,
      };
    });
    check("Calibration download bytes", null, 256 * 1024, result.calibration.downloadedBytes);
    check("Calibration upload bytes", null, 128 * 1024, result.calibration.uploadedBytes);

    await journey.run(ctx);
    const failures = result.requests.filter((request) => request.status >= 400 || (request.error && !request.canceled)).length;
    check("No failed API requests", null, 0, failures);
    result.state = "passed";
  } catch (error) {
    result.state = "failed";
    result.error = error.message;
  } finally {
    try {
      await journey.cleanup?.(ctx);
    } catch (error) {
      result.state = "failed";
      result.error = `${result.error ? `${result.error}; ` : ""}Sample cleanup failed: ${error.message}`;
    } finally {
      await context.close();
    }
    const timings = result.requests.filter((request) => request.durationMs !== undefined).map((request) => request.durationMs);
    result.requestSummary = {
      total: result.requests.length,
      failed: result.requests.filter((request) => request.status >= 400 || (request.error && !request.canceled)).length,
      canceled: result.requests.filter((request) => request.canceled).length,
      timings: timings.length ? distribution(timings) : null,
    };
    result.stop = Date.now();
  }
  return result;
}

export function performanceHtml(result) {
  const escape = (value) => String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
  return `<!doctype html><meta charset="utf-8"><title>Performance report</title>
<style>body{font:15px system-ui;max-width:1100px;margin:30px auto}table{border-collapse:collapse}td,th{padding:10px;border:1px solid #ccc}</style>
<h1>Performance: ${escape(result.state)}</h1><p>Browser bandwidth/latency emulation. No jitter or load testing. Timing is report-only; correctness failures fail the run.
Small samples make p95 exploratory. Cold login screen has cache disabled; later actions use a warm browser.</p>
<p>${escape(result.error || "")}</p><a href="summary.json">Download raw measurements and correctness evidence</a>
<h2>Action-to-ready timings (milliseconds)</h2><table><tr><th>Profile</th><th>Journey</th><th>Samples</th><th>Median</th><th>p95</th><th>Baseline delta</th></tr>
${result.summaries.map((row) => `<tr>${[row.profile, row.metric, row.samples, row.medianMs.toFixed(1), row.p95Ms.toFixed(1), row.deltaMs?.toFixed(1) ?? "n/a"].map((value) => `<td>${escape(value)}</td>`).join("")}</tr>`).join("")}</table>
<h2>Configured conditions and measured calibration</h2><pre>${escape(JSON.stringify(result.conditions, null, 2))}</pre>
${result.samples.map((sample) => `<h3>${escape(sample.profile)} / ${sample.iteration}: ${sample.state}</h3>
<pre>${escape(JSON.stringify({ calibration: sample.calibration, apiRequests: sample.requestSummary, checks: sample.checks, error: sample.error }, null, 2))}</pre>
${Object.keys(sample.metrics).map((metric) => `<a href="${sample.profile}-${sample.iteration}-${metric}.png">${escape(metric)} screenshot</a> `).join("")}`).join("")}`;
}

export async function runPerformance(config, { profile = "all", repeats, log = console.log } = {}) {
  if (!config.performance) throw new Error("Performance tests are not configured in qa.config (performance).");
  const { root } = config;
  const settings = config.performance;
  const options = performanceOptions(profile, repeats);
  const journey = await import(pathToFileURL(path.resolve(root, settings.journey)).href);
  if (typeof journey.run !== "function") throw new Error(`${settings.journey} must export an async run(ctx) function.`);
  assertInactiveRun(lockPath(config, "test"), "Ordinary tests");
  const id = randomUUID().replaceAll("-", "");
  const directory = path.join(root, "performance-results", id);
  const release = acquireLock(lockPath(config, "performance"), "Another performance run");
  try {
    assertInactiveRun(lockPath(config, "test"), "Ordinary tests");
    assertInactiveRun(lockPath(config, "allure"), "Allure report generation");
  } catch (error) {
    release();
    throw error;
  }
  const baseURL = settings.baseURL ?? `http://127.0.0.1:${settings.webPort}`;
  const steps = await settings.servers({
    root, runId: id, apiPort: settings.apiPort, webPort: settings.webPort, outDir: path.join(directory, "dist"),
    python: () => pythonExecutable(root, config.python.venv),
  });
  mkdirSync(directory, { recursive: true });
  const result = { id, state: "running", pid: process.pid, startedAt: new Date().toISOString(),
    context: { profile, profiles: options.profiles, repeats: options.repeats },
    conditions: Object.fromEntries(options.profiles.map((name) => [name, networkProfiles[name]])),
    total: options.profiles.length * options.repeats, completed: 0, samples: [], summaries: [] };
  const save = () => {
    result.summaries = summarizePerformance(result.samples);
    for (const [name, contents] of [["report.html", performanceHtml(result)], ["summary.json", JSON.stringify(result, null, 2)]]) {
      writeFileSync(path.join(directory, `${name}.tmp`), contents);
      renameSync(path.join(directory, `${name}.tmp`), path.join(directory, name));
    }
  };
  const abort = new AbortController();
  const processes = [];
  let browser;
  const interrupt = () => {
    abort.abort(new Error("Performance run interrupted"));
    if (browser) browser.close().catch((error) => console.error(`Unable to close performance browser: ${error.message}`));
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  save();
  try {
    await freePort(settings.apiPort);
    await freePort(settings.webPort);
    // Steps without a `ready` URL (builds) must finish; steps with one are servers kept running for the samples.
    for (const step of steps) {
      const record = launch(step, root, abort.signal);
      if (!step.ready) {
        await record.finished;
        if (record.code !== 0) throw record.error || new Error(`${step.name ?? step.command} failed (exit ${record.code}).`);
        continue;
      }
      processes.push(record);
      await ready(record, step.ready, abort.signal);
    }
    browser = await chromium.launch();
    for (const name of options.profiles) {
      for (let iteration = 1; iteration <= options.repeats; iteration++) {
        const measured = await sample(browser, journey, {
          baseURL, profile: name, iteration, directory, signal: abort.signal, viewport: settings.viewport ?? { width: 1440, height: 900 },
        });
        result.samples.push(measured);
        result.completed++;
        save();
        log(`[${name} ${iteration}/${options.repeats}] ${measured.state}: ${JSON.stringify(measured.metrics)}`);
        if (measured.state !== "passed") throw new Error(measured.error);
      }
    }
    result.state = "passed";
  } catch (error) {
    result.state = "failed";
    result.error = error.message;
    console.error(`Performance tests failed: ${error.message}`);
  } finally {
    try {
      if (browser) await browser.close();
      for (const record of processes.reverse()) {
        if (!record.done) record.child.kill("SIGTERM");
        await record.finished;
      }
      await settings.cleanup?.({ root, runId: id });
      await rm(path.join(directory, "dist"), { recursive: true, force: true });
    } catch (error) {
      result.state = "failed";
      result.error = `Performance cleanup failed: ${error.message}`;
      console.error(result.error);
    } finally {
      process.removeListener("SIGINT", interrupt);
      process.removeListener("SIGTERM", interrupt);
      result.finishedAt = new Date().toISOString();
      let graphImages;
      try {
        save();
        graphImages = await writePerformanceAllure(result, directory, { history: performanceHistory(root) });
        await generateAllureReport(config);
        log(`Allure Performance suite: ${path.join(root, config.allure.reportDir, "awesome", "index.html")}`);
      } catch (error) {
        result.state = "failed";
        result.error = `${result.error ? `${result.error}; ` : ""}Performance reporting failed: ${error.message}`;
        console.error(result.error);
        save();
        if (graphImages) await writePerformanceAllure(result, directory, { history: performanceHistory(root), render: async () => graphImages });
      } finally {
        release();
      }
      log(`Performance report: ${path.join(directory, "report.html")}`);
    }
  }
  return result;
}
