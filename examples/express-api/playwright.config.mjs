import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.spec.mjs",
  reporter: [["list"], ["allure-playwright", { resultsDir: process.env.ALLURE_RESULTS_DIR ?? "allure-results" }]],
  use: { baseURL: "http://127.0.0.1:3100" },
  webServer: { command: "node src/server.mjs", url: "http://127.0.0.1:3100/health", env: { PORT: "3100" }, reuseExistingServer: false },
});
