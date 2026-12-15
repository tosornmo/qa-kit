import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { generate } from "../src/generate.mjs";
import { inspectApp } from "../src/inspect-app.mjs";
import { localOrigin } from "../src/local-browser.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

async function server(t, handler) {
  const instance = http.createServer(handler);
  await new Promise((resolve) => instance.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => instance.close(resolve)));
  return `http://127.0.0.1:${instance.address().port}`;
}

function answers(values) {
  return async () => {
    assert.ok(values.length, "unexpected question");
    return values.shift();
  };
}

test("inspection requires a local origin and explicit approval before opening", async (t) => {
  let visits = 0;
  const baseURL = await server(t, (_request, response) => { visits++; response.end("ok"); });
  assert.equal(await inspectApp(root, { baseURL, ask: answers(["no"]), log: () => {} }), null);
  assert.equal(visits, 0);
  for (const value of ["https://example.com", "http://127.0.0.1:5173/private", "http://user:pass@localhost:5173", "http://localhost:5173/?token=x"]) {
    assert.throws(() => localOrigin(value), /local|origin/);
  }
  assert.equal(localOrigin("http://[::1]:5173"), "http://[::1]:5173");
});

test("inspection selects accessible names, separately approves clicks and blocks other origins and writes", async (t) => {
  let otherRequests = 0;
  const other = await server(t, (_request, response) => { otherRequests++; response.end("unexpected"); });
  let posts = 0;
  const baseURL = await server(t, (request, response) => {
    if (request.method !== "GET") { posts++; response.end("unexpected"); return; }
    response.setHeader("Content-Type", "text/html");
    response.end(`<!doctype html><html><body>
      <button onclick="document.getElementById('next').hidden = false">Launch Calculator</button>
      <label>Amount<input value="PRIVATE_INPUT_VALUE"></label>
      <p>PRIVATE_PAGE_TEXT</p>
      <div id="next" hidden><button>2</button><button>+</button><div role="status" aria-label="Calculator result">0</div></div>
      <script>fetch('/write', { method: 'POST' }).catch(() => {}); fetch(${JSON.stringify(other)}).catch(() => {});</script>
    </body></html>`);
  });
  const output = [];
  const inspected = await inspectApp(root, {
    baseURL, log: (line) => output.push(line),
    ask: answers(["yes", "1,999", "1", "999", "1", "yes", "all", ""]),
  });
  assert.equal(inspected.origin, baseURL);
  assert.equal(inspected.evidence.startPath, "/");
  assert.deepEqual(inspected.evidence.observations[0], { controls: [{ role: "button", name: "Launch Calculator" }] });
  assert.deepEqual(inspected.evidence.observations[1].afterClick, { role: "button", name: "Launch Calculator" });
  assert.ok(inspected.evidence.observations[1].controls.some((item) => item.role === "button" && item.name === "2"));
  assert.ok(inspected.evidence.observations[1].controls.some((item) => item.role === "status" && item.name === "Calculator result"));
  assert.doesNotMatch(JSON.stringify(inspected.evidence), /PRIVATE_INPUT_VALUE|PRIVATE_PAGE_TEXT/);
  assert.doesNotMatch(output.join("\n"), /PRIVATE_INPUT_VALUE|PRIVATE_PAGE_TEXT/);
  assert.ok(output.some((line) => line.includes("Select distinct displayed control numbers")));
  assert.ok(output.some((line) => line.includes("Choose a displayed control number")));
  assert.equal(posts, 0);
  assert.equal(otherRequests, 0);

  const cancelled = await inspectApp(root, {
    baseURL, log: () => {}, ask: answers(["yes", "all", "1", "no"]),
  });
  assert.equal(cancelled.evidence.observations.length, 1);
  assert.equal(cancelled.evidence.observations[0].afterClick, undefined);
  assert.equal(posts, 0);
  assert.equal(otherRequests, 0);
});

test("inspection bounds the number of named controls and screens", async (t) => {
  const baseURL = await server(t, (_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<html><body>${Array.from({ length: 62 }, (_, i) => `<button>Button ${i}</button>`).join("")}</body></html>`);
  });
  const output = [];
  const inspected = await inspectApp(root, {
    baseURL, log: (line) => output.push(line), ask: answers(["yes", "all", ""]),
  });
  assert.equal(inspected.evidence.observations[0].controls.length, 60);
  assert.ok(output.some((line) => line.includes("2 omitted")));

  const empty = await server(t, (_request, response) => response.end("<html><body></body></html>"));
  const steps = ["yes"];
  for (let i = 0; i < 10; i++) steps.push("none", ...(i < 9 ? ["r"] : []));
  const screens = await inspectApp(root, { baseURL: empty, log: () => {}, ask: answers(steps) });
  assert.equal(screens.evidence.observations.length, 10);
});

test("real inspection evidence flows into a separately approved mocked generation request", async (t) => {
  const project = mkdtempSync(path.join(os.tmpdir(), "qa-inspect-generation-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(path.join(project, "qa-tests"));
  writeFileSync(path.join(project, "package.json"), '{"name":"example"}');
  const baseURL = await server(t, (_request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end(`<button onclick="document.getElementById('panel').hidden=false">Launch</button>
      <div id="panel" hidden><button>2</button><div role="status" aria-label="Result">0</div></div>`);
  });
  let requested = false;
  const log = [];
  const result = await generate(project, {
    key: "synthetic-key", inspect: true,
    inspectPage: (dir, options) => inspectApp(dir, { ...options, baseURL }),
    log: (line) => log.push(line),
    ask: answers(["synthetic.spec.mjs", "yes", "all", "1", "yes", "all", "", "Calculate two plus two", "The result is four", "", "yes", "no"]),
    request: async (_url, options) => {
      requested = true;
      const body = JSON.parse(options.body);
      const input = JSON.parse(body.input[1].content);
      assert.deepEqual(input.inspection.observations[1].afterClick, { role: "button", name: "Launch" });
      assert.ok(input.inspection.observations[1].controls.some((item) => item.name === "Result"));
      assert.doesNotMatch(options.body, /127\.0\.0\.1|synthetic-key/);
      assert.ok(log.some((line) => line.includes(body.input[1].content)));
      return Response.json({ status: "completed", output: [{ type: "message", content: [{
        type: "output_text", text: JSON.stringify({ status: "ready", questions: [], testCode: "export {};" }),
      }] }] });
    },
  });
  assert.equal(requested, true);
  assert.equal(result, false);
});
