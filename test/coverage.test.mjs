import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { relativeLcov } from "../src/coverage.mjs";
import { sourcePathMapper } from "../src/e2e-coverage.mjs";

test("LCOV source paths become repository-relative for the containerised Sonar scanner", () => {
  const root = path.resolve("/work/daymark");
  const lcov = [
    `SF:${path.join(root, "frontend", "src", "api.js")}`, "DA:1,1", "end_of_record",
    `SF:${path.resolve("/work/daymark-other/outside.js")}`, "end_of_record",
  ].join("\n");
  assert.equal(relativeLcov(lcov, root), [
    "SF:frontend/src/api.js", "DA:1,1", "end_of_record",
    `SF:${path.resolve("/work/daymark-other/outside.js")}`, "end_of_record",
  ].join("\n"));
});

test("E2E source paths map to project files and stay stable when MCR maps them twice", () => {
  const nested = sourcePathMapper("frontend");
  const served = nested("127.0.0.1-5190/src/App.jsx");
  assert.equal(served, "frontend/src/App.jsx");
  assert.equal(nested(served), served);
  assert.equal(nested("App.jsx", { distFile: "127.0.0.1-5190/src/App.jsx" }), "frontend/src/App.jsx");
  assert.equal(nested("components/Card.jsx", { distFile: served }), "frontend/src/components/Card.jsx");
  const flat = sourcePathMapper("");
  assert.equal(flat("localhost-5173/src/main.ts"), "src/main.ts");
  assert.equal(flat("main.ts", { distFile: "localhost-5173/src/main.ts" }), "src/main.ts");
});
