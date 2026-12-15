import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig, normalizeConfig } from "../src/config.mjs";
import { init } from "../src/init.mjs";
import { discoverSetup, guidedInit } from "../src/guided-init.mjs";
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
  assert.equal(pkg.scripts["test:coverage"], "qa-kit coverage");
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

test("guided setup confirms mixed-stack suites and produces a reviewable test-gap prompt", async (t) => {
  const root = tempProject(t, {
    "package.json": JSON.stringify({ name: "shop", scripts: { test: "npm run check" }, devDependencies: { "@playwright/test": "1" } }),
    "test/cart.test.mjs": 'import { test } from "node:test";',
    "node_modules/ignored.test.mjs": "",
    "src/cart.mjs": "",
    "playwright.config.mjs": "",
    "Shop.sln": "",
    "pom.xml": "",
    "build.gradle": "",
  });
  const answers = ["1,2,3,4,5,6,7", "", "y", "", "", "", "", "npm", '["run","check"]', "test-results/*.xml", "", "", "y", "src/**", "y", "y"];
  const output = [];
  assert.equal(await guidedInit(root, { log: (line) => output.push(line), ask: async () => {
    assert.ok(answers.length, "unexpected question");
    return answers.shift();
  } }), true);
  assert.equal(answers.length, 0);
  const config = await loadConfig(root);
  assert.deepEqual(config.suites.map((suite) => suite.type), ["node", "playwright", "pytest", "dotnet", "maven", "gradle", "command"]);
  assert.deepEqual(config.suites[0].files, ["**/*.test.{js,mjs,cjs}"]);
  assert.deepEqual(config.suites[1].args, ["--config", "playwright.config.mjs"]);
  assert.equal(config.suites[3].project, "Shop.sln");
  assert.deepEqual(config.suites[6].args, ["run", "check"]);
  assert.deepEqual(config.suites[6].reports, ["test-results/*.xml"]);
  assert.equal(config.suites[6].format, "junit");
  assert.deepEqual(config.coverage.node.include, ["src/**"]);
  assert.deepEqual(discoverSetup(root).tests, ["test/cart.test.mjs"]);
  const prompt = readFileSync(path.join(root, "qa-test-plan.prompt.md"), "utf8");
  assert.match(prompt, /test\/cart\.test\.mjs/);
  assert.match(prompt, /do not assume a missing file means a missing scenario/i);
  assert.doesNotMatch(prompt, /import \{ test \}/);
  assert.ok(output.some((line) => line.includes("Proposed qa.config.mjs")));
});

test("guided setup cancels without changes and protects existing config and prompts", async (t) => {
  const root = tempProject(t, { "package.json": '{"name":"shop"}' });
  const answers = ["", "", "n", "n"];
  assert.equal(await guidedInit(root, { log: () => {}, ask: async () => answers.shift() }), false);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")), { name: "shop" });
  assert.equal(existsSync(path.join(root, "qa.config.mjs")), false);
  writeFileSync(path.join(root, "qa-test-plan.prompt.md"), "existing prompt");
  const promptAnswers = ["", "", "y"];
  await assert.rejects(guidedInit(root, { log: () => {}, ask: async () => promptAnswers.shift() }), /already exists/);
  assert.equal(readFileSync(path.join(root, "qa-test-plan.prompt.md"), "utf8"), "existing prompt");
  assert.equal(existsSync(path.join(root, "qa.config.mjs")), false);
  writeFileSync(path.join(root, "qa.config.js"), "// existing");
  await assert.rejects(guidedInit(root, { log: () => {}, ask: async () => "", force: true }), /already exists/);
  assert.equal(readFileSync(path.join(root, "qa.config.js"), "utf8"), "// existing");
});

test("guided mode requires a terminal and --yes preserves non-interactive initialization", (t) => {
  const root = tempProject(t, { "package.json": '{"name":"shop"}' });
  const cli = fileURLToPath(new URL("../bin/qa.mjs", import.meta.url));
  const guided = spawnSync(process.execPath, [cli, "init", "--guided", "--root", root], { encoding: "utf8" });
  assert.notEqual(guided.status, 0);
  assert.match(guided.stderr, /requires an interactive terminal/);
  const legacy = spawnSync(process.execPath, [cli, "init", "--yes", "--root", root], { encoding: "utf8" });
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(readFileSync(path.join(root, "qa.config.mjs"), "utf8"), /type: "node"/);
});

test("a guided Node setup runs the selected tests and generates an Allure report", async (t) => {
  const root = tempProject(t, {
    "package.json": '{"name":"shop"}',
    "unit/cart.test.mjs": 'import { test } from "node:test"; import assert from "node:assert/strict"; test("cart", () => assert.equal(2 + 2, 4));',
  });
  const answers = ["1", "unit/*.test.mjs", "y", "", "n", "n", "y"];
  await guidedInit(root, { log: () => {}, ask: async () => {
    assert.ok(answers.length, "unexpected question");
    return answers.shift();
  } });
  const cli = fileURLToPath(new URL("../bin/qa.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [cli, "test", "--root", root], { encoding: "utf8", timeout: 30000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /PASS\s+Node tests/);
  assert.equal(existsSync(path.join(root, "allure-report", "index.html")), true);
});
