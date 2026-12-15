import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { openaiPlan, suggest } from "../src/suggest.mjs";

const cli = fileURLToPath(new URL("../bin/qa.mjs", import.meta.url));

function project(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-suggest-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "src"));
  mkdirSync(path.join(root, "qa-tests"));
  mkdirSync(path.join(root, "test-results"));
  writeFileSync(path.join(root, "package.json"), '{"name":"example"}');
  writeFileSync(path.join(root, "src", "app.mjs"), "PRIVATE_SOURCE_SENTINEL");
  writeFileSync(path.join(root, "qa-tests", "smoke.spec.mjs"), "PRIVATE_TEST_SENTINEL");
  writeFileSync(path.join(root, "qa.playwright.config.mjs"), "throw new Error('must not execute');");
  writeFileSync(path.join(root, "qa.config.mjs"), "throw new Error('must not execute');");
  writeFileSync(path.join(root, "test-results", "generated.spec.mjs"), "");
  return root;
}

test("local suggestions show discovered files without running configuration or modifying the project", async (t) => {
  const root = project(t);
  const output = [];
  await suggest(root, { journey: "A user completes a calculation", log: (line) => output.push(line) });
  const text = output.join("\n");
  assert.match(text, /qa-tests\/smoke\.spec\.mjs/);
  assert.match(text, /qa\.playwright\.config\.mjs/);
  assert.doesNotMatch(text, /generated\.spec\.mjs|PRIVATE_SOURCE_SENTINEL|PRIVATE_TEST_SENTINEL/);
  assert.match(text, /does not analyze test contents/);
  assert.equal(readFileSync(path.join(root, "qa.config.mjs"), "utf8"), "throw new Error('must not execute');");
  const run = spawnSync(process.execPath, [cli, "suggest", "--root", root], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /qa-tests\/smoke\.spec\.mjs/);
});

test("OpenAI suggestions require confirmation and send only the reviewed description", async (t) => {
  const root = project(t);
  const output = [];
  let requests = 0;
  const request = async (url, options) => {
    requests++;
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    assert.equal(body.input[1].content, "A user completes a calculation");
    assert.doesNotMatch(options.body, /PRIVATE_SOURCE_SENTINEL|PRIVATE_TEST_SENTINEL|qa-tests/);
    return new Response(JSON.stringify({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({
        assumptions: ["The expected result needs confirmation."],
        cases: [{ title: "Valid input", reason: "Covers the main flow", expected: "Confirm the result." }],
      }) }] }],
    }), { status: 200 });
  };
  const options = { journey: "A user completes a calculation", openai: true, model: "test-model", key: "test-key-not-real", request, log: (line) => output.push(line) };
  await suggest(root, { ...options, confirm: async () => false });
  assert.equal(requests, 0);
  await suggest(root, { ...options, confirm: async () => true });
  assert.equal(requests, 1);
  assert.match(output.join("\n"), /Valid input/);
  assert.doesNotMatch(output.join("\n"), /test-key-not-real/);
});

test("OpenAI errors, refusals and invalid output fail explicitly", async () => {
  const base = { journey: "A user saves a result", model: "test-model", key: "test-key-not-real" };
  await assert.rejects(openaiPlan({ ...base, request: async () => new Response("", { status: 401 }) }), /HTTP 401/);
  await assert.rejects(openaiPlan({ ...base, request: async () => new Response(JSON.stringify({
    status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }],
  })) }), /declined/);
  await assert.rejects(openaiPlan({ ...base, request: async () => new Response(JSON.stringify({
    status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: '{"cases":[]}' }] }],
  })) }), /invalid test plan/);
  const run = spawnSync(process.execPath, [cli, "suggest", "--openai", "--model", "test-model", "--journey", "test"], { encoding: "utf8" });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /interactive terminal/);
});
