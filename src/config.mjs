import { existsSync, globSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const CONFIG_FILES = ["qa.config.mjs", "qa.config.js"];
const SUITE_TYPES = new Set(["node", "pytest", "playwright", "dotnet", "maven", "gradle", "command"]);
const REPORT_FORMATS = new Set(["junit", "trx"]);
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", ".venv"]);

/** Identity helper that gives editors a single place to document the configuration shape. */
export function defineConfig(config) {
  return config;
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (message) => { throw new Error(`qa.config: ${message}`); };

function command(value, where) {
  if (!isObject(value) || typeof value.command !== "string" || !value.command) fail(`${where}.command must be a non-empty string`);
  if (value.args !== undefined && (!Array.isArray(value.args) || value.args.some((arg) => typeof arg !== "string"))) fail(`${where}.args must be an array of strings`);
  if (value.env !== undefined && !isObject(value.env)) fail(`${where}.env must be an object`);
  return { args: [], env: {}, ...value };
}

function port(value, where, { allowAny = false } = {}) {
  if (!Number.isInteger(value) || value < (allowAny ? 0 : 1) || value > 65535) fail(`${where} must be a TCP port${allowAny ? " (0 = any free port)" : ""}`);
  return value;
}

/** Applies defaults and validates a project configuration. Functions are kept so projects can supply hooks. */
export function normalizeConfig(input, root) {
  if (!isObject(input)) fail("the default export must be an object");
  const name = input.name ?? path.basename(root);
  if (typeof name !== "string" || !name.trim()) fail("name must be a non-empty string");
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project";
  const stateDir = path.resolve(root, input.stateDir ?? ".qa-kit");
  if (path.relative(root, stateDir).startsWith("..")) fail("stateDir must stay inside the project");

  const suites = (input.suites ?? []).map((suite, index) => {
    const where = `suites[${index}]`;
    if (!isObject(suite) || typeof suite.name !== "string" || !suite.name) fail(`${where}.name is required`);
    if (!SUITE_TYPES.has(suite.type)) fail(`${where}.type must be one of ${[...SUITE_TYPES].join(", ")}`);
    if (suite.type === "node" && (!Array.isArray(suite.files) || !suite.files.length)) fail(`${where}.files must list test globs`);
    if (suite.type === "command") command(suite, where);
    if (suite.reports !== undefined && (!Array.isArray(suite.reports) || suite.reports.some((item) => typeof item !== "string"))) fail(`${where}.reports must be an array of globs`);
    if (suite.format !== undefined && !REPORT_FORMATS.has(suite.format)) fail(`${where}.format must be junit or trx`);
    return { epic: suite.name, args: [], env: {}, ...suite };
  });
  if (new Set(suites.map((suite) => suite.name)).size !== suites.length) fail("suite names must be unique");

  const services = Object.fromEntries(Object.entries(input.services ?? {}).map(([key, service]) => {
    if (!/^[a-z][a-z0-9-]*$/.test(key)) fail(`service name "${key}" must be lower-case kebab-case`);
    if (["build", "tests", "performance", "sonar-start", "sonar-stop", "sonar-scan", "zap"].includes(key)) fail(`service name "${key}" is reserved`);
    return [key, { label: key, ...command(service, `services.${key}`) }];
  }));

  const sonarPort = process.env.QA_SONAR_PORT ?? "9000";
  if (input.sonar !== false && input.sonar?.url === undefined) {
    if (!/^\d+$/.test(sonarPort)) fail("QA_SONAR_PORT must be a TCP port");
    port(Number(sonarPort), "QA_SONAR_PORT");
  }
  const sonar = input.sonar === false ? null : {
    url: `http://127.0.0.1:${Number(sonarPort)}`, projectKey: slug, projectName: name, ...(input.sonar ?? {}),
  };
  if (sonar && !/^[\w.:-]+$/.test(sonar.projectKey)) fail("sonar.projectKey contains unsupported characters");

  const zap = input.zap ? {
    port: 8098, targetPort: 5191, requiredRequests: [], ...input.zap,
  } : null;
  if (zap) {
    if (typeof zap.playwrightConfig !== "string") fail("zap.playwrightConfig is required");
    port(zap.port, "zap.port");
    port(zap.targetPort, "zap.targetPort");
    for (const [index, request] of zap.requiredRequests.entries()) {
      if (!isObject(request) || typeof request.method !== "string" || typeof request.path !== "string") fail(`zap.requiredRequests[${index}] needs method and path`);
    }
  }

  const performance = input.performance ? {
    apiPort: 8102, webPort: 5192, ...input.performance,
  } : null;
  if (performance) {
    if (typeof performance.journey !== "string") fail("performance.journey must point to a journey module");
    if (typeof performance.servers !== "function") fail("performance.servers must be a function returning api/web commands");
    port(performance.apiPort, "performance.apiPort");
    port(performance.webPort, "performance.webPort");
  }

  const coverage = {
    dir: "coverage", node: null, python: null, e2e: null, dotnet: null, commands: [], ...(input.coverage ?? {}),
  };
  coverage.commands.forEach((step, index) => command(step, `coverage.commands[${index}]`));
  if (sonar?.properties !== undefined && !isObject(sonar.properties)) fail("sonar.properties must be an object of sonar.* keys");

  const control = {
    port: Number(process.env.QA_CONTROL_PORT) || 5400, title: `${name} control panel`, links: [], ...(input.control ?? {}),
  };
  port(control.port, "control.port", { allowAny: true });

  return {
    name, slug, root, stateDir,
    python: { venv: ".venv", ...(input.python ?? {}) },
    allure: { resultsDir: "allure-results", reportDir: "allure-report", ...(input.allure ?? {}) },
    suites, services,
    build: input.build ? command(input.build, "build") : null,
    coverage, sonar, zap, performance, control,
  };
}

export function findConfig(root) {
  return CONFIG_FILES.map((file) => path.join(root, file)).find((file) => existsSync(file));
}

export async function loadConfig(root = process.cwd()) {
  const resolved = path.resolve(root);
  const file = findConfig(resolved);
  if (!file) throw new Error(`No ${CONFIG_FILES.join(" or ")} found in ${resolved}. Run: npm exec -- qa-kit init`);
  const module = await import(pathToFileURL(file).href);
  return normalizeConfig(module.default, resolved);
}

/** Expands project-relative glob patterns in a stable order. */
export function expandFiles(root, patterns) {
  const exclude = (entry) => SKIPPED_DIRECTORIES.has(typeof entry === "string" ? path.basename(entry) : entry.name);
  return [...new Set(patterns.flatMap((pattern) => globSync(pattern, { cwd: root, exclude })))].sort();
}

/** Resolves a package from the project first, then from qa-kit's own dependencies. */
export function resolvePackageRoot(root, name) {
  for (const base of [path.join(root, "package.json"), import.meta.url]) {
    try {
      const entry = createRequire(base).resolve(name);
      let directory = path.dirname(entry);
      while (path.basename(directory) !== name.split("/").at(-1) && path.dirname(directory) !== directory) directory = path.dirname(directory);
      if (existsSync(path.join(directory, "package.json"))) return directory;
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
    }
  }
  throw new Error(`Cannot find the ${name} package. Install it in the project.`);
}
