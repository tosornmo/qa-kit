import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const SONAR_COMPOSE_FILE = fileURLToPath(new URL("../docker/compose.sonar.yml", import.meta.url));

// Commands are started by absolute path from fixed install locations rather than looked up through PATH, so a
// writable directory early in PATH cannot substitute another program (Sonar javascript:S4036).
// QA_DOCKER may name a Docker CLI in a non-standard location.
export function dockerExecutable({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  if (env.QA_DOCKER) return env.QA_DOCKER;
  const candidates = platform === "win32"
    ? [path.win32.join(env.ProgramFiles || "C:\\Program Files", "Docker", "Docker", "resources", "bin", "docker.exe")]
    : platform === "darwin"
      ? ["/usr/local/bin/docker", "/opt/homebrew/bin/docker", "/Applications/Docker.app/Contents/Resources/bin/docker"]
      : ["/usr/bin/docker", "/usr/local/bin/docker"];
  return candidates.find((candidate) => exists(candidate)) ?? candidates[0];
}

export function windowsSystemExecutable(name, env = process.env) {
  return path.win32.join(env.SystemRoot || "C:\\Windows", "System32", `${name}.exe`);
}

export async function dockerAvailability(platform = process.platform) {
  return new Promise((resolve) => {
    const child = spawn(dockerExecutable({ platform }), ["info", "--format", "{{.OSType}}"], { timeout: 3000, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (data) => { output += data; });
    child.once("error", (error) => resolve({
      available: false, platform,
      reason: error.code === "ENOENT" ? "Docker is not installed. Install and start Docker Desktop to enable security scans." : `Docker is unavailable: ${error.message}`,
    }));
    child.once("close", (code) => resolve({
      available: code === 0 && output.trim() === "linux", platform,
      reason: code === 0 && output.trim() === "linux" ? null : "Docker's Linux engine is not running. Start Docker Desktop to enable security scans.",
    }));
  });
}

/** Where the shared SonarQube keeps its generated credentials (outside any repository by default). */
export function sonarStateDir(config) {
  const configured = config.sonar?.stateDir;
  if (configured) return path.resolve(config.root, configured);
  return path.join(process.env.QA_HOME || path.join(os.homedir(), ".qa-kit"), "sonar");
}

export function sonarComposeProject(config) {
  return config.sonar?.composeProject || process.env.QA_SONAR_COMPOSE_PROJECT || "qa-kit-sonar";
}

export function sonarEnvironment(config, { create = false } = {}) {
  const directory = sonarStateDir(config);
  const file = path.join(directory, "sonar-db-password");
  if (!process.env.SONAR_DB_PASSWORD && !existsSync(file) && create) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  }
  const password = process.env.SONAR_DB_PASSWORD || (existsSync(file) ? readFileSync(file, "utf8").trim() : null);
  if (!password) throw new Error("Set SONAR_DB_PASSWORD or run `qa sonar start` first.");
  return { ...process.env, SONAR_DB_PASSWORD: password, QA_SONAR_COMPOSE_PROJECT: sonarComposeProject(config) };
}

/** docker compose arguments for the shared SonarQube server. */
export function sonarComposeArgs(config, ...args) {
  return ["compose", "-p", sonarComposeProject(config), "-f", config.sonar?.composeFile ? path.resolve(config.root, config.sonar.composeFile) : SONAR_COMPOSE_FILE, ...args];
}

export async function sonarRequest(endpoint, { credentials, data, baseUrl = "http://127.0.0.1:9000" } = {}) {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    method: data ? "POST" : "GET",
    headers: {
      ...(credentials ? { Authorization: `Basic ${Buffer.from(credentials).toString("base64")}` } : {}),
      ...(data ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: data ? new URLSearchParams(data) : undefined,
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`SonarQube ${endpoint.split("?")[0]} returned HTTP ${response.status}`);
  return response.status === 204 ? null : response.json();
}

export async function waitForSonar(baseUrl, { timeoutMs = 120000, intervalMs = 1000, request = fetch } = {}) {
  const url = new URL(baseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("sonar.url must be an HTTP(S) URL without credentials, query or fragment.");
  }
  const base = url.href.replace(/\/$/, "");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let response;
    try {
      response = await request(`${base}/api/system/status`, {
        signal: AbortSignal.timeout(Math.max(1, Math.min(3000, deadline - Date.now()))),
      });
    } catch (error) {
      if (!["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ETIMEDOUT"].includes(error.cause?.code)
        && !["TimeoutError", "AbortError"].includes(error.name)) {
        throw new Error(`Unable to check SonarQube at ${base}: ${error.message}`, { cause: error });
      }
    }
    if (response) {
      if (response.ok) {
        const status = (await response.json()).status;
        if (status === "UP") return;
        if (!["STARTING", "RESTARTING", "DB_MIGRATION_RUNNING"].includes(status)) {
          throw new Error(`SonarQube at ${base} reported ${typeof status === "string" ? status : "an invalid status"}.`);
        }
      } else if (response.status !== 503) {
        throw new Error(`SonarQube readiness check at ${base} returned HTTP ${response.status}.`);
      }
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) await delay(Math.min(intervalMs, remaining));
  }
  throw new Error(`SonarQube at ${base} was not ready within ${Math.ceil(timeoutMs / 1000)} seconds. Check its URL, port and Docker logs.`);
}
