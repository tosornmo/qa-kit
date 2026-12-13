import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { createControlPanel } from "../src/control-panel.mjs";
import { normalizeConfig } from "../src/config.mjs";

const idle = { command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] };

function projectConfig(root, overrides = {}) {
  return normalizeConfig({
    name: "Panel test",
    services: { api: idle, web: idle, worker: idle },
    build: { command: process.execPath, args: ["-e", "console.log('Built')"] },
    sonar: { stateDir: ".qa-kit/sonar" },
    zap: { playwrightConfig: "zap.config.js" },
    performance: { journey: "journey.mjs", servers: () => [] },
    control: { port: 0 },
    ...overrides,
  }, root);
}

async function fixture(t, overrides = {}, options = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-control-"));
  const success = { command: process.execPath, args: ["-e", "console.log('Operation complete')"] };
  const panel = createControlPanel({
    config: projectConfig(root, options.config), port: 0,
    commands: { tests: success, ...overrides },
    securityProbe: async () => ({ available: false, platform: "win32", reason: "Docker is not running." }),
    ...Object.fromEntries(Object.entries(options).filter(([key]) => key !== "config")),
  });
  const port = await panel.listen();
  t.after(async () => { await panel.close(); rmSync(root, { recursive: true, force: true }); });
  return { panel, root, url: `http://127.0.0.1:${port}` };
}

function actionClient(html, fetch) {
  const token = html.match(/const token = "([a-f0-9]+)"/)[1];
  const helpers = html.match(/    async function refreshControlToken\(\) \{[\s\S]*?(?=    function render\(data\))/)[0];
  return runInNewContext(`let activeToken = ${JSON.stringify(token)};\n${helpers}\nrequestAction`, { fetch });
}

async function waitForOperation(panel) {
  const deadline = Date.now() + 5000;
  let state = await panel.snapshot();
  while (state.operation && Date.now() < deadline) {
    await delay(10);
    state = await panel.snapshot();
  }
  assert.equal(state.operation, null, "Panel action should finish");
  return state;
}

test("panel starts, rebuilds and stops only its managed services", async (t) => {
  const { panel } = await fixture(t);
  await panel.action("start");
  let state = await panel.snapshot();
  assert.ok(state.services.api.pid, "Starting services should create an API process");
  const oldPid = state.services.api.pid;
  await panel.action("rebuild");
  state = await panel.snapshot();
  assert.notEqual(state.services.api.pid, oldPid, "A successful rebuild should restart services");
  assert.equal(state.services.build.state, "finished", "The build should finish successfully");
  await panel.action("stop");
  state = await panel.snapshot();
  for (const name of ["api", "web", "worker"]) assert.equal(state.services[name].state, "stopped", `${name} should stop`);
});

test("a failed rebuild keeps the existing services running and reports failure", async (t) => {
  const { panel } = await fixture(t, { build: { command: process.execPath, args: ["-e", "process.exit(2)"] } });
  await panel.action("start");
  const before = await panel.snapshot();
  await assert.rejects(panel.action("rebuild"), /Build failed/);
  const after = await panel.snapshot();
  assert.equal(after.services.api.pid, before.services.api.pid, "A failed build should not replace the API process");
  assert.equal(after.services.build.exitCode, 2, "The build exit code should be retained");
});

test("actions require a local control token and reject concurrent or unknown operations", async (t) => {
  const { panel, url } = await fixture(t, { tests: { command: process.execPath, args: ["-e", "setTimeout(() => {}, 200)"] } });
  const html = await (await fetch(url)).text();
  const token = html.match(/const token = "([a-f0-9]+)"/)[1];
  assert.equal((await fetch(`${url}/api/actions/start`, { method: "POST" })).status, 403, "Missing control tokens should be rejected");
  const headers = { "X-Control-Token": token };
  assert.equal((await fetch(`${url}/api/actions/start`, { method: "POST", headers: { ...headers, Origin: "https://example.com" } })).status, 403, "Cross-origin actions should be rejected");
  assert.equal((await fetch(`${url}/api/actions/arbitrary`, { method: "POST", headers })).status, 404, "Unknown commands should be rejected");
  const run = panel.action("tests");
  assert.equal((await fetch(`${url}/api/actions/stop`, { method: "POST", headers })).status, 409, "Concurrent operations should be rejected");
  await run;
  assert.equal((await fetch(`${url}/api/status`)).status, 200, "The panel should remain responsive");
});

test("an open page renews its token after a panel restart before running a test once", async (t) => {
  const previous = await fixture(t);
  const oldHtml = await (await fetch(previous.url)).text();
  const current = await fixture(t);
  const requests = [];
  const requestAction = actionClient(oldHtml, async (url, options) => {
    const response = await fetch(new URL(url, current.url), options);
    requests.push({ url, status: response.status });
    return response;
  });
  const { response } = await requestAction("/api/actions/tests");
  assert.equal(response.status, 202);
  assert.deepEqual(requests.map((request) => request.status), [200, 202], "The token must be refreshed before the POST");
  const state = await waitForOperation(current.panel);
  assert.equal(state.services.tests.exitCode, 0);
  assert.equal(state.logs.filter((log) => log.source === "tests" && log.text.includes("Operation complete")).length, 1);
});

test("a restart between token refresh and POST retries only the rejected action and preserves its context", async (t) => {
  const previous = await fixture(t);
  const oldHtml = await (await fetch(previous.url)).text();
  const current = await fixture(t, {
    performance: { command: process.execPath, args: ["-e", "console.log('Selected performance run executed')"] },
  });
  const posts = [];
  let bootstraps = 0;
  const requestAction = actionClient(oldHtml, async (url, options) => {
    if (url === "/" && ++bootstraps === 1) return new Response(oldHtml);
    const response = await fetch(new URL(url, current.url), options);
    if (options?.method === "POST") posts.push({ url, status: response.status });
    return response;
  });
  const url = "/api/actions/performance?profile=slow&repeats=3";
  const { response } = await requestAction(url);
  assert.equal(response.status, 202);
  assert.deepEqual(posts, [{ url, status: 403 }, { url, status: 202 }]);
  const state = await waitForOperation(current.panel);
  assert.deepEqual(state.services.performance.context, { profile: "slow", profiles: ["baseline", "slow"], repeats: 3 });
  assert.equal(state.logs.filter((log) => log.source === "performance" && log.text.includes("Selected performance run executed")).length, 1);
});

test("token renewal does not bypass origin checks or loop on forbidden requests", async (t) => {
  const { panel, url } = await fixture(t);
  const html = await (await fetch(url)).text();
  let posts = 0;
  const requestAction = actionClient(html, async (relative, options) => {
    if (options?.method === "POST") {
      posts++;
      options.headers.Origin = "https://example.com";
    }
    return fetch(new URL(relative, url), options);
  });
  const { response, result } = await requestAction("/api/actions/tests");
  assert.equal(response.status, 403);
  assert.equal(result.error, "Invalid control token or origin.");
  assert.equal(posts, 1);
  assert.equal((await panel.snapshot()).services.tests.pid, undefined);
});

test("token refresh failures are explicit and never launch an action", async (t) => {
  const { panel, url } = await fixture(t);
  const html = await (await fetch(url)).text();
  for (const bootstrap of [new Response("Unavailable", { status: 503 }), new Response("<h1>No bootstrap token</h1>")]) {
    let posts = 0;
    const requestAction = actionClient(html, async (_url, options) => {
      if (options?.method === "POST") posts++;
      return bootstrap;
    });
    await assert.rejects(requestAction("/api/actions/tests"), /Cannot refresh control token/);
    assert.equal(posts, 0);
  }
  assert.equal((await panel.snapshot()).services.tests.pid, undefined);
});

test("test failures retain exit codes and logs and leave controls available", async (t) => {
  const { panel } = await fixture(t, { tests: { command: process.execPath, args: ["-e", "console.error('Expected Open; received Closed'); process.exit(1)"] } });
  await assert.rejects(panel.action("tests"), /Tests or report generation failed/);
  const state = await panel.snapshot();
  assert.equal(state.operation, null, "A failed run should release the operation lock");
  assert.equal(state.services.tests.state, "failed");
  assert.equal(state.services.tests.exitCode, 1);
  assert.ok(state.logs.some((log) => log.text.includes("Expected Open; received Closed")), "The failure details should remain in the logs");
});

test("the panel serves saved test status and Allure files without exposing workspace files", async (t) => {
  const { root, url } = await fixture(t);
  mkdirSync(path.join(root, "allure-report"));
  writeFileSync(path.join(root, "allure-report", "index.html"), "<h1>Test report</h1>");
  mkdirSync(path.join(root, "allure-report", "dashboard"));
  writeFileSync(path.join(root, "allure-report", "dashboard", "index.html"), "<h1>Dashboard</h1>");
  writeFileSync(path.join(root, "allure-report", "dashboard", "summary.json"), JSON.stringify({ passed: 81 }));
  mkdirSync(path.join(root, ".qa-kit"));
  writeFileSync(path.join(root, ".qa-kit", "test-status.json"), JSON.stringify({ state: "passed", suites: {} }));
  const status = await (await fetch(`${url}/api/status`)).json();
  assert.equal(status.testStatus.state, "passed", "Previous test status should survive panel restarts");
  assert.equal(await (await fetch(`${url}/reports/`)).text(), "<h1>Test report</h1>");
  assert.equal(await (await fetch(`${url}/index.html`)).text(), "<h1>Test report</h1>");
  assert.equal(await (await fetch(`${url}/dashboard/`)).text(), "<h1>Dashboard</h1>");
  assert.deepEqual(await (await fetch(`${url}/dashboard/summary.json`)).json(), { passed: 81 }, "Allure JSON assets must be served unchanged");
  assert.match((await fetch(`${url}/`)).headers.get("content-security-policy"), /connect-src 'self'/, "Report pages should block external telemetry");
  assert.equal((await fetch(`${url}/reports/%2e%2e%2fpackage.json`)).status, 403, "Encoded traversal should be rejected");
  assert.equal((await fetch(`${url}/package.json`)).status, 404, "Workspace files should not be served");
});

test("an externally running service is reported but never adopted or stopped", async (t) => {
  const { createServer } = await import("node:http");
  const external = createServer((_req, res) => res.end("ok")).listen(0, "127.0.0.1");
  await once(external, "listening");
  t.after(() => new Promise((resolve) => external.close(resolve)));
  const externalUrl = `http://127.0.0.1:${external.address().port}`;
  const { panel } = await fixture(t, { api: { command: process.execPath, args: [], url: externalUrl } });
  await assert.rejects(panel.action("start"), /outside this panel/);
  assert.equal((await panel.snapshot()).services.api.state, "external");
  await panel.action("stop");
  assert.equal((await fetch(externalUrl)).status, 200, "Stopping managed services must leave external services alone");
});

test("a saved running result without a live runner is shown as interrupted", async (t) => {
  const { root, panel } = await fixture(t);
  mkdirSync(path.join(root, ".qa-kit"));
  writeFileSync(path.join(root, ".qa-kit", "test-status.json"), JSON.stringify({ state: "running", suites: {} }));
  assert.equal((await panel.snapshot()).testStatus.state, "interrupted", "An abandoned run must not appear to be active");
});

test("Windows security actions are unavailable without Docker and never affect ordinary tests", async (t) => {
  const { panel, url, root } = await fixture(t);
  const html = await (await fetch(url)).text();
  const token = html.match(/const token = "([a-f0-9]+)"/)[1];
  const before = await panel.snapshot();
  assert.equal(before.security.docker.available, false);
  for (const name of ["sonar-start", "sonar-stop", "sonar-scan", "zap"]) {
    const response = await fetch(`${url}/api/actions/${name}`, { method: "POST", headers: { "X-Control-Token": token } });
    assert.equal(response.status, 503, `${name} should be rejected without Docker`);
    assert.equal((await response.json()).error, "Docker is not running.");
  }
  await assert.rejects(panel.action("zap"), /Docker is not running/);
  assert.equal((await panel.snapshot()).services.zap.pid, undefined);
  assert.equal((await panel.snapshot()).services["sonar-start"].pid, undefined);
  await panel.action("tests");
  assert.equal((await panel.snapshot()).services.tests.state, "finished");
  assert.equal(existsSync(path.join(root, ".qa-kit", "sonar", "sonar-db-password")), false);
});

test("Docker becoming ready enables Windows scans and retains failed scan status", async (t) => {
  let available = false;
  const { panel } = await fixture(t, {
    zap: { command: process.execPath, args: ["-e", "console.error('Authentication verification failed');process.exit(2)"] },
  }, {
    securityProbe: async () => ({ available, platform: "win32", reason: available ? null : "Docker is not running." }),
    sonarProbe: async () => ({ status: "UP" }),
  });
  assert.equal((await panel.snapshot()).security.docker.available, false);
  available = true;
  await assert.rejects(panel.action("zap"), /zap failed/);
  const after = await panel.snapshot();
  assert.equal(after.security.docker.available, true);
  assert.equal(after.security.sonar.ready, true);
  assert.equal(after.services.zap.exitCode, 2);
  assert.equal(after.services.zap.state, "failed");
  assert.equal(after.operation, null);
  assert.ok(after.logs.some((log) => log.text.includes("Authentication verification failed")));
});

test("Mac dashboard starts and stops SonarQube explicitly and reads persisted reports", async (t) => {
  const success = { command: process.execPath, args: ["-e", "console.log('Security operation complete')"] };
  const { panel, root, url } = await fixture(t, {
    "sonar-start": success, "sonar-stop": success, "sonar-scan": success, zap: success,
  }, {
    securityProbe: async () => ({ available: true, platform: "darwin", reason: null }),
    sonarProbe: async () => ({ status: "UP" }),
  });
  const before = await panel.snapshot();
  assert.equal(before.services["sonar-start"].state, "stopped", "Security services must not auto-start");
  await panel.action("sonar-start");
  assert.ok(readFileSync(path.join(root, ".qa-kit", "sonar", "sonar-db-password"), "utf8").length >= 32);
  await panel.action("sonar-stop");
  assert.equal((await panel.snapshot()).services["sonar-stop"].state, "finished");

  const id = "a".repeat(32);
  const reportDir = path.join(root, "security-results", "zap", id);
  mkdirSync(reportDir, { recursive: true });
  writeFileSync(path.join(reportDir, "summary.json"), JSON.stringify({ state: "passed", alerts: 3, risks: { Low: 3 } }));
  writeFileSync(path.join(reportDir, "report.html"), "<h1>Passive report</h1>");
  const state = await panel.snapshot();
  assert.equal(state.security.zap.result.alerts, 3);
  const report = await fetch(`${url}${state.security.zap.report}`);
  assert.equal(await report.text(), "<h1>Passive report</h1>");
  assert.match(report.headers.get("content-security-policy"), /^sandbox;/);
  assert.equal((await fetch(`${url}/security-reports/zap/${id}/../../.qa-kit/sonar/sonar-db-password`)).status, 403);
  assert.equal((await fetch(`${url}/security-reports/zap/${id}/summary.json`)).status, 403);
});

test("security run failure and unfinished runs survive dashboard restarts", async (t) => {
  const { panel, root } = await fixture(t);
  const directory = path.join(root, "security-results", "control");
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "zap.json"), JSON.stringify({ state: "failed", exitCode: 2 }));
  writeFileSync(path.join(directory, "sonar-scan.json"), JSON.stringify({ state: "running", pid: 0 }));
  const state = await panel.snapshot();
  assert.equal(state.services.zap.state, "failed");
  assert.equal(state.services.zap.exitCode, 2);
  assert.equal(state.services["sonar-scan"].state, "interrupted");
});

test("performance runs without Docker and validates selected profiles and repetitions", async (t) => {
  const { panel, url } = await fixture(t, {
    performance: { command: process.execPath, args: ["-e", "console.log(process.env.PERFORMANCE_PROFILE, process.env.PERFORMANCE_REPEATS)"] },
  });
  const html = await (await fetch(url)).text();
  const token = html.match(/const token = "([a-f0-9]+)"/)[1];
  for (const query of ["profile=invalid", "repeats=2", "repeats=3.5", "repeats=21", "profile="]) {
    const response = await fetch(`${url}/api/actions/performance?${query}`, { method: "POST", headers: { "X-Control-Token": token } });
    assert.equal(response.status, 400, query);
    assert.equal((await panel.snapshot()).services.performance.pid, undefined);
  }
  await panel.action("performance", { profile: "slow", repeats: "3" });
  const state = await panel.snapshot();
  assert.equal(state.security.docker.available, false);
  assert.equal(state.services.performance.exitCode, 0);
  assert.deepEqual(state.services.performance.context, { profile: "slow", profiles: ["baseline", "slow"], repeats: 3 });
  assert.ok(state.logs.some((log) => log.source === "performance" && log.text.includes("slow 3")));
});

test("performance HTTP actions run the chosen context and persist it without Docker", async (t) => {
  const { panel, root, url } = await fixture(t, {
    performance: { command: process.execPath, args: ["-e", "console.log(JSON.stringify({profile:process.env.PERFORMANCE_PROFILE,repeats:process.env.PERFORMANCE_REPEATS}));const fs=require('node:fs');const timer=setInterval(()=>{if(fs.existsSync('finish-performance'))clearInterval(timer);},10)"] },
  });
  const html = await (await fetch(url)).text();
  const token = html.match(/const token = "([a-f0-9]+)"/)[1];
  const response = await fetch(`${url}/api/actions/performance?profile=constrained&repeats=4`, {
    method: "POST", headers: { "X-Control-Token": token },
  });
  assert.equal(response.status, 202);
  const context = { profile: "constrained", profiles: ["baseline", "constrained"], repeats: 4 };
  const during = await panel.snapshot();
  assert.equal(during.operation, "performance");
  assert.deepEqual(during.services.performance.context, context);
  writeFileSync(path.join(root, "finish-performance"), "");
  const after = await waitForOperation(panel);
  assert.equal(after.services.performance.exitCode, 0);
  assert.equal(after.security.docker.available, false);
  assert.deepEqual(after.services.performance.context, context);
  const output = after.logs.filter((log) => log.source === "performance").map((log) => log.text).join("");
  assert.match(output, /"profile":"constrained","repeats":"4"/);
  const saved = JSON.parse(readFileSync(path.join(root, ".qa-kit", "performance.json"), "utf8"));
  assert.deepEqual(saved.context, context);
});

test("performance failures and interruptions persist and release the operation lock", async (t) => {
  const { root, panel } = await fixture(t, {
    performance: { command: process.execPath, args: ["-e", "console.error('Count expected 1, actual 0');process.exit(2)"] },
  });
  await assert.rejects(panel.action("performance"), /Performance tests failed/);
  const state = await panel.snapshot();
  assert.equal(state.operation, null);
  assert.equal(state.services.performance.exitCode, 2);
  assert.ok(state.logs.some((log) => log.text.includes("Count expected 1, actual 0")));
  const restarted = createControlPanel({ config: projectConfig(root), securityProbe: async () => ({ available: false }) });
  assert.equal((await restarted.snapshot()).services.performance.state, "failed");
  writeFileSync(path.join(root, ".qa-kit", "performance.json"), JSON.stringify({ state: "running", pid: 0 }));
  const id = "b".repeat(32);
  mkdirSync(path.join(root, "performance-results", id), { recursive: true });
  writeFileSync(path.join(root, "performance-results", id, "summary.json"), JSON.stringify({ state: "running", pid: 0, samples: [1] }));
  const interrupted = await restarted.snapshot();
  assert.equal(interrupted.services.performance.state, "interrupted");
  assert.equal(interrupted.performance.result.state, "interrupted");
  assert.equal(interrupted.performance.result.samples, undefined);
});

test("performance reports serve HTML, raw evidence and screenshots but reject other files and symlinks", async (t) => {
  const { root, panel, url } = await fixture(t);
  const id = "c".repeat(32);
  const directory = path.join(root, "performance-results", id);
  mkdirSync(directory, { recursive: true });
  const summary = { state: "passed", completed: 9, total: 9, samples: [{ checks: [{ before: 0, expected: 1, actual: 1 }] }] };
  writeFileSync(path.join(directory, "summary.json"), JSON.stringify(summary));
  writeFileSync(path.join(directory, "report.html"), "<h1>Performance</h1>");
  writeFileSync(path.join(directory, "baseline-1-createTask.png"), Buffer.from([1, 2, 3]));
  const state = await panel.snapshot();
  assert.equal(state.performance.result.completed, 9);
  const report = await fetch(`${url}${state.performance.report}`);
  assert.equal(await report.text(), "<h1>Performance</h1>");
  assert.match(report.headers.get("content-security-policy"), /^sandbox;/);
  assert.deepEqual(await (await fetch(`${url}/performance-reports/${id}/summary.json`)).json(), summary);
  assert.equal((await fetch(`${url}/performance-reports/${id}/baseline-1-createTask.png`)).headers.get("content-type"), "image/png");
  for (const file of ["unknown.png", "dist/index.html", "%2e%2e%2fpackage.json"]) {
    assert.equal((await fetch(`${url}/performance-reports/${id}/${file}`)).status, 403);
  }
  if (process.platform !== "win32") {
    writeFileSync(path.join(root, "private.json"), '{"private":true}');
    symlinkSync(path.join(root, "private.json"), path.join(directory, "slow-1-createTask.png"));
    assert.equal((await fetch(`${url}/performance-reports/${id}/slow-1-createTask.png`)).status, 403);
  }
});

test("the dashboard exposes only the services and actions the project configures", async (t) => {
  const { panel, url } = await fixture(t, {}, { config: { services: { app: { ...idle, label: "App server" } }, build: undefined, sonar: false, zap: undefined, performance: undefined } });
  const state = await panel.snapshot();
  assert.deepEqual(state.project.capabilities, { build: false, sonar: false, zap: false, performance: false });
  assert.deepEqual(Object.keys(state.services), ["app", "tests"]);
  assert.deepEqual(state.project.labels, { app: "App server" });
  assert.equal(state.project.sonarDashboard, null);
  const token = (await (await fetch(url)).text()).match(/const token = "([a-f0-9]+)"/)[1];
  for (const name of ["sonar-scan", "zap", "performance", "worker"]) {
    const response = await fetch(`${url}/api/actions/${name}`, { method: "POST", headers: { "X-Control-Token": token } });
    assert.equal(response.status, 404, `${name} must not be available`);
  }
  await panel.action("rebuild");
  assert.ok(Number.isInteger((await panel.snapshot()).services.app.pid), "Rebuild without a build step restarts the services");
});
