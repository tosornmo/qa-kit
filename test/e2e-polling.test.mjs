import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { test } from "node:test";
import { waitForValue } from "../src/playwright/evidence.mjs";

test("waitForValue returns the first matching value after transient states", async () => {
  let attempts = 0;
  const result = await waitForValue(
    async () => ++attempts < 3 ? null : { count: 1 },
    (value) => isDeepStrictEqual(value, { count: 1 }),
    { timeout: 1_000, interval: 1 },
  );
  assert.deepEqual(result, { value: { count: 1 }, matched: true });
  assert.equal(attempts, 3);
});

test("waitForValue exposes the last mismatched value without coercion", async () => {
  const result = await waitForValue(
    async () => ({ count: "1" }),
    (value) => isDeepStrictEqual(value, { count: 1 }),
    { timeout: 10, interval: 1 },
  );
  assert.deepEqual(result, { value: { count: "1" }, matched: false });
});

test("waitForValue propagates read errors", async () => {
  await assert.rejects(
    waitForValue(async () => { throw new Error("read failed"); }, () => true),
    /read failed/,
  );
});
