import assert from "node:assert/strict";
import test from "node:test";
import { normalizeConfig } from "../src/config.mjs";
import { waitForSonar } from "../src/security-tools.mjs";

test("Sonar readiness waits through connection and startup states before scanning", async () => {
  const seen = [];
  const states = ["refused", "STARTING", "UP"];
  await waitForSonar("http://127.0.0.1:9001", {
    timeoutMs: 1000, intervalMs: 1,
    request: async (url) => {
      seen.push(url);
      const state = states.shift();
      if (state === "refused") throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
      return Response.json({ status: state });
    },
  });
  assert.equal(seen.length, 3);
  assert.ok(seen.every((url) => url === "http://127.0.0.1:9001/api/system/status"));
});

test("Sonar readiness reports failure and timeout rather than treating startup as success", async () => {
  await assert.rejects(waitForSonar("http://127.0.0.1:9001", {
    request: async () => new Response("", { status: 401 }),
  }), /HTTP 401/);
  await assert.rejects(waitForSonar("http://127.0.0.1:9001", {
    timeoutMs: 15, intervalMs: 1, request: async () => Response.json({ status: "STARTING" }),
  }), /not ready.*URL, port and Docker logs/);
  await assert.rejects(waitForSonar("http://user:password@127.0.0.1:9001", {}), /without credentials/);
});

test("QA_SONAR_PORT changes the default URL but not an explicit URL", () => {
  const previous = process.env.QA_SONAR_PORT;
  try {
    process.env.QA_SONAR_PORT = "9001";
    assert.equal(normalizeConfig({}, "/project").sonar.url, "http://127.0.0.1:9001");
    assert.equal(normalizeConfig({ sonar: { url: "http://127.0.0.1:9999" } }, "/project").sonar.url, "http://127.0.0.1:9999");
    process.env.QA_SONAR_PORT = "not-a-port";
    assert.throws(() => normalizeConfig({}, "/project"), /QA_SONAR_PORT/);
  } finally {
    if (previous === undefined) delete process.env.QA_SONAR_PORT;
    else process.env.QA_SONAR_PORT = previous;
  }
});
