# @tosornmo/qa-kit

Reusable quality framework extracted from Daymark: one config file and one `qa` CLI give any project

- **Test orchestration** – Node test runner, pytest, Playwright and arbitrary commands, merged into one Allure report.
- **Evidence helpers** – highlighted screenshots and type-strict before/after value checks for Playwright.
- **Coverage** – Node (`node --test --experimental-test-coverage`), Python (coverage.py) and browser E2E coverage (monocart), exported as LCOV/Cobertura for SonarQube.
- **SonarQube** – a shared local server in Docker and scans with short-lived, auto-revoked tokens.
- **OWASP ZAP** – passive scan of real Playwright traffic, verifying that required (authenticated) requests were observed.
- **Performance** – network-profiled browser journeys with Allure graphs and an HTML report.
- **Control panel** – a local dashboard to start services, run every suite and open the reports.

## Install

```sh
# .npmrc in the consuming project
@tosornmo:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}

npm install -D @tosornmo/qa-kit @playwright/test
npx qa init          # writes qa.config.mjs, sonar-project.properties, scripts and .gitignore entries
```

Node.js 22+ is required. Docker is only needed for `qa sonar` and `qa zap`.

## CLI

| Command | Purpose |
|---|---|
| `qa init [--force]` | Scaffold configuration (never overwrites without `--force`). |
| `qa test [--suite <name>] [-- <playwright args>]` | Run suites and generate `allure-report/`. |
| `qa coverage [--unit-only]` | Write `coverage/lcov.info`, `coverage/python.xml` and E2E coverage. |
| `qa sonar start \| stop \| scan [--no-coverage]` | Manage the shared SonarQube server and scan the project. |
| `qa zap` | Passive ZAP scan of the configured Playwright traffic. |
| `qa perf [profile] [repeats]` | Performance journey (`PERFORMANCE_PROFILE` / `PERFORMANCE_REPEATS` also work). |
| `qa report [--open]` | Regenerate the Allure report. |
| `qa control` | Start the dashboard (default port 5400, `QA_CONTROL_PORT`). |

All commands accept `--root <dir>`.

## Configuration

`qa.config.mjs` default-exports `defineConfig({...})`. Only `name` is commonly needed; it defaults to the folder name.

| Key | Default | Description |
|---|---|---|
| `suites` | `[]` | `{ name, type: "node" \| "pytest" \| "playwright" \| "command", epic?, files?, args?, env?, command? }`. `node` needs `files` globs; `command` needs `command`. |
| `services` | `{}` | Dashboard processes: `{ [kebab-name]: { label?, command, args?, env?, url? } }`. `url` is polled for readiness. |
| `build` | none | `{ command, args? }` run by the dashboard's rebuild action. |
| `python.venv` | `.venv` | Virtualenv used for pytest/coverage (`QA_PYTHON` overrides the interpreter). |
| `allure` | `allure-results`, `allure-report` | Result and report directories. |
| `coverage.node` | none | `{ files, include?, exclude? }`. |
| `coverage.python` | none | `{ rcfile?, args? }`. |
| `coverage.e2e` | none | `{ sourceRoot, include?, args? }` – specs must import `test` from `@tosornmo/qa-kit/playwright`. |
| `sonar` | `{ url: "http://127.0.0.1:9000", projectKey: <slug> }` | Also `network`, `stateDir`, `projectName`. `false` disables. |
| `zap` | none | `{ playwrightConfig, port: 8098, targetPort: 5191, requiredRequests: [{ method, path, bearer? }], cleanup? }`. |
| `performance` | none | `{ journey, servers, apiPort: 8102, webPort: 5192, cleanup? }`. |
| `control` | port 5400 | `{ port, title, links: [{ label, url }] }`. |
| `stateDir` | `.qa-kit` | Locks and dashboard state. |

### Playwright evidence

```js
import { test, expect, highlight, recordTransition } from "@tosornmo/qa-kit/playwright";

test("count updates", async ({ page }) => {
  const count = page.getByTestId("task-count");
  await recordTransition("Task count", {
    read: async () => Number(await count.textContent()),
    action: () => createTask(page),
    after: (before) => before + 1,          // strict comparison, polled until it matches
  });
  await highlight("Task count after create", page, [count]); // screenshot attachment with outlined elements
});
```

The exported `test` collects browser coverage automatically when `QA_E2E_COVERAGE=1` (set by `qa coverage`).

### ZAP

`qa zap` starts ZAP, then runs your `zap.playwrightConfig` with:
`QA_ZAP_RUN_ID`, `QA_ZAP_PROXY`, `QA_ZAP_TARGET`, `QA_ZAP_TARGET_PORT`. Route the browser through `QA_ZAP_PROXY` and start the app on `QA_ZAP_TARGET_PORT`.
The scan fails unless every `requiredRequests` entry succeeded through the proxy (`bearer: true` also requires an `Authorization: Bearer` header). `cleanup({ runId, root, tmpdir })` runs afterwards.

### Performance journeys

```js
// performance/journey.mjs
export async function run({ page, measure, check, loadedCount, waitForValue }) {
  await measure("openHome", () => page.goto("/"));
}
export async function cleanup(ctx) {}
export const trackRequest = (path) => path.startsWith("/api/");
```

`servers({ root, runId, apiPort, webPort, outDir, python })` returns steps `{ name?, command, args, env, ready? }`. Steps without `ready` must finish (builds); steps with a `ready` URL are servers kept alive for the run. Add `performanceCalibration()` from `@tosornmo/qa-kit/vite` to the preview server so network profiles can be calibrated.

### SonarQube

`qa sonar start` runs one shared server (`docker/compose.sonar.yml`, compose project `qa-kit-sonar`, port `QA_SONAR_PORT` or 9000). Credentials are generated and stored in `~/.qa-kit/sonar` (`QA_HOME`) and never printed. Every scan creates a temporary token, passes it to the scanner by environment variable name and revokes it afterwards.

## Programmatic API

`@tosornmo/qa-kit` exports `defineConfig`, `loadConfig`, `normalizeConfig`; `@tosornmo/qa-kit/api` exports `runTests`, `generateCoverage`, `sonarScan`, `zapScan`, `runPerformance`, `generateAllureReport` and `createControlPanel`.

## Development

```sh
npm test            # framework tests
npm run pack:check  # verify published contents
```

Releases follow semver; see [CHANGELOG.md](./CHANGELOG.md).
