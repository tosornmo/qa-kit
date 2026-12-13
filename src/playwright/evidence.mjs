import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { expect, test } from "@playwright/test";

export function isoDate(daysFromToday) {
  const date = new Date();
  date.setDate(date.getDate() + daysFromToday);
  return date.toISOString().slice(0, 10);
}

/** Attaches a viewport screenshot to the current test (and therefore to Allure). */
export async function attachScreenshot(page, name) {
  await test.info().attach(name, { body: await page.screenshot({ fullPage: false }), contentType: "image/png" });
}

/**
 * Outlines the given locators, screenshots `area` (a page or locator) as a test attachment and restores
 * the original inline styles even when the screenshot fails.
 */
export async function highlight(name, area, locators, { color = "#ff1744", width = 3 } = {}) {
  for (const locator of locators) {
    await locator.evaluate((element, style) => {
      element.setAttribute("data-qa-original-style", element.getAttribute("style") || "");
      element.style.outline = `${style.width}px solid ${style.color}`;
      element.style.outlineOffset = `-${style.width}px`;
    }, { color, width });
  }
  try {
    await test.info().attach(name, { body: await area.screenshot(), contentType: "image/png" });
  } finally {
    for (const locator of locators) {
      await locator.evaluate((element) => {
        element.setAttribute("style", element.getAttribute("data-qa-original-style"));
        element.removeAttribute("data-qa-original-style");
      });
    }
  }
}

// Intermediate expect.poll assertions are reported as failed steps by Allure, so poll without asserting.
export async function waitForValue(read, matches, { timeout = 10_000, interval = 100 } = {}) {
  const deadline = performance.now() + timeout;
  let value;
  do {
    value = await read();
    if (matches(value)) return { value, matched: true };
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await delay(Math.min(interval, remaining));
  } while (true);
  return { value, matched: false };
}

export function valueTypes(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return value.map(valueTypes);
  if (typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, valueTypes(item)]));
  return typeof value;
}

/**
 * Records a typed before/action/after transition as a JSON attachment. `before` may be omitted to measure a
 * baseline; `after` may be a function of the measured baseline. Comparisons are strict (no type coercion).
 */
export async function recordTransition(name, { read, action, before: expectedBefore, after: expectedAfter }) {
  const record = {
    before: {
      expected: expectedBefore === undefined ? "measured baseline" : expectedBefore,
      expectedType: expectedBefore === undefined ? "not specified" : valueTypes(expectedBefore),
      actual: null, actualType: "not read", result: "NOT RUN",
    },
    action: "NOT RUN",
    after: { expected: null, expectedType: "not specified", actual: null, actualType: "not read", result: "NOT RUN" },
  };
  try {
    record.before.result = "FAIL";
    if (expectedBefore === undefined) {
      record.before.actual = await read();
      record.before.actualType = valueTypes(record.before.actual);
      expect(record.before.actual, `${name}: measured baseline must be defined`).not.toBeUndefined();
    } else {
      const observed = await waitForValue(read, (value) => isDeepStrictEqual(value, expectedBefore));
      record.before.actual = observed.value;
      record.before.actualType = valueTypes(observed.value);
      expect(record.before.actual, `${name}: before state`).toStrictEqual(expectedBefore);
    }
    record.before.result = expectedBefore === undefined ? "BASELINE" : "PASS";
    record.after.expected = typeof expectedAfter === "function" ? expectedAfter(record.before.actual) : expectedAfter;
    record.after.expectedType = valueTypes(record.after.expected);
    record.action = "FAIL";
    await action();
    record.action = "PASS";
    record.after.result = "FAIL";
    const observed = await waitForValue(read, (value) => isDeepStrictEqual(value, record.after.expected));
    record.after.actual = observed.value;
    record.after.actualType = valueTypes(observed.value);
    expect(record.after.actual, `${name}: after state`).toStrictEqual(record.after.expected);
    record.after.result = "PASS";
  } finally {
    const body = JSON.stringify(record, (_, value) => value === undefined ? "[undefined]" : value, 2);
    console.log(`[${name}] ${body}`);
    await test.info().attach(`${name} - before and after`, { body, contentType: "application/json" });
  }
}
