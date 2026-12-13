import assert from "node:assert/strict";
import { test } from "node:test";
import { distribution, networkConditions, networkProfiles, performanceOptions, summarizePerformance } from "../src/performance-metrics.mjs";

test("performance options always include a baseline and reject unknown input", () => {
  assert.deepEqual(performanceOptions("slow", "3"), { profiles: ["baseline", "slow"], repeats: 3 });
  assert.throws(() => performanceOptions("arbitrary"), /Unknown performance profile/);
  for (const value of ["2", "21", "3.5", "abc"]) assert.throws(() => performanceOptions("all", value), /integer/);
  assert.equal(networkConditions(networkProfiles.constrained).downloadThroughput, 625000);
  assert.equal(networkConditions(networkProfiles.slow).uploadThroughput, 62500);
});

test("performance summaries compute median, nearest-rank p95 and baseline delta without coercion", () => {
  assert.deepEqual(distribution([4, 1, 3, 2]), { samples: 4, medianMs: 2.5, p95Ms: 4, minMs: 1, maxMs: 4 });
  const summaries = summarizePerformance([
    { profile: "baseline", state: "passed", metrics: { search: 100 } },
    { profile: "slow", state: "passed", metrics: { search: 300 } },
    { profile: "slow", state: "failed", metrics: { search: 1 } },
  ]);
  assert.equal(summaries[1].deltaMs, 200);
  assert.equal(summaries[1].samples, 1);
  assert.throws(() => distribution(["1"]), /finite/);
  assert.throws(() => distribution([NaN]), /finite/);
});
