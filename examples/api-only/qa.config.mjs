import { defineConfig } from "@tosornmo/qa-kit";

export default defineConfig({
  name: "API-only example",
  suites: [{ name: "API contract tests", type: "playwright", epic: "API" }],
  sonar: false,
});
