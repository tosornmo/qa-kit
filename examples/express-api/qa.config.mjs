import { defineConfig } from "@tosornmo/qa-kit";

export default defineConfig({
  name: "Express API example",
  suites: [
    { name: "Unit tests", type: "node", files: ["test/*.test.mjs"] },
    { name: "API tests", type: "playwright", epic: "API" },
  ],
  services: {
    api: { label: "API", command: process.execPath, args: ["src/server.mjs"], url: "http://127.0.0.1:3000/health" },
  },
  coverage: { node: { files: ["test/*.test.mjs"], include: ["src/**"] } },
});
