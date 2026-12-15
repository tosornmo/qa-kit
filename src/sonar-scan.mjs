import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { generateCoverage } from "./coverage.mjs";
import {
  dockerAvailability, dockerExecutable, sonarComposeProject, sonarRequest, sonarStateDir, waitForSonar,
} from "./security-tools.mjs";

export const SCANNER_IMAGE = "sonarsource/sonar-scanner-cli:latest";

/** docker run arguments for a one-off scanner on the SonarQube network. The token is passed by name only. */
export function scannerArgs(config) {
  const network = config.sonar.network || `${sonarComposeProject(config)}_default`;
  return [
    "run", "--rm", "--network", network,
    "-v", `${config.root}:/usr/src:ro`,
    "-e", "SONAR_HOST_URL=http://sonarqube:9000", "-e", "SONAR_TOKEN",
    SCANNER_IMAGE,
    `-Dsonar.projectKey=${config.sonar.projectKey}`, `-Dsonar.projectName=${config.sonar.projectName}`,
    ...Object.entries(config.sonar.properties ?? {}).map(([key, value]) => `-D${key}=${Array.isArray(value) ? value.join(",") : value}`),
  ];
}

async function analysisCredentials(config, log) {
  const { projectKey, projectName, url: baseUrl } = config.sonar;
  const token = process.env.SONAR_TOKEN?.trim();
  if (token) return { token, credentials: `${token}:` };
  const directory = sonarStateDir(config);
  const file = path.join(directory, "sonar-admin-password");
  let password = existsSync(file) ? readFileSync(file, "utf8").trim() : null;
  if (!password) {
    if (!(await sonarRequest("/api/authentication/validate", { credentials: "admin:admin", baseUrl })).valid) {
      throw new Error("Set SONAR_TOKEN to a project analysis token; this SonarQube instance has no saved local admin credentials.");
    }
    password = `${randomBytes(32).toString("hex")}Aa1!`;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(file, password, { flag: "wx", mode: 0o600 });
    await sonarRequest("/api/users/change_password", {
      credentials: "admin:admin", baseUrl, data: { login: "admin", previousPassword: "admin", password },
    });
    log(`Initialized local SonarQube credentials in ${directory}.`);
  }
  const credentials = `admin:${password}`;
  const projects = await sonarRequest(`/api/projects/search?projects=${encodeURIComponent(projectKey)}`, { credentials, baseUrl });
  if (projects.paging.total === 0) {
    await sonarRequest("/api/projects/create", { credentials, baseUrl, data: { project: projectKey, name: projectName } });
  }
  const temporaryToken = `qa-kit-${randomBytes(8).toString("hex")}`;
  const generated = await sonarRequest("/api/user_tokens/generate", {
    credentials, baseUrl, data: { name: temporaryToken, type: "PROJECT_ANALYSIS_TOKEN", projectKey },
  });
  if (!generated.token) throw new Error("SonarQube did not return an analysis token.");
  return { token: generated.token, credentials, temporaryToken };
}

function runScanner(config, env) {
  return new Promise((resolve, reject) => {
    let output = "";
    let id;
    const child = spawn(dockerExecutable(), scannerArgs(config), { cwd: config.root, stdio: ["ignore", "pipe", "inherit"], env });
    child.stdout.on("data", (data) => {
      process.stdout.write(data);
      output = (output + data.toString()).slice(-4000);
      id ||= /\/api\/ce\/task\?id=([a-f0-9-]{36})(?:\s|$)/.exec(output)?.[1];
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) reject(new Error(`SonarQube scanner exited ${code}`));
      else if (!id) reject(new Error("SonarQube scanner did not return an analysis task ID."));
      else resolve(id);
    });
  });
}

export async function sonarScan(config, { coverage = true, log = console.log } = {}) {
  if (!config.sonar) throw new Error("SonarQube is disabled in qa.config (sonar: false).");
  const resultDir = path.join(config.root, "security-results", "sonar");
  mkdirSync(resultDir, { recursive: true });
  const result = { state: "running", startedAt: new Date().toISOString(), projectKey: config.sonar.projectKey };
  const save = () => writeFileSync(path.join(resultDir, "summary.json"), JSON.stringify(result, null, 2));
  save();
  let session;
  let failure;
  try {
    const docker = await dockerAvailability();
    if (!docker.available) throw new Error(docker.reason);
    await waitForSonar(config.sonar.url);
    if (coverage) {
      log("Generating test coverage for SonarQube...");
      await generateCoverage(config);
    }
    session = await analysisCredentials(config, log);
    const taskId = await runScanner(config, { ...process.env, SONAR_TOKEN: session.token });
    const baseUrl = config.sonar.url;
    const deadline = Date.now() + 120_000;
    while (true) {
      const { task } = await sonarRequest(`/api/ce/task?id=${taskId}`, { credentials: session.credentials, baseUrl });
      if (task.status === "SUCCESS") { result.analysisId = task.analysisId; break; }
      if (["FAILED", "CANCELED"].includes(task.status)) throw new Error(`SonarQube analysis processing ${task.status.toLowerCase()}.`);
      if (Date.now() >= deadline) throw new Error("SonarQube analysis processing timed out.");
      await delay(500);
    }
    const gate = await sonarRequest(`/api/qualitygates/project_status?analysisId=${result.analysisId}`, { credentials: session.credentials, baseUrl });
    result.qualityGate = gate.projectStatus.status;
    result.dashboard = `${baseUrl}/dashboard?id=${encodeURIComponent(config.sonar.projectKey)}`;
    result.state = "passed";
    log(`SonarQube analysis processed. Quality gate: ${result.qualityGate}. ${result.dashboard}`);
  } catch (error) {
    failure = error;
    result.state = "failed";
    result.error = error.message;
  }
  if (session?.temporaryToken) {
    try {
      await sonarRequest("/api/user_tokens/revoke", { credentials: session.credentials, baseUrl: config.sonar.url, data: { name: session.temporaryToken } });
    } catch (error) {
      result.state = "failed";
      result.error = `Unable to revoke temporary SonarQube token: ${error.message}`;
      failure ??= new Error(result.error);
    }
  }
  result.finishedAt = new Date().toISOString();
  save();
  if (failure) throw failure;
  return result;
}
