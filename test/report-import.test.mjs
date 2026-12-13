import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeConfig } from "../src/config.mjs";
import { relativeCobertura } from "../src/coverage.mjs";
import { importReports, junitCases, trxCases } from "../src/report-import.mjs";
import { suiteCommand } from "../src/test-runner.mjs";

const JUNIT = `<?xml version="1.0" encoding="UTF-8"?>
<testsuite name="com.shop.CartTest" tests="4">
  <!-- surefire comment -->
  <testcase name="addsItem" classname="com.shop.CartTest" time="0.012"/>
  <testcase name="rejects &lt;negative&gt; qty" classname="com.shop.CartTest" time="0.5">
    <failure message="expected: &lt;1&gt; but was: &lt;0&gt;" type="AssertionFailedError"><![CDATA[org.opentest4j.AssertionFailedError: expected <1>
	at com.shop.CartTest.rejects(CartTest.java:21)]]></failure>
    <system-out>cart=[]</system-out>
  </testcase>
  <testcase name="loadsPrices" classname="com.shop.CartTest"><error message="IOException">boom</error></testcase>
  <testcase name="later" classname="com.shop.CartTest"><skipped message="disabled"/></testcase>
</testsuite>`;

const TRX = `<?xml version="1.0" encoding="utf-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">
  <Results>
    <UnitTestResult testId="a" testName="Shop.Tests.CartTests.AddsItem" outcome="Passed" duration="00:00:00.0123000" startTime="2026-12-13T16:00:00.000+01:00"/>
    <UnitTestResult testId="b" testName="Shop.Tests.CartTests.Rejects(qty: -1)" outcome="Failed" duration="00:00:01.5000000">
      <Output><StdOut>log line</StdOut><ErrorInfo><Message>Assert.Equal() Failure: Values differ</Message><StackTrace>at CartTests.Rejects() in CartTests.cs:line 14</StackTrace></ErrorInfo></Output>
    </UnitTestResult>
    <UnitTestResult testId="c" testName="Shop.Tests.CartTests.Later" outcome="NotExecuted" duration="00:00:00"/>
  </Results>
  <TestDefinitions>
    <UnitTest id="a" name="AddsItem"><TestMethod className="Shop.Tests.CartTests" name="AddsItem"/></UnitTest>
    <UnitTest id="b" name="Rejects"><TestMethod className="Shop.Tests.CartTests" name="Rejects"/></UnitTest>
  </TestDefinitions>
</TestRun>`;

test("JUnit cases map failures, errors, skips, entities, CDATA traces and output", () => {
  const cases = junitCases(JUNIT);
  assert.deepEqual(cases.map((item) => [item.name, item.status, item.durationMs]), [
    ["addsItem", "passed", 12], ["rejects <negative> qty", "failed", 500], ["loadsPrices", "broken", 0], ["later", "skipped", 0],
  ]);
  assert.equal(cases[1].message, "expected: <1> but was: <0>");
  assert.match(cases[1].trace, /CartTest\.java:21/);
  assert.equal(cases[1].output, "cart=[]");
  assert.equal(cases[3].message, "disabled");
});

test("TRX results use outcome, duration, class names from definitions and error details", () => {
  const cases = trxCases(TRX);
  assert.deepEqual(cases.map((item) => [item.status, item.durationMs, item.className]), [
    ["passed", 12, "Shop.Tests.CartTests"], ["failed", 1500, "Shop.Tests.CartTests"], ["skipped", 0, ""],
  ]);
  assert.equal(cases[0].start, Date.parse("2026-12-13T15:00:00Z"));
  assert.equal(cases[1].message, "Assert.Equal() Failure: Values differ");
  assert.match(cases[1].trace, /line 14/);
  assert.equal(cases[1].output, "log line");
});

test("imports only reports written by this run and labels them for the suite's epic", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const reports = path.join(root, "target", "surefire-reports");
  mkdirSync(reports, { recursive: true });
  writeFileSync(path.join(reports, "TEST-fresh.xml"), JUNIT);
  writeFileSync(path.join(reports, "TEST-stale.xml"), JUNIT);
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(path.join(reports, "TEST-stale.xml"), old, old);
  const resultsDir = path.join(root, "allure-results");
  const count = importReports({ root, patterns: ["**/target/surefire-reports/TEST-*.xml"], format: "junit", since: Date.now() - 60_000, resultsDir, epic: "Java", language: "java" });
  assert.equal(count, 4);
  const results = readdirSync(resultsDir).map((file) => JSON.parse(readFileSync(path.join(resultsDir, file), "utf8")));
  const failed = results.find((result) => result.status === "failed");
  assert.equal(failed.fullName, "com.shop.CartTest.rejects <negative> qty");
  assert.deepEqual(Object.fromEntries(failed.labels.map((label) => [label.name, label.value])),
    { epic: "Java", feature: "CartTest", suite: "CartTest", package: "com.shop", framework: "junit", language: "java" });
  assert.equal(failed.stop - failed.start, 500);
});

test("Cobertura paths become repository-relative for coverage.py and coverlet styles", () => {
  const root = path.resolve("/work/shop");
  const pythonStyle = `<sources><source>${path.join(root, "src")}</source><source>/usr/lib/other</source></sources><class filename="a.py"/><class filename="b.py"/>`;
  assert.equal(relativeCobertura(pythonStyle, root),
    '<sources><source>.</source></sources><class filename="src/a.py"/><class filename="src/b.py"/>');
  const filename = path.join(root, "src", "Shop", "Cart.cs");
  for (const name of [path.relative(path.parse(root).root, filename), filename]) {
    const coverletStyle = `<sources><source>/</source></sources><class filename="${name}"/>`;
    assert.equal(relativeCobertura(coverletStyle, root), '<sources><source>.</source></sources><class filename="src/Shop/Cart.cs"/>');
  }
  const outside = '<sources><source>/elsewhere</source></sources><class filename="x.cs"/>';
  assert.equal(relativeCobertura(outside, root), outside);
});

test("language presets prefer project wrappers and declare which reports to import", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "qa-kit-presets-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(path.join(root, process.platform === "win32" ? "mvnw.cmd" : "mvnw"), "");
  const config = normalizeConfig({ name: "x", suites: [
    { name: "Java", type: "maven" }, { name: "Gradle", type: "gradle" },
    { name: ".NET tests", type: "dotnet", project: "tests/Shop.Tests" },
    { name: "Go", type: "command", command: "gotestsum", args: ["--junitfile", "go.xml"], reports: ["go.xml"] },
  ] }, root);
  const [maven, gradle, dotnet, go] = config.suites.map((suite) => suiteCommand(config, suite));
  assert.equal(maven.command, path.join(root, process.platform === "win32" ? "mvnw.cmd" : "mvnw"));
  assert.deepEqual(maven.args, ["-B", "test"]);
  assert.equal(gradle.command, "gradle");
  assert.equal(dotnet.args[1], "tests/Shop.Tests");
  assert.deepEqual(dotnet.reports, { patterns: [".qa-kit/reports/net-tests/*.trx"], format: "trx", language: "csharp" });
  assert.equal(dotnet.clean, path.join(root, ".qa-kit", "reports", "net-tests"));
  assert.deepEqual(go.reports, { patterns: ["go.xml"], format: "junit", language: undefined });
  assert.throws(() => normalizeConfig({ name: "x", suites: [{ name: "Bad", type: "command", command: "x", format: "xunit" }] }, root), /junit or trx/);
});
