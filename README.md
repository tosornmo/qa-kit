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
npx qa init          # interactive setup in a terminal
```

Node.js 22+ is required. Docker is only needed for `qa sonar` and `qa zap`.

### Guided setup

Run `npx qa init` from the project root (or pass `--root <dir>`). The wizard lists possible test files, source
directories and project manifests, then asks which runners you actually use and where their tests or configuration
are. Discovery is a starting point, not proof that a test exists or works. Select Node only for tests using the
built-in `node:test` runner; use a command suite for Jest, Vitest or another runner. Playwright still needs its own
configuration, including the `allure-playwright` reporter; pytest needs `pytest` and `allure-pytest` in the
configured environment. Maven and Gradle run from the project root. Other coverage, services and advanced features
can be added to the generated config later.

The wizard previews the configuration before writing it. It also offers to create `qa-test-plan.prompt.md`: review
the file (including its file paths and script names), then give it to your AI assistant with access to the project.
It asks the assistant to inspect the code and existing tests, propose evidence-based gaps, and request approval
before writing tests. No project code is sent to an AI service by qa-kit, and the suggestions are not a guarantee
of complete coverage.

Existing configuration is protected. In a terminal, `qa init --guided` explicitly requires the wizard; `qa init
--yes` uses the original automatic scaffold, as does `qa init` without a terminal. The automatic scaffold guesses
defaults that may need editing. `--force` permits overwriting `qa.config.mjs`, `sonar-project.properties`, and the
optional prompt; review existing files first. The wizard also adds missing package scripts and `.gitignore` entries.
When an existing configuration is `qa.config.js`, it must be handled manually.

## CLI

| Command | Purpose |
|---|---|
| `qa init [--guided \| --yes] [--force]` | Guided setup in a terminal, or automatic scaffold with `--yes` (never overwrites without `--force`). |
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
| `suites` | `[]` | `{ name, type, epic?, files?, args?, env?, command?, project?, reports?, format? }`. See [Suite types](#suite-types). |
| `services` | `{}` | Dashboard processes: `{ [kebab-name]: { label?, command, args?, env?, url? } }`. `url` is polled for readiness. |
| `build` | none | `{ command, args? }` run by the dashboard's rebuild action. |
| `python.venv` | `.venv` | Virtualenv used for pytest/coverage (`QA_PYTHON` overrides the interpreter). |
| `allure` | `allure-results`, `allure-report` | Result and report directories. |
| `coverage.node` | none | `{ files, include?, exclude? }`. |
| `coverage.python` | none | `{ rcfile?, args? }`. |
| `coverage.e2e` | none | `{ sourceRoot, include?, args? }` – specs must import `test` from `@tosornmo/qa-kit/playwright`. |
| `coverage.dotnet` | none | `{ project?, args? }` – `dotnet test --collect "XPlat Code Coverage"` (coverlet), copied to `coverage/dotnet/`. |
| `coverage.commands` | `[]` | `[{ name, command, args?, env?, reports: [globs] }]` – any tool that writes LCOV/Cobertura/JaCoCo (e.g. `mvn verify`). |
| `sonar` | `{ url: "http://127.0.0.1:9000", projectKey: <slug> }` | Also `network`, `stateDir`, `projectName`, `properties` (extra `-D` scanner settings). `false` disables. |
| `zap` | none | `{ playwrightConfig, port: 8098, targetPort: 5191, requiredRequests: [{ method, path, bearer? }], cleanup? }`. |
| `performance` | none | `{ journey, servers, apiPort: 8102, webPort: 5192, cleanup? }`. |
| `control` | port 5400 | `{ port, title, links: [{ label, url }] }`. |
| `stateDir` | `.qa-kit` | Locks and dashboard state. |

### Suite types

| Type | Runs | Results |
|---|---|---|
| `node` | `node --test <files>` | Allure node reporter |
| `pytest` | `pytest` in `python.venv` | `allure-pytest` |
| `playwright` | `playwright test` | `allure-playwright` |
| `dotnet` | `dotnet test [project] --logger trx` (`QA_DOTNET` overrides the SDK path) | TRX imported to Allure |
| `maven` | `./mvnw` or `mvn -B test` | Surefire JUnit XML imported |
| `gradle` | `./gradlew` or `gradle test` | JUnit XML imported |
| `command` | `command` + `args` | Optional `reports` globs + `format: "junit" \| "trx"` |

Only reports written during the current run are imported, and a suite with `reports` fails if none were produced. Imported
results are labelled with `framework` and `language` so mixed-stack projects stay readable in one Allure report.

### Examples

[`examples/`](./examples) contains small, runnable projects proving the kit on other stacks; `npm run verify:examples` packs the kit,
installs it into a copy of each and checks test counts and coverage.

| Example | Stack | Notes |
|---|---|---|
| `express-api` | Express 5, node:test, Playwright API tests | Node coverage, Sonar |
| `api-only` | Any HTTP API (`API_BASE_URL`) | Playwright `request` only – no browser is launched |
| `dotnet-xunit` | .NET 9, xUnit | TRX import + coverlet. The Docker Sonar scanner cannot analyse C#; use `dotnet-sonarscanner` for .NET Sonar |
| `java-maven` | Java 17, JUnit 5, Maven | Surefire import + JaCoCo via `coverage.commands`, `sonar.properties` for binaries |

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

The exported `test` collects browser coverage for tests using `page` when `QA_E2E_COVERAGE=1` (set by `qa coverage`).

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
npm test                 # framework tests
npm run pack:check       # verify published contents
npm run verify:examples  # needs .NET 9 SDK, Java 17 and Maven on PATH
```

## Releasing

Releases follow semver and are driven by [Changesets](https://github.com/changesets/changesets):

1. Each PR that changes behaviour runs `npx changeset` and commits the generated file.
2. On `main`, the **Release** workflow opens/updates a "Version packages" PR (bumps `package.json`, writes `CHANGELOG.md`).
3. Merging that PR publishes `@tosornmo/qa-kit` to GitHub Packages with the workflow's `GITHUB_TOKEN`.

CI (`.github/workflows/ci.yml`) runs the framework tests on Linux, macOS and Windows with Node 22 and 24, plus the example
projects. Dependabot keeps the kit, actions and example stacks current.
