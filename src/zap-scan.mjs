import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { resolvePackageRoot } from "./config.mjs";
import { dockerAvailability, dockerExecutable } from "./security-tools.mjs";

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.once("error", (error) => {
      if (command === dockerExecutable() && error.code === "ENOENT") {
        reject(new Error("Docker was not found. Install and start Docker Desktop or Docker Engine."));
      } else {
        reject(error);
      }
    });
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(command)} failed (${signal ? `signal ${signal}` : `exit ${code}`})`));
    });
  });
}

export function zapApi(key, origin = "http://127.0.0.1:8098") {
  return async (pathname, parameters = {}) => {
    const url = new URL(pathname, origin);
    for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
    const response = await new Promise((resolve, reject) => {
      const request = http.get(url, {
        headers: { Host: "zap", "X-ZAP-API-Key": key },
        signal: AbortSignal.timeout(5_000),
      }, resolve);
      request.once("error", reject);
    });
    if (response.statusCode < 200 || response.statusCode >= 300) {
      response.resume();
      throw new Error(`ZAP API ${pathname} returned HTTP ${response.statusCode}`);
    }
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString("utf8");
    return { json: async () => JSON.parse(body), text: async () => body };
  };
}

async function waitForZap(request, signal) {
  const deadline = Date.now() + 120_000;
  let lastError;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const version = await (await request("/JSON/core/view/version/")).json();
      if (typeof version.version !== "string") throw new Error("ZAP returned an invalid version response");
      return;
    } catch (error) {
      if (!["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH"].includes(error.code) && error.name !== "AbortError") throw error;
      lastError = error;
    }
    await delay(500, undefined, { signal });
  }
  throw new Error("ZAP did not become ready within 120 seconds", { cause: lastError });
}

export async function waitForPassiveScan(readQueue, { timeout = 60_000, interval = 250, signal } = {}) {
  const deadline = Date.now() + timeout;
  while (true) {
    signal?.throwIfAborted();
    const count = await readQueue();
    if (!/^\d+$/.test(String(count))) throw new Error("ZAP returned an invalid passive scan queue size");
    if (Number(count) === 0) return;
    if (Date.now() >= deadline) throw new Error("ZAP passive scanning did not finish in time");
    await delay(Math.min(interval, Math.max(0, deadline - Date.now())), undefined, { signal });
  }
}

/** Each required request must have been proxied with HTTP 200; `bearer: true` also requires a Bearer token. */
export function verifyProxiedRequests(messages, target, required) {
  if (!Array.isArray(messages)) throw new Error("ZAP returned an invalid message list");
  const seen = new Set();
  for (const message of messages) {
    const header = message.requestHeader;
    if (typeof header !== "string" || typeof message.responseHeader !== "string") continue;
    const [method, requestUrl] = header.split(/\r?\n/, 1)[0].split(" ");
    if (!requestUrl || !URL.canParse(requestUrl, target)) continue;
    const url = new URL(requestUrl, target);
    if (url.origin !== target || !/^HTTP\/\d(?:\.\d)? 200(?:\s|$)/.test(message.responseHeader)) continue;
    required.forEach((request, index) => {
      if (method === request.method.toUpperCase() && url.pathname === request.path
        && (!request.bearer || /^authorization:\s*Bearer\s+\S+/im.test(header))) seen.add(index);
    });
  }
  const missing = required.filter((_, index) => !seen.has(index));
  if (missing.length) {
    const names = missing.map((request) => `${request.method.toUpperCase()} ${request.path}${request.bearer ? " (authenticated)" : ""}`);
    throw new Error(`ZAP did not observe successful ${names.join(", ")}; no report was produced`);
  }
}

export function zapEndpoints(config) {
  return {
    proxy: `http://127.0.0.1:${config.zap.port}`,
    target: `http://host.docker.internal:${config.zap.targetPort}`,
  };
}

export async function zapScan(config) {
  if (!config.zap) throw new Error("ZAP is not configured in qa.config (zap).");
  const { root } = config;
  const { proxy, target } = zapEndpoints(config);
  const docker = await dockerAvailability();
  if (!docker.available) throw new Error(docker.reason);
  const id = randomUUID().replaceAll("-", "");
  const container = `qa-kit-zap-${id}`;
  const key = randomBytes(24).toString("hex");
  const abort = new AbortController();
  const interrupt = () => abort.abort(new Error("Security scan interrupted"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  let started = false;
  let summary;
  const startedAt = new Date().toISOString();

  try {
    const args = [
      "run", "--detach", "--rm", "--name", container,
      "--publish", `127.0.0.1:${config.zap.port}:8080`,
    ];
    if (process.platform === "linux") args.push("--add-host", "host.docker.internal:host-gateway");
    args.push(
      "ghcr.io/zaproxy/zaproxy:stable", "zap.sh", "-daemon", "-silent", "-host", "0.0.0.0", "-port", "8080",
      "-config", "api.addrs.addr.name=.*", "-config", "api.addrs.addr.regex=true",
      "-config", `api.key=${key}`,
    );
    await run(dockerExecutable(), args, { signal: abort.signal });
    started = true;
    const request = zapApi(key, proxy);
    await waitForZap(request, abort.signal);
    const mode = await (await request("/JSON/core/action/setMode/", { mode: "safe" })).json();
    if (mode.Result !== "OK") throw new Error("Could not put ZAP in safe mode");
    const scanners = await (await request("/JSON/pscan/view/scanners/")).json();
    if (!Array.isArray(scanners.scanners) || !scanners.scanners.some((scanner) => String(scanner.enabled) === "true")) {
      throw new Error("ZAP has no enabled passive scanning rules");
    }

    await run(process.execPath, [
      path.join(resolvePackageRoot(root, "@playwright/test"), "cli.js"), "test", "--config", config.zap.playwrightConfig,
    ], { cwd: root, env: { ...process.env, QA_ZAP_RUN_ID: id, QA_ZAP_PROXY: proxy, QA_ZAP_TARGET: target, QA_ZAP_TARGET_PORT: String(config.zap.targetPort) }, signal: abort.signal });

    const result = await (await request("/JSON/core/view/messages/", {
      baseurl: target, start: "0", count: "10000",
    })).json();
    verifyProxiedRequests(result.messages, target, config.zap.requiredRequests);
    await waitForPassiveScan(async () => {
      const queue = await (await request("/JSON/pscan/view/recordsToScan/")).json();
      return queue.recordsToScan;
    }, { signal: abort.signal });

    const alerts = await (await request("/JSON/alert/view/alerts/", { baseurl: target, start: "0", count: "10000" })).json();
    if (!Array.isArray(alerts.alerts)) throw new Error("ZAP returned an invalid alerts report");
    const html = await (await request("/OTHER/core/other/htmlreport/")).text();
    if (!html.includes("<html")) throw new Error("ZAP returned an invalid HTML report");
    const reportDir = path.join(root, "security-results", "zap", id);
    await mkdir(reportDir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(reportDir, "alerts.json"), JSON.stringify(alerts, null, 2), { mode: 0o600 });
    await writeFile(path.join(reportDir, "report.html"), html, { mode: 0o600 });
    const risks = {};
    for (const alert of alerts.alerts) risks[alert.risk] = (risks[alert.risk] || 0) + 1;
    summary = { state: "passed", startedAt, alerts: alerts.alerts.length, risks, reportDir };
    console.log(`Passive scan complete: ${alerts.alerts.length} alerts. Reports: ${reportDir}`);
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
    try {
      if (started) await run(dockerExecutable(), ["stop", "--timeout", "10", container]);
    } finally {
      await config.zap.cleanup?.({ runId: id, root, tmpdir: os.tmpdir() });
    }
    if (summary) {
      await writeFile(path.join(summary.reportDir, "summary.json"), JSON.stringify({
        state: summary.state, startedAt: summary.startedAt, finishedAt: new Date().toISOString(),
        alerts: summary.alerts, risks: summary.risks,
      }, null, 2), { mode: 0o600 });
    }
  }
  return summary;
}
