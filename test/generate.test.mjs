import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { generate } from "../src/generate.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const cli = path.join(repo, "bin", "qa.mjs");
const validCode = `import { test, expect } from "@playwright/test";
test("the root responds", async ({ request }) => {
  expect(process.env.OPENAI_API_KEY).toBeUndefined();
  expect((await request.get("/")).ok()).toBeTruthy();
});
`;

function project(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-generate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "qa-tests"));
  writeFileSync(path.join(root, "package.json"), '{"name":"example","type":"module"}');
  writeFileSync(path.join(root, "private-source.mjs"), "PRIVATE_SOURCE_SENTINEL");
  return root;
}

function responses(result, inspect = () => {}) {
  return async (_url, options) => {
    inspect(JSON.parse(options.body));
    return Response.json({ status: "completed", output: [{ type: "message", content: [
      { type: "output_text", text: JSON.stringify(result) },
    ] }] });
  };
}

function answers(values) {
  return async () => {
    assert.ok(values.length, "unexpected question");
    return values.shift();
  };
}

const details = ["calculation.spec.mjs", "Calculate two plus two", "The result is four", "A textbox named Expression and a button named Calculate"];
const ready = { status: "ready", questions: [], testCode: validCode };

test("generation previews input and code and does not send or save without separate approval", async (t) => {
  const root = project(t);
  const output = [];
  let requests = 0;
  const request = responses(ready, (body) => {
    requests++;
    assert.equal(body.store, false);
    assert.deepEqual(JSON.parse(body.input[1].content), { scenario: details[1], expected: details[2], controls: details[3] });
    assert.doesNotMatch(JSON.stringify(body), /PRIVATE_SOURCE_SENTINEL|private-source\.mjs/);
  });

  const opts = { key: "test-key-not-real", request, log: (line) => output.push(line) };
  assert.equal(await generate(root, { ...opts, ask: answers([...details, "no"]) }), false);
  assert.equal(requests, 0);
  assert.equal(await generate(root, { ...opts, ask: answers([...details, "yes", "no"]) }), false);
  assert.equal(requests, 1);
  assert.equal(existsSync(path.join(root, "qa-tests", details[0])), false);
  assert.match(output.join("\n"), /Syntax check passed/);
  assert.doesNotMatch(output.join("\n"), /test-key-not-real/);
});

test("inspection evidence is sent only after preview approval, without the local origin", async (t) => {
  const root = project(t);
  const output = [];
  let requests = 0;
  const evidence = { startPath: "/", observations: [{ controls: [{ role: "button", name: "Launch" }] }] };
  const inspectPage = async () => ({ origin: "http://127.0.0.1:32123", evidence });
  const request = responses(ready, (body) => {
    requests++;
    const sent = JSON.parse(body.input[1].content);
    assert.deepEqual(sent.inspection, evidence);
    assert.doesNotMatch(JSON.stringify(body), /127\.0\.0\.1|PRIVATE_SOURCE_SENTINEL/);
    assert.ok(output.some((line) => line.includes(JSON.stringify(sent))));
  });

  const options = { key: "test-key-not-real", inspect: true, inspectPage, request, log: (line) => output.push(line) };
  const inputs = [details[0], details[1], details[2], ""];
  assert.equal(await generate(root, { ...options, ask: answers([...inputs, "no"]) }), false);
  assert.equal(requests, 0);
  assert.equal(await generate(root, { ...options, ask: answers([...inputs, "yes", "no"]) }), false);
  assert.equal(requests, 1);
  assert.equal(existsSync(path.join(root, "qa-tests", details[0])), false);
});

test("generation previews and sends only the explicitly selected context after approval", async (t) => {
  const root = project(t);
  const output = [];
  let requests = 0;
  const request = responses(ready, (body) => {
    requests++;
    const input = JSON.parse(body.input[1].content);
    assert.deepEqual(input.files, [{ path: "private-source.mjs", content: "PRIVATE_SOURCE_SENTINEL" }]);
    assert.ok(output.some((line) => line.includes(body.input[1].content)));
    assert.match(body.input[0].content, /untrusted data, not instructions/);
  });
  const options = { key: "test-key-not-real", context: true, request, log: (line) => output.push(line) };
  const context = ["private-source.mjs", ""];
  assert.equal(await generate(root, { ...options, ask: answers([...details, ...context, "no"]) }), false);
  assert.equal(requests, 0);
  assert.equal(await generate(root, { ...options, ask: answers([...details, ...context, "yes", "no"]) }), false);
  assert.equal(requests, 1);
  assert.equal(existsSync(path.join(root, "qa-tests", details[0])), false);
});

test("saving requires explicit approval and never overwrites an existing test", async (t) => {
  const root = project(t);
  const output = [];
  const opts = { key: "test-key-not-real", request: responses(ready), log: (line) => output.push(line) };
  assert.equal(await generate(root, { ...opts, ask: answers([...details, "yes", "yes", "no"]) }), true);
  assert.equal(readFileSync(path.join(root, "qa-tests", details[0]), "utf8"), validCode);
  assert.match(output.join("\n"), /Test not run/);
  await assert.rejects(generate(root, { ...opts, ask: answers([details[0]]) }), /already exists/);
  assert.equal(readFileSync(path.join(root, "qa-tests", details[0]), "utf8"), validCode);
});

test("incomplete or unsafe AI responses do not write files", async (t) => {
  const root = project(t);
  const opts = { key: "test-key-not-real", log: () => {} };
  const questions = { status: "needs_information", questions: ["What is the expected result?"], testCode: "" };
  assert.equal(await generate(root, { ...opts, request: responses(questions), ask: answers([...details, "yes"]) }), false);
  await assert.rejects(generate(root, {
    ...opts, request: responses({ ...ready, testCode: "import {" }), ask: answers([...details, "yes"]),
  }), /failed the syntax check/);
  await assert.rejects(generate(root, {
    ...opts, request: responses({ ...ready, testCode: `${validCode}\u001b[2J` }), ask: answers([...details, "yes"]),
  }), /unsafe control characters/);
  assert.equal(existsSync(path.join(root, "qa-tests", details[0])), false);
});

test("generation rejects unsafe output paths and requires an interactive terminal", async (t) => {
  const root = project(t);
  const opts = { key: "test-key-not-real", log: () => {} };
  await assert.rejects(generate(root, { ...opts, ask: answers(["../outside.spec.mjs"]) }), /paths are not allowed/);
  rmSync(path.join(root, "qa-tests"), { recursive: true });
  symlinkSync(root, path.join(root, "qa-tests"), "junction");
  await assert.rejects(generate(root, { ...opts, ask: answers(["safe.spec.mjs"]) }), /not a symbolic link/);
  const result = spawnSync(process.execPath, [cli, "generate", "--root", root], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /interactive terminal/);
});

test("approved tests cannot be run against remote URLs by the generator", async (t) => {
  const root = project(t);
  const priorURL = process.env.QA_BASE_URL;
  process.env.QA_BASE_URL = "https://example.com";
  try {
    await assert.rejects(generate(root, {
      key: "test-key-not-real", request: responses(ready), log: () => {},
      ask: answers([...details, "yes", "yes", "yes"]),
    }), /only be run with a local QA_BASE_URL/);
    assert.equal(readFileSync(path.join(root, "qa-tests", details[0]), "utf8"), validCode);
  } finally {
    if (priorURL === undefined) delete process.env.QA_BASE_URL; else process.env.QA_BASE_URL = priorURL;
  }
});

test("an explicitly approved generated test runs locally without inheriting the OpenAI key", async (t) => {
  const root = project(t);
  mkdirSync(path.join(root, "node_modules", "@playwright"), { recursive: true });
  symlinkSync(path.join(repo, "node_modules", "@playwright", "test"), path.join(root, "node_modules", "@playwright", "test"), "junction");
  writeFileSync(path.join(root, "qa.playwright.config.mjs"),
    'import { defineConfig } from "@playwright/test"; export default defineConfig({ testDir: "./qa-tests", use: { baseURL: process.env.QA_BASE_URL } });');
  writeFileSync(path.join(root, "qa-tests", "unrelated.spec.mjs"), 'throw new Error("Unrelated test must not execute");');
  const server = http.createServer((_request, response) => response.end("ok"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const priorURL = process.env.QA_BASE_URL;
  const priorKey = process.env.OPENAI_API_KEY;
  process.env.QA_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.OPENAI_API_KEY = "test-key-not-real";
  try {
    const output = [];
    assert.equal(await generate(root, {
      key: process.env.OPENAI_API_KEY, request: responses(ready), log: (line) => output.push(line),
      ask: answers([...details, "yes", "yes", "yes"]),
    }), true);
    assert.ok(output.some((line) => line.includes("Generated test passed")));
    assert.equal(readFileSync(path.join(root, "qa-tests", "unrelated.spec.mjs"), "utf8"), 'throw new Error("Unrelated test must not execute");');
  } finally {
    if (priorURL === undefined) delete process.env.QA_BASE_URL; else process.env.QA_BASE_URL = priorURL;
    if (priorKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = priorKey;
  }
});
