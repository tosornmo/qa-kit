import { createRequire } from "node:module";
import { defineConfig } from "@playwright/test";

const baseURL = process.env.QA_BASE_URL;
if (!baseURL) throw new Error("Set QA_BASE_URL to the running test application (for example http://127.0.0.1:3000).");
const target = new URL(baseURL);
if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
  throw new Error("QA_BASE_URL must be an HTTP(S) origin without credentials, path, query or fragment.");
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) && process.env.QA_ALLOW_REMOTE !== "1") {
  throw new Error("Remote test targets require explicit authorization and QA_ALLOW_REMOTE=1.");
}
const require = createRequire(import.meta.resolve("@tosornmo/qa-kit/package.json"));

export default defineConfig({
  testDir: "./qa-tests",
  reporter: [["list"], [require.resolve("allure-playwright"), { resultsDir: process.env.ALLURE_RESULTS_DIR ?? "allure-results" }]],
  use: { baseURL: target.origin },
});
