import { test as base } from "@playwright/test";
import { loadConfig } from "../config.mjs";
import { e2eCoverageEnabled, e2eCoverageReport } from "../e2e-coverage.mjs";

export { recordTransition, waitForValue, valueTypes, highlight, attachScreenshot, isoDate } from "./evidence.mjs";
export { e2eCoverageEnabled } from "../e2e-coverage.mjs";
export { pythonExecutable } from "../python.mjs";

let config;

// Drop-in replacement for @playwright/test's `test` that records browser JavaScript coverage when
// `qa coverage` runs the suite. Without that it adds nothing to a normal E2E run.
export const test = base.extend({
  browserCoverage: [async ({ page, browserName }, use) => {
    if (!e2eCoverageEnabled() || browserName !== "chromium") {
      await use();
      return;
    }
    config ??= await loadConfig(process.env.QA_PROJECT_ROOT || process.cwd());
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await use();
    await e2eCoverageReport(config).add(await page.coverage.stopJSCoverage());
  }, { auto: true }],
});

export { expect } from "@playwright/test";
