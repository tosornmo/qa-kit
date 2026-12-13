import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig, normalizeConfig } from "../src/config.mjs";
import { init } from "../src/init.mjs";
import { scannerArgs } from "../src/sonar-scan.mjs";
import { suiteCommand } from "../src/test-runner.mjs";

function tempProject(t, files = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-config-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

test("a minimal config gets safe defaults rooted in the project", () => {
  const root = path.resolve("/work/shop");
  const config = normalizeConfig({ name: "My Shop" }, root);
  assert.equal(config.root, root);
  assert.equal(config.sonar.projectKey, "my-shop");
  assert.equal(config.stateDir, path.join(root, ".qa-kit"));
  assert.equal(config.zap, null);
  assert.equal(config.performance, null);
  assert.deepEqual(config.suites, []);
});

test("invalid configs fail with a message naming the offending field", () => {
  const cases = [
    [{ name: " " }, /name/],
    [{ name: "x", suites: [{ name: "Unit", type: "mocha" }] }, /type/],
    [{ name: "x", services: { "Bad Name": { command: "node" } } }, /kebab-case/],
    [{ name: "x", services: { tests: { command: "node" } } }, /reserved/],
    [{ name: "x", zap: {} }, /playwrightConfig/],
    [{ name: "x", performance: { journey: "j.mjs" } }, /servers/],
    [{ name: "x", zap: { playwrightConfig: "z.js", port: 70000 } }, /port/],
  ];
  for (const [input, message] of cases) assert.throws(() => normalizeConfig(input, "/work"), message, JSON.stringify(input));
});

test("loadConfig reads qa.config.mjs from the project root", async (t) => {
  const root = tempProject(t, { "qa.config.mjs": 'export default { name: "Loaded", suites: [{ name: "Unit", type: "node", files: ["t/*.test.mjs"] }] };' });
  const config = await loadConfig(root);
  assert.equal(config.name, "Loaded");
  assert.equal(config.suites[0].epic, "Unit");
});

test("suite commands expand node globs and report empty matches instead of running nothing", (t) => {
  const root = tempProject(t, { "t/a.test.mjs": "", "t/b.test.mjs": "", "t/helper.mjs": "" });
  const config = normalizeConfig({ name: "x", suites: [
    { name: "Unit", type: "node", files: ["t/*.test.mjs"] },
    { name: "None", type: "node", files: ["missing/*.test.mjs"] },
    { name: "Custom", type: "command", command: "make", args: ["check"] },
  ] }, root);
  const unit = suiteCommand(config, config.suites[0]);
  assert.deepEqual(unit.args.slice(-2).map((file) => path.basename(file)), ["a.test.mjs", "b.test.mjs"]);
  assert.equal(unit.env.QA_ALLURE_EPIC, "Unit");
  assert.equal(unit.env.ALLURE_RESULTS_DIR, path.join(root, "allure-results"));
  assert.match(suiteCommand(config, config.suites[1]).error, /No files match/);
  const custom = suiteCommand(config, config.suites[2]);
  assert.equal(custom.command, "make");
  assert.deepEqual(custom.args, ["check"]);
});

test("the Sonar scanner receives the token by name only, never by value", () => {
  const config = normalizeConfig({ name: "Shop", sonar: { network: "shared_default" } }, "/work/shop");
  const args = scannerArgs(config);
  assert.equal(args[args.indexOf("--network") + 1], "shared_default");
  assert.equal(args[args.indexOf("SONAR_TOKEN") - 1], "-e");
  assert.ok(!args.some((arg) => arg.startsWith("SONAR_TOKEN=")));
  assert.ok(args.includes("-Dsonar.projectKey=shop"));
});

test("init scaffolds config and scripts without overwriting existing project files", async (t) => {
  const root = tempProject(t, {
    "package.json": JSON.stringify({ name: "shop", scripts: { "test:all": "custom" }, devDependencies: { "@playwright/test": "1" } }),
    ".gitignore": "node_modules/\n",
  });
  await init(root, { log: () => {} });
  const config = readFileSync(path.join(root, "qa.config.mjs"), "utf8");
  assert.match(config, /type: "playwright"/);
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts["test:all"], "custom", "Existing scripts are preserved");
  assert.equal(pkg.scripts["test:coverage"], "qa coverage");
  assert.match(readFileSync(path.join(root, ".gitignore"), "utf8"), /\.qa-kit\//);
  writeFileSync(path.join(root, "qa.config.mjs"), "// mine");
  await init(root, { log: () => {} });
  assert.equal(readFileSync(path.join(root, "qa.config.mjs"), "utf8"), "// mine");
  await init(root, { force: true, log: () => {} });
  assert.notEqual(readFileSync(path.join(root, "qa.config.mjs"), "utf8"), "// mine");
  mkdirSync(path.join(root, "node_modules", "@tosornmo"), { recursive: true });
  symlinkSync(fileURLToPath(new URL("..", import.meta.url)), path.join(root, "node_modules", "@tosornmo", "qa-kit"), "junction");
  assert.equal((await loadConfig(root)).name, "shop", "The generated config is valid");
});
