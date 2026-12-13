import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { verifyProxiedRequests, waitForPassiveScan, zapApi } from "../src/zap-scan.mjs";

const responseHeader = "HTTP/1.1 200 OK\r\n";
const login = {
  requestHeader: "POST http://host.docker.internal:5191/api/auth/login HTTP/1.1\r\n",
  responseHeader,
};
const summary = {
  requestHeader: "GET http://host.docker.internal:5191/api/tasks/summary?team_id=1 HTTP/1.1\r\nAuthorization: Bearer demo\r\n",
  responseHeader,
};

test("addresses the ZAP API using its recognized host and API key", async (t) => {
  const server = http.createServer((request, response) => {
    assert.equal(request.headers.host, "zap");
    assert.equal(request.headers["x-zap-api-key"], "test-key");
    response.writeHead(200, { "content-type": "application/json" }).end('{"version":"test"}');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const request = zapApi("test-key", `http://127.0.0.1:${server.address().port}`);
  assert.deepEqual(await (await request("/JSON/core/view/version/")).json(), { version: "test" });
});

test("requires ZAP to observe every configured request, including authenticated ones", () => {
  const target = "http://host.docker.internal:5191";
  const required = [{ method: "post", path: "/api/auth/login" }, { method: "GET", path: "/api/tasks/summary", bearer: true }];
  assert.doesNotThrow(() => verifyProxiedRequests([login, summary], target, required));
  assert.throws(() => verifyProxiedRequests([login, { ...summary, responseHeader: "HTTP/1.1 401 Unauthorized\r\n" }], target, required), /GET \/api\/tasks\/summary \(authenticated\)/);
  assert.throws(() => verifyProxiedRequests([login, { ...summary, requestHeader: summary.requestHeader.replace("Authorization:", "Other:") }], target, required), /GET \/api\/tasks\/summary \(authenticated\)/);
  assert.throws(() => verifyProxiedRequests([summary], target, required), /POST \/api\/auth\/login;/);
  assert.throws(() => verifyProxiedRequests([login, summary], "http://host.docker.internal:5999", required), /did not observe/);
  assert.doesNotThrow(() => verifyProxiedRequests([], target, []));
});

test("waits for the passive queue and rejects invalid or stuck queues", async () => {
  const sizes = ["2", "1", "0"];
  await waitForPassiveScan(async () => sizes.shift(), { interval: 1 });
  assert.deepEqual(sizes, []);
  await assert.rejects(waitForPassiveScan(async () => "not a number"), /invalid passive scan queue/);
  await assert.rejects(waitForPassiveScan(async () => "1", { timeout: 1, interval: 1 }), /did not finish/);
});

test("security tools start Docker and taskkill from fixed locations instead of PATH", async () => {
  const { dockerExecutable, windowsSystemExecutable } = await import("../src/security-tools.mjs");
  const exists = (file) => file === "/opt/homebrew/bin/docker";
  assert.equal(dockerExecutable({ platform: "darwin", env: {}, exists }), "/opt/homebrew/bin/docker");
  assert.equal(dockerExecutable({ platform: "linux", env: {}, exists: () => false }), "/usr/bin/docker");
  assert.equal(dockerExecutable({ platform: "win32", env: { ProgramFiles: "D:\\Apps" }, exists: () => true }),
    "D:\\Apps\\Docker\\Docker\\resources\\bin\\docker.exe");
  assert.equal(dockerExecutable({ platform: "darwin", env: { QA_DOCKER: "/opt/colima/bin/docker" }, exists }), "/opt/colima/bin/docker");
  assert.equal(windowsSystemExecutable("taskkill", {}), "C:\\Windows\\System32\\taskkill.exe");
});
