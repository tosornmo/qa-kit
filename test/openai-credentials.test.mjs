import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { projectOpenAIKey } from "../src/openai-credentials.mjs";

const fakeKey = "synthetic-openai-key";

function project(t, git = false) {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-openai-key-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (git) {
    const result = spawnSync("git", ["init", "-q"], { cwd: root });
    assert.equal(result.status, 0, String(result.stderr));
  }
  return root;
}

test("first use stores a private ignored project key and later uses it without prompting", async (t) => {
  const root = project(t, true);
  const logs = [];
  const options = { askSecret: async () => fakeKey, log: (line) => logs.push(line) };
  assert.equal(await projectOpenAIKey(root, options), fakeKey);
  const file = path.join(root, ".qa-kit", "openai.key");
  assert.equal(readFileSync(file, "utf8"), fakeKey);
  if (process.platform !== "win32") assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.equal(spawnSync("git", ["check-ignore", "-q", "--", ".qa-kit/openai.key"], { cwd: root }).status, 0);
  assert.doesNotMatch(logs.join("\n"), new RegExp(fakeKey));
  assert.equal(await projectOpenAIKey(root, { askSecret: () => assert.fail("unexpected prompt") }), fakeKey);
});

test("an environment key overrides the saved key without writing or prompting", async (t) => {
  const root = project(t);
  const key = await projectOpenAIKey(root, { envKey: "environment-key", askSecret: () => assert.fail("unexpected prompt") });
  assert.equal(key, "environment-key");
  assert.equal(existsSync(path.join(root, ".qa-kit")), false);
  assert.equal(existsSync(path.join(root, ".gitignore")), false);
});

test("cancellation and invalid input never save a key or change ignore rules", async (t) => {
  const root = project(t);
  const options = { log: () => {} };
  await assert.rejects(projectOpenAIKey(root, { ...options, askSecret: async () => "" }), /cancelled/);
  await assert.rejects(projectOpenAIKey(root, { ...options, askSecret: async () => "not a valid key" }), /without whitespace/);
  assert.equal(existsSync(path.join(root, ".qa-kit")), false);
  assert.equal(existsSync(path.join(root, ".gitignore")), false);
});

test("key storage rejects symlinks, unsafe permissions and tracked files", async (t) => {
  const root = project(t, true);
  const directory = path.join(root, ".qa-kit");
  const file = path.join(directory, "openai.key");
  const options = { askSecret: async () => fakeKey, log: () => {} };
  symlinkSync(root, directory, "junction");
  await assert.rejects(projectOpenAIKey(root, options), /regular directory/);
  rmSync(directory);
  mkdirSync(directory);
  const target = path.join(root, "unrelated");
  writeFileSync(target, fakeKey);
  symlinkSync(target, file);
  await assert.rejects(projectOpenAIKey(root, options), /symbolic link/);
  rmSync(file);
  writeFileSync(file, fakeKey, { mode: 0o600 });
  if (process.platform !== "win32") {
    chmodSync(file, 0o644);
    await assert.rejects(projectOpenAIKey(root, options), /permissions to 600/);
    chmodSync(file, 0o600);
  }
  const added = spawnSync("git", ["add", "-f", "--", ".qa-kit/openai.key"], { cwd: root });
  assert.equal(added.status, 0, String(added.stderr));
  await assert.rejects(projectOpenAIKey(root, options), /tracked by Git/);
});

test("non-Git projects receive an ignore rule before the key is written", async (t) => {
  const root = project(t);
  await projectOpenAIKey(root, { askSecret: async () => fakeKey, log: () => {} });
  assert.match(readFileSync(path.join(root, ".gitignore"), "utf8"), /^\/\.qa-kit\/openai\.key$/m);
});

test("a conflicting nested Git ignore rule prevents saving the key", async (t) => {
  const root = project(t, true);
  mkdirSync(path.join(root, ".qa-kit"));
  writeFileSync(path.join(root, ".gitignore"), "/.qa-kit/*\n!/.qa-kit/.gitignore\n");
  writeFileSync(path.join(root, ".qa-kit", ".gitignore"), "!openai.key\n");
  await assert.rejects(projectOpenAIKey(root, { askSecret: async () => fakeKey, log: () => {} }), /Git does not ignore/);
  assert.equal(existsSync(path.join(root, ".qa-kit", "openai.key")), false);
});
