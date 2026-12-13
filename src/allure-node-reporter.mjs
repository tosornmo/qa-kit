// Node test runner reporter that writes Allure result files, so node:test suites appear in
// the same Allure report as every other suite. QA_ALLURE_EPIC sets the epic label.
// Usage: node --test --test-reporter=@tosornmo/qa-kit/node-reporter --test-reporter-destination=stdout
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const RESULTS_DIR = process.env.ALLURE_RESULTS_DIR || "allure-results";

function writeResult(data, status) {
  const file = path.relative(process.cwd(), data.file || "unknown").replaceAll("\\", "/");
  const fullName = `${file}#${data.name}`;
  const duration = Math.round(data.details?.duration_ms ?? 0);
  const stop = Date.now();
  const error = data.details?.error;
  const cause = error?.cause ?? error;
  const result = {
    uuid: randomUUID(),
    historyId: createHash("sha256").update(fullName).digest("hex"),
    testCaseId: createHash("sha256").update(fullName).digest("hex"),
    name: data.name,
    fullName,
    status,
    stage: "finished",
    start: stop - duration,
    stop,
    statusDetails: error ? { message: String(cause?.message ?? cause), trace: cause?.stack ?? "" } : {},
    labels: [
      { name: "epic", value: process.env.QA_ALLURE_EPIC || "Unit tests" },
      { name: "feature", value: path.basename(file).replace(/\.test\.[cm]?[jt]s$/, "") },
      { name: "layer", value: "unit" },
      { name: "tag", value: "unit" },
      { name: "framework", value: "node:test" },
      { name: "language", value: "javascript" },
      { name: "parentSuite", value: path.dirname(file).split("/")[0] || "tests" },
      { name: "suite", value: path.basename(file) },
      { name: "package", value: file.replace(/\.[cm]?[jt]s$/, "").replaceAll("/", ".") },
    ],
    steps: [],
    attachments: [],
    parameters: [],
    links: [],
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(path.join(RESULTS_DIR, `${result.uuid}-result.json`), JSON.stringify(result));
}

export default async function* allureReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    if (event.data.details?.type === "suite") continue;
    if (event.data.skip || event.data.todo) writeResult(event.data, "skipped");
    else writeResult(event.data, event.type === "test:pass" ? "passed" : "failed");
  }
  yield "";
}
