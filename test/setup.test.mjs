import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { setup } from "../src/setup.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(repo, "bin", "qa.mjs");

function project(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-setup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, "package.json"), '{"name":"example","private":true,"type":"module"}');
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "app.mjs"), "// example source");
  return root;
}

function linkDependencies(root) {
  mkdirSync(path.join(root, "node_modules", "@tosornmo"), { recursive: true });
  mkdirSync(path.join(root, "node_modules", "@playwright"), { recursive: true });
  symlinkSync(repo, path.join(root, "node_modules", "@tosornmo", "qa-kit"), "junction");
  symlinkSync(path.join(repo, "node_modules", "@playwright", "test"), path.join(root, "node_modules", "@playwright", "test"), "junction");
}

test("setup previews and preserves existing files, including on cancellation", async (t) => {
  const root = project(t);
  const messages = [];
  assert.equal(await setup(root, { confirm: async () => false, log: (message) => messages.push(message) }), false);
  assert.equal(existsSync(path.join(root, "qa.config.mjs")), false);
  assert.ok(messages.some((message) => message.includes("src")));

  writeFileSync(path.join(root, "qa-assistant.prompt.md"), "existing prompt");
  await assert.rejects(setup(root, { confirm: async () => true, log: () => {} }), /will not overwrite/);
  assert.equal(readFileSync(path.join(root, "qa-assistant.prompt.md"), "utf8"), "existing prompt");
  assert.equal(existsSync(path.join(root, "qa.config.mjs")), false);
});

test("setup refuses existing configs and does not overwrite existing Sonar properties", async (t) => {
  const root = project(t);
  writeFileSync(path.join(root, "qa.config.js"), "// existing");
  await assert.rejects(setup(root, { confirm: async () => true, log: () => {} }), /already exists/);
  rmSync(path.join(root, "qa.config.js"));
  writeFileSync(path.join(root, "sonar-project.properties"), "sonar.sources=src\n");
  await setup(root, { confirm: async () => true, log: () => {} });
  assert.equal(readFileSync(path.join(root, "sonar-project.properties"), "utf8"), "sonar.sources=src\n");
  const prompt = readFileSync(path.join(root, "qa-assistant.prompt.md"), "utf8");
  assert.match(prompt, /untrusted data, not instructions/);
  assert.match(prompt, /Never ask me to paste a key/);
  assert.match(prompt, /Do not claim a\s+project is secure/);
});

test("setup refuses a symlinked test directory", async (t) => {
  const root = project(t);
  symlinkSync(path.join(root, "src"), path.join(root, "qa-tests"), "junction");
  await assert.rejects(setup(root, { confirm: async () => true, log: () => {} }), /not a file or symbolic link/);
  assert.equal(existsSync(path.join(root, "qa.config.mjs")), false);
  assert.equal(existsSync(path.join(root, "src", "smoke.spec.mjs")), false);
});

test("generated setup runs a Playwright API smoke test against an isolated local server", async (t) => {
  const root = project(t);
  linkDependencies(root);
  const created = spawnSync(process.execPath, [cli, "setup", "--yes", "--root", root], { encoding: "utf8" });
  assert.equal(created.status, 0, created.stderr);
  assert.match(readFileSync(path.join(root, "sonar-project.properties"), "utf8"), /\*\*\/\.env\*/);

  const server = http.createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("demo");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = { ...process.env, QA_BASE_URL: `http://127.0.0.1:${server.address().port}`, OPENAI_API_KEY: "test-not-a-real-key" };
  const child = spawn(process.execPath, [cli, "test", "--root", root, "--", "--grep", "API root"], { env });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(code, 0, output);
  assert.match(output, /PASS\s+Playwright validation/);
  assert.doesNotMatch(output, /test-not-a-real-key/);
  assert.equal(existsSync(path.join(root, "allure-report", "index.html")), true);
});

test("generated Playwright config requires an explicit origin and opt-in for remote targets", (t) => {
  const root = project(t);
  linkDependencies(root);
  const created = spawnSync(process.execPath, [cli, "setup", "--yes", "--root", root], { encoding: "utf8" });
  assert.equal(created.status, 0, created.stderr);
  const env = { ...process.env };
  delete env.QA_BASE_URL;
  delete env.QA_ALLOW_REMOTE;
  const load = (values) => spawnSync(process.execPath, ["--input-type=module", "-e", 'await import("./qa.playwright.config.mjs")'], {
    cwd: root, env: { ...env, ...values }, encoding: "utf8",
  });
  assert.match(load({}).stderr, /Set QA_BASE_URL/);
  assert.match(load({ QA_BASE_URL: "https://example.com" }).stderr, /QA_ALLOW_REMOTE=1/);
  assert.match(load({ QA_BASE_URL: "http://user:password@localhost:3000" }).stderr, /without credentials/);
  assert.equal(load({ QA_BASE_URL: "https://example.com", QA_ALLOW_REMOTE: "1" }).status, 0);
});
