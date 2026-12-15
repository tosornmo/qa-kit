import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findConfig } from "./config.mjs";
import { discoverSetup } from "./guided-init.mjs";
import { sonarProperties, updateGitignore } from "./init.mjs";

const FILES = ["qa.config.mjs", "qa.playwright.config.mjs", "qa-tests/smoke.spec.mjs", "qa-assistant.prompt.md"];

const PLAYWRIGHT_CONFIG = `import { createRequire } from "node:module";
import { defineConfig } from "@playwright/test";

const baseURL = process.env.QA_BASE_URL;
if (!baseURL) throw new Error("Set QA_BASE_URL to the running test application (for example http://127.0.0.1:3000).");
const target = new URL(baseURL);
if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
  throw new Error("QA_BASE_URL must be an HTTP(S) origin without credentials, path, query or fragment.");
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && process.env.QA_ALLOW_REMOTE !== "1") {
  throw new Error("Remote test targets require explicit authorization and QA_ALLOW_REMOTE=1.");
}
const require = createRequire(import.meta.resolve("@tosornmo/qa-kit/package.json"));

export default defineConfig({
  testDir: "./qa-tests",
  reporter: [["list"], [require.resolve("allure-playwright"), { resultsDir: process.env.ALLURE_RESULTS_DIR ?? "allure-results" }]],
  use: { baseURL: target.origin },
});
`;

const SMOKE_TEST = `import { test, expect } from "@playwright/test";

// Replace the root path and assertions with the application's actual requirements.
test("API root responds successfully", async ({ request }) => {
  const response = await request.get("/");
  expect(response.ok()).toBeTruthy();
});

test("UI root loads successfully", async ({ page }) => {
  const response = await page.goto("/");
  expect(response).not.toBeNull();
  expect(response.ok()).toBeTruthy();
});
`;

export async function setup(root, { confirm, log = console.log } = {}) {
  const existing = findConfig(root);
  if (existing) throw new Error(`Configuration already exists at ${existing}; setup will not overwrite it.`);
  const testDir = path.join(root, "qa-tests");
  if (existsSync(testDir) && (lstatSync(testDir).isSymbolicLink() || !lstatSync(testDir).isDirectory())) {
    throw new Error("qa-tests must be a regular directory, not a file or symbolic link.");
  }
  const conflicts = FILES.filter((file) => existsSync(path.join(root, file)));
  if (conflicts.length) throw new Error(`Setup will not overwrite existing files: ${conflicts.join(", ")}`);
  const project = discoverSetup(root);
  if (!project.stack.node) throw new Error("The first setup scaffold requires a Node.js project with package.json.");

  log(`Project: ${root}`);
  log(`Source directory candidates: ${project.sources.join(", ") || "none detected"}`);
  log(`Candidate test files: ${project.tests.length ? project.tests.slice(0, 20).join(", ") : "none detected"}${project.tests.length > 20 ? ` (and ${project.tests.length - 20} more)` : ""}`);
  log(`Will create: ${FILES.join(", ")}${existsSync(path.join(root, "sonar-project.properties")) ? "" : ", sonar-project.properties"}.`);
  log("Will add missing .gitignore entries. Existing files are not overwritten; no tests, scans or network requests run during setup.");
  log("The Playwright suite will run specs in qa-tests; review that directory before running it.");
  if (!await confirm()) {
    log("Setup cancelled; no files changed.");
    return false;
  }

  const config = {
    name: project.stack.name,
    suites: [{ name: "Playwright validation", type: "playwright", args: ["--config", "qa.playwright.config.mjs"] }],
  };
  const contents = [
    `export default ${JSON.stringify(config, null, 2)};\n`,
    PLAYWRIGHT_CONFIG,
    SMOKE_TEST,
    readFileSync(new URL("./setup-prompt.md", import.meta.url), "utf8"),
  ];
  mkdirSync(testDir, { recursive: true });
  for (const [index, file] of FILES.entries()) {
    writeFileSync(path.join(root, file), contents[index], { flag: "wx" });
    log(`create ${file}`);
  }
  const sonar = path.join(root, "sonar-project.properties");
  if (!existsSync(sonar)) {
    writeFileSync(sonar, sonarProperties(project.stack, {
      extraExclusions: [".env*", "**/.env*", "**/*.pem", "**/*.key"],
      extraTestInclusions: ["**/*.spec.*", "qa-tests/**"],
    }), { flag: "wx" });
    log("create sonar-project.properties");
  } else {
    log("keep   sonar-project.properties");
  }
  updateGitignore(root, log);
  log("\nNext: review qa-assistant.prompt.md and qa-tests/smoke.spec.mjs. Start a test app, set QA_BASE_URL, then run `npm exec -- qa-kit test`.");
  log("Source security scanning requires a configured local SonarQube; no security scan has run. The optional OpenAI test planner is separate.");
  return true;
}
