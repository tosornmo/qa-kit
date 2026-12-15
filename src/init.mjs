import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const IGNORED = [".qa-kit/", "allure-results/", "allure-report/", "coverage/", "security-results/", "performance-results/", "test-results/", "playwright-report/"];
const SCRIPTS = { "test:all": "qa-kit test", "test:coverage": "qa-kit coverage", "sonar:scan": "qa-kit sonar scan", "security:zap": "qa-kit zap", "test:performance": "qa-kit perf", control: "qa-kit control" };

/** Detects which suite adapters fit the project so the generated config starts close to working. */
export function detectStack(root) {
  const has = (file) => existsSync(path.join(root, file));
  const pkg = has("package.json") ? JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) : null;
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  return {
    node: Boolean(pkg),
    playwright: Boolean(deps["@playwright/test"]) || ["playwright.config.js", "playwright.config.mjs", "playwright.config.ts"].some(has),
    vite: Boolean(deps.vite),
    python: ["pyproject.toml", "requirements.txt", "requirements-dev.txt", "pytest.ini", "setup.cfg"].some(has),
    name: pkg?.name ?? path.basename(root),
  };
}

export function configTemplate(stack) {
  const suites = [
    stack.node && `    { name: "Unit tests", type: "node", epic: "Unit tests", files: ["test/**/*.test.{js,mjs}"] },`,
    stack.python && `    { name: "API tests", type: "pytest", epic: "API" },`,
    stack.playwright && `    { name: "End-to-end tests", type: "playwright", epic: "End-to-end" },`,
  ].filter(Boolean).join("\n") || `    // { name: "Tests", type: "command", command: "make", args: ["test"] },`;
  return `import { defineConfig } from "@tosornmo/qa-kit";

// Reference: https://github.com/tosornmo/qa-kit#configuration
export default defineConfig({
  name: ${JSON.stringify(stack.name)},
  suites: [
${suites}
  ],
  // Long-running processes the dashboard (qa control) starts and stops. "url" marks readiness.
  services: {
${stack.vite ? `    web: { label: "Frontend", command: process.execPath, args: ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", "5173", "--strictPort"], url: "http://127.0.0.1:5173" },\n` : ""}  },
${stack.vite ? `  build: { command: process.execPath, args: ["node_modules/vite/bin/vite.js", "build"] },\n` : ""}  coverage: {
${stack.node ? `    node: { files: ["test/**/*.test.{js,mjs}"], include: ["src/**"] },\n` : ""}${stack.python ? `    python: { rcfile: ".coveragerc" },\n` : ""}${stack.playwright ? `    // e2e: { sourceRoot: "" }, // requires specs to import test from "@tosornmo/qa-kit/playwright"\n` : ""}  },
  sonar: { projectKey: ${JSON.stringify(stack.name.replace(/[^\w.:-]+/g, "-"))} },
  // zap: { playwrightConfig: "security/zap.playwright.config.js", requiredRequests: [{ method: "GET", path: "/" }] },
  // performance: { journey: "performance/journey.mjs", servers: ({ apiPort, webPort, outDir, python }) => [...] },
});
`;
}

export function sonarProperties(stack, { extraExclusions = [], extraTestInclusions = [] } = {}) {
  return [
    "# Project key and name are passed by qa sonar scan from qa.config.mjs.",
    "sonar.sources=.",
    `sonar.exclusions=${["**/node_modules/**", "**/.venv/**", "coverage/**", "allure-*/**", "security-results/**", "performance-results/**", "test-results/**", "playwright-report/**", ...extraExclusions].join(",")}`,
    "sonar.tests=.",
    `sonar.test.inclusions=${["**/*.test.*", "**/test_*.py", "**/tests/**", "e2e/**", ...extraTestInclusions].join(",")}`,
    stack.node && "sonar.javascript.lcov.reportPaths=coverage/lcov.info,coverage/e2e/lcov.info",
    stack.python && "sonar.python.coverage.reportPaths=coverage/python.xml",
    "",
  ].filter((line) => line !== false).join("\n");
}

export function updateGitignore(root, log = console.log) {
  const gitignore = path.join(root, ".gitignore");
  const current = existsSync(gitignore) ? readFileSync(gitignore, "utf8") : "";
  const present = new Set(current.split(/\r?\n/).map((line) => line.trim()));
  const missing = IGNORED.filter((entry) => !present.has(entry) && !present.has(entry.replace(/\/$/, "")));
  if (missing.length) {
    writeFileSync(gitignore, `${current}${current && !current.endsWith("\n") ? "\n" : ""}\n# qa-kit\n${missing.join("\n")}\n`);
    log(`update .gitignore (${missing.length} entries)`);
  }
}

export async function init(root, { force = false, log = console.log, config = null, next = "\nNext: review qa.config.mjs, then run `npm exec -- qa-kit test`." } = {}) {
  const stack = detectStack(root);
  const write = (file, contents) => {
    const target = path.join(root, file);
    if (existsSync(target) && !force) return log(`skip   ${file} (exists; use --force to overwrite)`);
    writeFileSync(target, contents);
    log(`create ${file}`);
  };
  write("qa.config.mjs", config ?? configTemplate(stack));
  write("sonar-project.properties", sonarProperties(stack));

  updateGitignore(root, log);

  if (stack.node) {
    const file = path.join(root, "package.json");
    const pkg = JSON.parse(readFileSync(file, "utf8"));
    pkg.scripts ??= {};
    const added = Object.entries(SCRIPTS).filter(([name]) => !(name in pkg.scripts));
    for (const [name, command] of added) pkg.scripts[name] = command;
    if (added.length) {
      writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
      log(`update package.json scripts: ${added.map(([name]) => name).join(", ")}`);
    }
  }
  log(next);
  return stack;
}
