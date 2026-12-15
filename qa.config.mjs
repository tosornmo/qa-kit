export default {
  "name": "@tosornmo/qa-kit",
  "suites": [
    {
      "name": "Playwright validation",
      "type": "playwright",
      "args": [
        "--config",
        "qa.playwright.config.mjs"
      ]
    }
  ]
};
