import { defineConfig } from "@playwright/test";

// API-only: no browser is launched because the tests only use the `request` fixture.
const external = process.env.API_BASE_URL;
export default defineConfig({
  testDir: "./tests",
  testMatch: "*.spec.mjs",
  reporter: [["list"], ["allure-playwright", { resultsDir: process.env.ALLURE_RESULTS_DIR ?? "allure-results" }]],
  use: { baseURL: external ?? "http://127.0.0.1:3200" },
  webServer: external ? undefined : { command: "node stub/server.mjs", url: "http://127.0.0.1:3200/health", reuseExistingServer: false },
});
