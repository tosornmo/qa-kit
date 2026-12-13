import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dockerAvailability, dockerExecutable, sonarComposeArgs, sonarEnvironment, sonarRequest, windowsSystemExecutable } from "./security-tools.mjs";
import { performanceOptions } from "./performance-metrics.mjs";

const HTML = fileURLToPath(new URL("./control-panel.html", import.meta.url));
const CLI = fileURLToPath(new URL("../bin/qa.mjs", import.meta.url));
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2" };

export function createControlPanel({
  config, commands = {}, port = config.control.port, securityProbe = dockerAvailability,
  sonarProbe = () => sonarRequest("/api/system/status", { baseUrl: config.sonar.url }),
}) {
  const { root, stateDir } = config;
  const serviceNames = Object.keys(config.services);
  const token = randomBytes(32).toString("hex");
  const logs = [];
  const services = {};
  let operation = null;
  let lastError = null;
  let closing = false;
  const addLog = (source, text) => {
    logs.push({ time: new Date().toISOString(), source, text: text.slice(-12000) });
    if (logs.length > 300) logs.splice(0, logs.length - 300);
  };
  const qa = (...args) => ({ command: process.execPath, args: [CLI, ...args] });
  const capabilities = { build: Boolean(config.build), sonar: Boolean(config.sonar), zap: Boolean(config.zap), performance: Boolean(config.performance) };
  const definitions = {
    ...config.services,
    ...(config.build ? { build: config.build } : {}),
    tests: qa("test"),
    ...(config.sonar ? {
      "sonar-start": { command: dockerExecutable(), args: sonarComposeArgs(config, "up", "-d", "sonarqube") },
      "sonar-stop": { command: dockerExecutable(), args: sonarComposeArgs(config, "stop") },
      "sonar-scan": qa("sonar", "scan"),
    } : {}),
    ...(config.zap ? { zap: qa("zap") } : {}),
    ...(config.performance ? { performance: qa("perf") } : {}),
    ...commands,
  };
  const securityActions = ["sonar-start", "sonar-stop", "sonar-scan", "zap"].filter((name) => definitions[name]);
  const actions = ["start", "stop", "rebuild", "tests", ...(definitions.performance ? ["performance"] : []), ...securityActions];
  let dockerCheck;
  let dockerCheckedAt = 0;
  async function securityAvailability(force = false) {
    if (force || !dockerCheck || Date.now() - dockerCheckedAt > 5000) {
      dockerCheckedAt = Date.now();
      dockerCheck = securityProbe();
    }
    return dockerCheck;
  }

  async function reachable(url) {
    try {
      return (await fetch(url, { signal: AbortSignal.timeout(1000) })).ok;
    } catch (error) {
      if (error instanceof TypeError || error.name === "TimeoutError") return false;
      throw error;
    }
  }

  function launch(name, env = {}, context) {
    if (closing) throw new Error("The control panel is shutting down.");
    const definition = definitions[name];
    const record = { state: "starting", pid: null, exitCode: null, startedAt: new Date().toISOString(), ...(context ? { context } : {}) };
    services[name] = record;
    const child = spawn(definition.command, definition.args ?? [], {
      cwd: root, detached: process.platform !== "win32",
      env: { ...process.env, ...definition.env, ...env, NO_COLOR: "1", PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    record.child = child;
    record.pid = child.pid;
    const saveRunStatus = () => {
      if (!securityActions.includes(name) && name !== "performance") return;
      const directory = name === "performance" ? stateDir : path.join(root, "security-results", "control");
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, `${name}.json`), JSON.stringify(
        Object.fromEntries(Object.entries(record).filter(([key]) => !["child", "finished", "stopping"].includes(key))), null, 2));
    };
    saveRunStatus();
    addLog(name, "Starting");
    child.stdout.on("data", (data) => addLog(name, data.toString()));
    child.stderr.on("data", (data) => addLog(name, data.toString()));
    child.once("spawn", () => { record.state = "running"; saveRunStatus(); });
    child.once("error", (error) => {
      record.state = "failed";
      record.error = error.message;
      addLog(name, error.message);
      saveRunStatus();
    });
    record.finished = new Promise((resolve) => {
      child.once("close", (code, signal) => {
        record.exitCode = code;
        record.state = record.stopping ? "stopped" : code === 0 ? "finished" : "failed";
        record.finishedAt = new Date().toISOString();
        saveRunStatus();
        addLog(name, `Exited: ${code ?? signal ?? "spawn error"}`);
        resolve();
      });
    });
    return record;
  }

  async function stop(name) {
    const record = services[name];
    if (!record?.child || !["running", "starting"].includes(record.state)) return;
    record.stopping = true;
    if (process.platform === "win32") {
      await new Promise((resolve, reject) => {
        const killer = spawn(windowsSystemExecutable("taskkill"), ["/PID", String(record.pid), "/T", "/F"]);
        killer.on("error", reject);
        killer.on("close", (code) => code === 0 ? resolve() : reject(new Error(`Unable to stop ${name}: taskkill exited ${code}`)));
      });
    } else {
      try { process.kill(-record.pid, "SIGTERM"); } catch (error) { if (error.code !== "ESRCH") throw error; }
      const timer = setTimeout(() => {
        try { process.kill(-record.pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") addLog(name, error.message); }
      }, 5000);
      try { await record.finished; } finally { clearTimeout(timer); }
    }
    await record.finished;
  }

  async function startServices() {
    for (const name of serviceNames) {
      if (closing) throw new Error("The control panel is shutting down.");
      if (["running", "starting"].includes(services[name]?.state)) continue;
      if (definitions[name].url && await reachable(definitions[name].url)) {
        throw new Error(`${name} is already running outside this panel. Stop the existing service first; the panel will not terminate unowned processes.`);
      }
      launch(name);
    }
  }

  async function action(name, options = {}) {
    if (closing) throw new Error("The control panel is shutting down.");
    if (operation) throw new Error(`${operation} is still running.`);
    operation = name;
    lastError = null;
    try {
      if (securityActions.includes(name)) {
        const docker = await securityAvailability(true);
        if (!docker.available) throw new Error(docker.reason);
        const env = name.startsWith("sonar-") ? sonarEnvironment(config, { create: name === "sonar-start" }) : {};
        const run = launch(name, env);
        await run.finished;
        if (run.exitCode !== 0) throw new Error(`${name} failed. Check the security logs.`);
      } else if (name === "performance" && definitions.performance) {
        const validated = performanceOptions(options.profile, options.repeats);
        const run = launch("performance", {
          PERFORMANCE_PROFILE: options.profile ?? "all", PERFORMANCE_REPEATS: String(validated.repeats),
        }, { profile: options.profile ?? "all", profiles: validated.profiles, repeats: validated.repeats });
        addLog("performance", `Selected context: ${validated.profiles.join(" + ")}; ${validated.repeats} samples per profile.`);
        await run.finished;
        if (run.exitCode !== 0) throw new Error("Performance tests failed. See the performance report and logs.");
      } else if (name === "start") await startServices();
      else if (name === "stop") await Promise.all(serviceNames.map(stop));
      else if (name === "rebuild") {
        if (definitions.build) {
          const build = launch("build");
          await build.finished;
          if (build.exitCode !== 0) throw new Error("Build failed. Existing services were left unchanged; check the build log.");
        }
        await Promise.all(serviceNames.map(stop));
        await startServices();
      } else if (name === "tests") {
        const tests = launch("tests");
        await tests.finished;
        if (tests.exitCode !== 0) throw new Error("Tests or report generation failed. See the test results and logs.");
      } else throw new Error("Unknown action.");
    } catch (error) {
      lastError = error.message;
      addLog("panel", error.message);
      throw error;
    } finally {
      operation = null;
    }
  }

  async function snapshot() {
    const state = {};
    for (const name of [...serviceNames, ...(definitions.build ? ["build"] : []), "tests", ...(definitions.performance ? ["performance"] : []), ...securityActions]) {
      const record = services[name];
      state[name] = record
        ? Object.fromEntries(Object.entries(record).filter(([key]) => !["child", "finished", "stopping"].includes(key)))
        : { state: "stopped" };
      const saved = name === "performance" ? path.join(stateDir, "performance.json") : path.join(root, "security-results", "control", `${name}.json`);
      if (!record && (securityActions.includes(name) || name === "performance") && existsSync(saved)) {
        try {
          state[name] = JSON.parse(readFileSync(saved, "utf8"));
          if (["running", "starting"].includes(state[name].state)) {
            let active = false;
            if (Number.isInteger(state[name].pid) && state[name].pid > 0) {
              try { process.kill(state[name].pid, 0); active = true; }
              catch (error) { if (error.code !== "ESRCH") throw error; }
            }
            if (!active) state[name].state = "interrupted";
          }
        } catch (error) {
          addLog("panel", `Unable to read ${name} status: ${error.message}`);
          state[name] = { state: "invalid", error: error.message };
        }
      }
    }
    await Promise.all(serviceNames.filter((name) => definitions[name].url).map(async (name) => {
      const ready = await reachable(definitions[name].url);
      state[name].ready = ready;
      if (ready && !["running", "starting"].includes(state[name].state)) state[name].state = "external";
    }));
    let testStatus = null;
    const statusPath = path.join(stateDir, "test-status.json");
    if (existsSync(statusPath)) {
      try { testStatus = JSON.parse(readFileSync(statusPath, "utf8")); }
      catch (error) { addLog("panel", `Unable to read test status: ${error.message}`); }
    }
    if (testStatus?.state === "running") {
      const lockPath = path.join(stateDir, "test.lock");
      let active = false;
      if (existsSync(lockPath)) {
        const pid = Number(readFileSync(lockPath, "utf8"));
        if (Number.isInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); active = true; }
          catch (error) { if (error.code !== "ESRCH") throw error; }
        }
      }
      if (!active) testStatus = { ...testStatus, state: "interrupted" };
    }
    const docker = await securityAvailability();
    let sonar = { ready: false, status: config.sonar ? "unavailable" : "not configured" };
    if (docker.available && config.sonar) {
      try {
        const status = await sonarProbe();
        sonar = { ready: status.status === "UP", status: status.status };
      } catch (error) {
        sonar = { ready: false, status: "stopped", error: error.message };
      }
    }
    const readResult = (file) => {
      if (!existsSync(file)) return null;
      try { return JSON.parse(readFileSync(file, "utf8")); }
      catch (error) { addLog("panel", `Unable to read result: ${error.message}`); return { state: "invalid", error: error.message }; }
    };
    const zapRoot = path.join(root, "security-results", "zap");
    const zapRuns = existsSync(zapRoot) ? readdirSync(zapRoot).filter((id) => /^[a-f0-9]{32}$/.test(id)
      && existsSync(path.join(zapRoot, id, "summary.json")))
      .sort((a, b) => statSync(path.join(zapRoot, b, "summary.json")).mtimeMs - statSync(path.join(zapRoot, a, "summary.json")).mtimeMs) : [];
    const zapResult = zapRuns.length ? readResult(path.join(zapRoot, zapRuns[0], "summary.json")) : null;
    const sonarResult = readResult(path.join(root, "security-results", "sonar", "summary.json"));
    if (sonarResult?.state === "running" && state["sonar-scan"].state === "interrupted") sonarResult.state = "interrupted";
    const performanceRoot = path.join(root, "performance-results");
    const runs = existsSync(performanceRoot) ? readdirSync(performanceRoot).filter((id) => /^[a-f0-9]{32}$/.test(id)
      && existsSync(path.join(performanceRoot, id, "summary.json")))
      .sort((a, b) => statSync(path.join(performanceRoot, b, "summary.json")).mtimeMs - statSync(path.join(performanceRoot, a, "summary.json")).mtimeMs) : [];
    const performanceResult = runs.length ? readResult(path.join(performanceRoot, runs[0], "summary.json")) : null;
    if (performanceResult) {
      delete performanceResult.samples;
      if (performanceResult.state === "running") {
        let active = false;
        if (Number.isInteger(performanceResult.pid) && performanceResult.pid > 0) {
          try { process.kill(performanceResult.pid, 0); active = true; }
          catch (error) { if (error.code !== "ESRCH") throw error; }
        }
        if (!active) performanceResult.state = "interrupted";
      }
    }
    return {
      operation, lastError, services: state, testStatus, logs,
      project: {
        name: config.name, title: config.control.title, capabilities, links: config.control.links,
        labels: Object.fromEntries(serviceNames.map((name) => [name, config.services[name].label])),
        sonarDashboard: config.sonar ? `${config.sonar.url}/dashboard?id=${encodeURIComponent(config.sonar.projectKey)}` : null,
      },
      reportAvailable: existsSync(path.join(root, config.allure.reportDir, "index.html")),
      performance: { result: performanceResult, report: runs.length ? `/performance-reports/${runs[0]}/report.html` : null },
      security: {
        docker, sonar: { ...sonar, result: sonarResult },
        zap: { result: zapResult, report: zapResult ? `/security-reports/zap/${zapRuns[0]}/report.html` : null },
      },
    };
  }

  const server = createServer(async (req, res) => {
    const send = (code, body, type = "application/json", sandbox = false) => {
      res.writeHead(code, {
        "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": sandbox ? "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
          : "connect-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; object-src 'none'",
      });
      res.end(type === "application/json" && !Buffer.isBuffer(body) ? JSON.stringify(body) : body);
    };
    const address = server.address();
    const host = `127.0.0.1:${address.port}`;
    if (req.headers.host !== host && req.headers.host !== `localhost:${address.port}`) return send(403, { error: "Local access only." });
    const requestUrl = new URL(req.url, `http://${host}`);
    const pathname = requestUrl.pathname;
    try {
      if (req.method === "GET" && pathname === "/") {
        return send(200, readFileSync(HTML, "utf8").replace("__CONTROL_TOKEN__", token), "text/html");
      }
      if (req.method === "GET" && pathname === "/api/status") return send(200, await snapshot());
      if (req.method === "POST" && pathname.startsWith("/api/actions/")) {
        if (req.headers["x-control-token"] !== token || (req.headers.origin && ![`http://${host}`, `http://localhost:${address.port}`].includes(req.headers.origin))) return send(403, { error: "Invalid control token or origin." });
        const name = pathname.split("/").pop();
        if (!actions.includes(name)) return send(404, { error: "Unknown action." });
        if (operation) return send(409, { error: `${operation} is still running.` });
        if (securityActions.includes(name)) {
          const docker = await securityAvailability(true);
          if (!docker.available) return send(503, { error: docker.reason });
          if (operation) return send(409, { error: `${operation} is still running.` });
        }
        const options = { profile: requestUrl.searchParams.get("profile") ?? undefined, repeats: requestUrl.searchParams.get("repeats") ?? undefined };
        if (name === "performance") {
          try { performanceOptions(options.profile, options.repeats); }
          catch (error) { return send(400, { error: error.message }); }
        }
        action(name, options).catch(() => { /* action records failures in the status and log. */ });
        return send(202, { accepted: name });
      }
      if (req.method === "GET" && pathname.startsWith("/performance-reports/")) {
        const match = /^\/performance-reports\/([a-f0-9]{32})\/(report\.html|summary\.json|(?:baseline|constrained|slow)-\d+-[A-Za-z][\w-]{0,63}\.png)$/.exec(pathname);
        if (!match) return send(403, { error: "Invalid performance report path." });
        const reportRoot = path.join(root, "performance-results");
        const file = path.join(reportRoot, match[1], match[2]);
        if (!existsSync(file)) return send(404, { error: "No performance report yet." });
        if (!realpathSync(file).startsWith(realpathSync(reportRoot) + path.sep)) return send(403, { error: "Invalid performance report path." });
        return send(200, readFileSync(file), MIME[path.extname(file)], true);
      }
      if (req.method === "GET" && pathname.startsWith("/security-reports/")) {
        const match = /^\/security-reports\/zap\/([a-f0-9]{32})\/(report\.html|alerts\.json)$/.exec(pathname);
        if (!match) return send(403, { error: "Invalid security report path." });
        const reportRoot = path.join(root, "security-results", "zap");
        const file = path.join(reportRoot, match[1], match[2]);
        if (!existsSync(file)) return send(404, { error: "No security report yet." });
        if (!realpathSync(file).startsWith(realpathSync(reportRoot) + path.sep)) return send(403, { error: "Invalid security report path." });
        return send(200, readFileSync(file), MIME[path.extname(file)], true);
      }
      if (req.method === "GET" && (pathname.startsWith("/reports/") || pathname.startsWith("/awesome/") || pathname.startsWith("/dashboard/") || pathname === "/index.html")) {
        const reportRoot = path.resolve(root, config.allure.reportDir);
        const relative = pathname.startsWith("/reports/") ? pathname.slice("/reports/".length) : pathname.slice(1);
        let file = path.resolve(reportRoot, decodeURIComponent(relative) || "index.html");
        if (!file.startsWith(reportRoot + path.sep)) return send(403, { error: "Invalid report path." });
        if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, "index.html");
        if (!existsSync(file) || !statSync(file).isFile()) return send(404, { error: "No report yet. Run tests first." });
        return send(200, readFileSync(file), MIME[path.extname(file)] || "application/octet-stream");
      }
      send(404, { error: "Not found." });
    } catch (error) {
      addLog("panel", error.message);
      send(500, { error: error.message });
    }
  });

  return {
    server, action, snapshot,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
      return server.address().port;
    },
    async close() {
      closing = true;
      await Promise.all(Object.keys(services).map(stop));
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}
