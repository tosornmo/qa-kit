// Converts JUnit XML (Maven Surefire, Gradle, pytest, Jest, ...) and .NET TRX files into Allure results so any
// test framework that writes those formats joins the shared report without a language-specific Allure adapter.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expandFiles } from "./config.mjs";

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const decode = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (match, entity) => {
  if (entity[0] === "#") return String.fromCodePoint(entity[1].toLowerCase() === "x" ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1)));
  return ENTITIES[entity] ?? match;
});

/** Minimal XML parser for test reports: elements, attributes, text and CDATA. Namespaces prefixes are dropped. */
export function parseXml(source) {
  const root = { name: "#document", attributes: {}, children: [], text: "" };
  const stack = [root];
  const token = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const match of source.matchAll(token)) {
    const [, cdata, close, open, attributeText, selfClosing, text] = match;
    const current = stack.at(-1);
    if (cdata !== undefined) current.text += cdata;
    else if (text !== undefined) current.text += decode(text);
    else if (close) {
      if (stack.length > 1) stack.pop();
    } else if (open) {
      const attributes = {};
      for (const [, key, double, single] of attributeText.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        attributes[key.replace(/^.*:/, "")] = decode(double ?? single);
      }
      const element = { name: open.replace(/^.*:/, ""), attributes, children: [], text: "" };
      current.children.push(element);
      if (!selfClosing) stack.push(element);
    }
  }
  return root;
}

const descendants = (node, name) => node.children.flatMap((child) => [...(child.name === name ? [child] : []), ...descendants(child, name)]);
const child = (node, name) => node?.children.find((item) => item.name === name);
const seconds = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 1000) : 0);
const stableId = (value) => createHash("sha256").update(value).digest("hex").slice(0, 32);

/** JUnit XML: <testsuite(s)> with <testcase> containing optional <failure>, <error> or <skipped>. */
export function junitCases(xml) {
  return descendants(parseXml(xml), "testcase").map((testcase) => {
    const { name = "unnamed", classname = "", time } = testcase.attributes;
    const failure = child(testcase, "failure");
    const error = child(testcase, "error");
    const skipped = child(testcase, "skipped");
    const problem = failure ?? error;
    return {
      name, className: classname, durationMs: seconds(time),
      status: failure ? "failed" : error ? "broken" : skipped ? "skipped" : "passed",
      message: problem?.attributes.message ?? skipped?.attributes.message,
      trace: problem?.text.trim() || undefined,
      output: [child(testcase, "system-out")?.text, child(testcase, "system-err")?.text].filter(Boolean).join("\n").trim() || undefined,
    };
  });
}

const TRX_STATUS = { Passed: "passed", Failed: "failed", NotExecuted: "skipped", Inconclusive: "skipped", Timeout: "broken", Aborted: "broken", Error: "broken" };

/** Visual Studio TRX (dotnet test --logger trx): <UnitTestResult> joined to <UnitTest> for the class name. */
export function trxCases(xml) {
  const document = parseXml(xml);
  const classes = new Map(descendants(document, "UnitTest").map((unit) => [unit.attributes.id, child(unit, "TestMethod")?.attributes.className ?? ""]));
  return descendants(document, "UnitTestResult").map((result) => {
    const { testName = "unnamed", testId, outcome, duration = "", startTime } = result.attributes;
    const [hours = 0, minutes = 0, secs = 0] = duration.split(":").map(Number);
    const output = child(result, "Output");
    const errorInfo = child(output, "ErrorInfo");
    return {
      name: testName, className: classes.get(testId) ?? "",
      durationMs: Math.round(((hours * 60 + minutes) * 60 + secs) * 1000),
      start: startTime ? Date.parse(startTime) : undefined,
      status: TRX_STATUS[outcome] ?? "broken",
      message: child(errorInfo, "Message")?.text.trim() || undefined,
      trace: child(errorInfo, "StackTrace")?.text.trim() || undefined,
      output: child(output, "StdOut")?.text.trim() || undefined,
    };
  });
}

export function allureResult(testCase, { epic, framework, language, fallbackStart }) {
  const fullName = testCase.className ? `${testCase.className}.${testCase.name}` : testCase.name;
  const start = testCase.start ?? fallbackStart;
  const suite = testCase.className.split(".").at(-1) || epic;
  return {
    uuid: randomUUID(), historyId: stableId(`${epic}:${fullName}`), testCaseId: stableId(fullName),
    name: testCase.name, fullName, status: testCase.status, stage: "finished", start, stop: start + testCase.durationMs,
    statusDetails: { message: testCase.message, trace: testCase.trace },
    labels: [
      { name: "epic", value: epic }, { name: "feature", value: suite }, { name: "suite", value: suite },
      { name: "package", value: testCase.className.split(".").slice(0, -1).join(".") || undefined },
      { name: "framework", value: framework }, { name: "language", value: language },
    ].filter((label) => label.value),
    steps: [], attachments: [], parameters: [],
    ...(testCase.output ? { description: `\`\`\`\n${testCase.output.slice(0, 20_000)}\n\`\`\`` } : {}),
  };
}

/**
 * Imports report files matching `patterns` (relative to root) that were written at or after `since`, so stale
 * reports from earlier builds are ignored. Returns the number of imported test cases.
 */
export function importReports({ root, patterns, format, since = 0, resultsDir, epic, language }) {
  const parse = format === "trx" ? trxCases : junitCases;
  mkdirSync(resultsDir, { recursive: true });
  let imported = 0;
  for (const file of expandFiles(root, patterns).map((item) => path.resolve(root, item))) {
    const modified = statSync(file).mtimeMs;
    if (modified < since) continue;
    for (const testCase of parse(readFileSync(file, "utf8"))) {
      const result = allureResult(testCase, { epic, framework: format, language, fallbackStart: Math.round(modified) });
      writeFileSync(path.join(resultsDir, `${result.uuid}-result.json`), JSON.stringify(result));
      imported++;
    }
  }
  return imported;
}
