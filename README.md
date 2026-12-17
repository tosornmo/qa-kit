# @tosornmo/qa-kit

Reusable quality framework extracted from Daymark: one config file and one `qa-kit` CLI give any project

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
npm exec -- qa-kit setup  # scaffold for a Node web app or API
```

Node.js 22+ is required. Docker is only needed for `qa-kit sonar` and `qa-kit zap`. `qa` remains an alias for
existing projects, but `qa-kit` avoids conflicts with unrelated tools named `qa`.

### Node-first setup scaffold

Run `npm exec -- qa-kit setup` in the owning project's root. It shows candidate source and test paths, asks for
confirmation, and creates a Playwright suite, starter API/UI smoke tests, SonarQube properties and
`qa-assistant.prompt.md`. It preserves existing configuration and fails rather than overwriting scaffold files.
`qa-kit setup --yes` is available for automation. Setup does **not** run tests or security scans, inspect source for
vulnerabilities, install browsers, or make OpenAI requests.

Start a test instance of the application, then set `QA_BASE_URL` to its HTTP(S) origin (for example
`http://127.0.0.1:3000`) and run `npm exec -- qa-kit test`. Install a Playwright browser separately if needed:
`npx playwright install chromium`. The scaffold checks that `/` responds successfully for both HTTP and browser
requests; change the paths and assertions to match the application. These smoke tests do not establish that
application behaviour or security is correct. Playwright runs specs in `qa-tests`, including any that already
exist there. The configured initial URL must be localhost unless
`QA_ALLOW_REMOTE=1` is set; only use an explicitly authorized test environment. This check is not a network
sandbox: redirects, page assets and application code can contact other hosts.

For source security analysis, review `sonar-project.properties`, run `npm exec -- qa-kit sonar start`, and then
`npm exec -- qa-kit sonar scan --no-coverage`. This uses the existing local SonarQube/Docker integration, requires
Docker, and may need network access to obtain images and scanner components. Review the findings and scanner
coverage; scanning is not a security guarantee. Existing Sonar properties are preserved and must be reviewed.
The existing ZAP integration is a separate, optional passive scan of Playwright traffic, not a source-code scan.

The assistant prompt is a reviewable starting point, not an enforcement mechanism. It asks for evidence, protection
of secrets and approval before changes or network access. Setup does not generate tests with AI. For applications
that use OpenAI, provide `OPENAI_API_KEY` through the application's runtime
secret manager or CI secret store; never commit it, put it in a browser, or paste it into a prompt. Application
code and its OpenAI integration still need to be implemented and tested with mocked responses.

### Suggesting tests

`npm exec -- qa-kit suggest` lists candidate source directories and test filenames locally, without executing the
project configuration, reading test contents, changing files or calling an AI service. Filenames alone cannot
establish test coverage. Add `--journey "A user completes a calculation"` to describe a behaviour to review.

For optional AI-generated **ideas**, supply `--openai --model <model> --journey "<description>"`. Provide
`OPENAI_API_KEY` through your runtime secret manager, or enter it at the first-use prompt described below.
An interactive confirmation shows the description
and planning instructions before sending the request. Do not include source code, credentials or sensitive data in
the description (command-line arguments can also appear in shell history and process lists). By default, OpenAI
receives the description, fixed instructions and schema, model name, and API key for authentication; discovered
paths and project files are not included unless selected using `--context` below. API charges and provider data
policies apply. The request uses `store: false`,
which is not a guarantee of zero retention. Results are unverified suggestions, not evidence of missing coverage;
no test code is generated or executed. A model that supports structured outputs is required.

For example, after configuring the key outside the command line:

```sh
npm exec -- qa-kit suggest --openai --model gpt-4o-mini --journey "A user completes a calculation"
```

Choose a supported model available to your OpenAI account.

For more project-specific ideas, add `--context` to select source, test or documentation files interactively:

```sh
npm exec -- qa-kit suggest --openai --model gpt-4o-mini --journey "A user completes a calculation" --context
```

Enter project-relative file paths one at a time, then press Enter. Up to five UTF-8 files are accepted (16,000
bytes each, 40,000 bytes total); paths containing symbolic links are rejected. Only the files explicitly chosen
are read and included, not the local inventory. Their full contents and paths appear in the request preview and
are sent to OpenAI only after you confirm. Never select secrets, personal data or anything you cannot share with
the provider; review the entire preview, including test fixtures. No automatic secret detection is provided.
Selected files are partial context and AI claims still require verification.

### Generating a Playwright test

After `qa-kit setup`, run:

```sh
npm exec -- qa-kit generate
```

If `OPENAI_API_KEY` is not set, qa-kit asks for the key without displaying it and saves it in
`.qa-kit/openai.key` for this project. The key is **plaintext**, not encrypted: project programs, scanners,
other processes with file access, and backups may read it. qa-kit adds a Git ignore rule if needed and checks
that the file is untracked and ignored in Git repositories; Git must be installed. Ignoring a file does not
prevent a forced commit. On Unix the file is created with mode `600`; Windows access depends on its filesystem
permissions. To avoid a local file, set `OPENAI_API_KEY` through a runtime secret manager instead. An environment
key takes precedence and is not saved. Delete `.qa-kit/openai.key` to remove or replace the saved key; the next
AI command prompts again. Rotating a compromised key must also be done with the provider.

In the interactive prompts, describe one journey, its expected result, and the relevant UI controls using their
visible accessible roles and names. Do not enter project code, credentials, personal data or URLs. The command
defaults to `gpt-4o-mini`; select another supported model with `--model`. It previews the descriptions and fixed
instructions before asking whether to send them to OpenAI. Application source and tests are not automatically
read or sent. Add `--context` to select and preview relevant files using the same limits and approval process
described above; their complete contents are then included in the request if you approve.
The API request includes your key for authentication, may incur charges and uses `store: false`, which is not a
guarantee of zero retention.

To inspect an already-running local app before generating, use:

```sh
QA_BASE_URL=http://127.0.0.1:5173 npm exec -- qa-kit generate --inspect
```

qa-kit asks before opening the app in a fresh headless Chromium browser, lists visible named accessibility controls,
and lets you select which names to include. It asks separately before each optional click; `r` rescans the current
screen. Clicked control names are also included in the eventual request preview. Review all names carefully:
they can contain personal or sensitive data. qa-kit does not intentionally collect input values, screenshots,
application source, test files, or the local origin for OpenAI. You must still provide the expected behaviour and
approve the exact request before it is sent. The inspection is limited to 60 named controls per screen and 10
screens; unnamed or inaccessible controls are not discovered. Duplicate names cannot be clicked.

Opening a page runs the application's code, and clicking can change application state. Inspection requires a local
HTTP(S) origin and allows only same-origin GET/HEAD requests; other requests, WebSockets and service workers are
blocked, so some applications may not work correctly. This is not a network sandbox. It requires the project's
`@playwright/test` package and its Chromium browser; it does not use or execute the project's Playwright config.

The generated JavaScript is untrusted. qa-kit shows it and checks syntax without executing it, then asks separately
before saving a new `qa-tests/*.spec.mjs` file and before running that test. Existing files are never overwritten.
Syntax checks do **not** prove safety or correctness: inspect every line and the Playwright configuration before
running. Execution is not sandboxed and may access files **including the saved key**, networks or change the app; the initial target must be
a local HTTP(S) origin. The optional run uses a restricted environment without the OpenAI key, runs only the
selected test, and removes its temporary output instead of replacing existing reports. Set `QA_BASE_URL` or enter
the local app origin when prompted. If required information is missing, the model can request clarification
instead of producing a test.

The first scaffold targets Node projects. A later iteration should support stack-agnostic projects using an
explicit application URL or start command, without assuming Node is the application's runtime.

### Guided setup

For the existing multi-runner setup, run `npm exec -- qa-kit init` from the project root (or pass `--root <dir>`). The wizard lists possible test files, source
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

Existing configuration is protected. In a terminal, `qa-kit init --guided` explicitly requires the wizard; `qa-kit init
--yes` uses the original automatic scaffold, as does `qa-kit init` without a terminal. The automatic scaffold guesses
defaults that may need editing. `--force` permits overwriting `qa.config.mjs`, `sonar-project.properties`, and the
optional prompt; review existing files first. The wizard also adds missing package scripts and `.gitignore` entries.
When an existing configuration is `qa.config.js`, it must be handled manually.

## CLI

| Command | Purpose |
|---|---|
| `qa-kit setup [--yes]` | Scaffold Node project discovery, Playwright smoke tests and a local security-review prompt. |
| `qa-kit suggest [--journey <text>] [--openai --model <model> [--context]]` | Local test inventory; optionally request AI ideas with reviewed descriptions and selected files. |
| `qa-kit generate [--inspect] [--context] [--model <model>]` | Optionally inspect a local app or select files and interactively propose a test; separately approve opening, clicking, sending, saving and running. |
| `qa-kit init [--guided \| --yes] [--force]` | Guided setup in a terminal, or automatic scaffold with `--yes` (never overwrites without `--force`). |
| `qa-kit test [--suite <name>] [-- <playwright args>]` | Run suites and generate `allure-report/`. |
| `qa-kit coverage [--unit-only]` | Write `coverage/lcov.info`, `coverage/python.xml` and E2E coverage. |
| `qa-kit sonar start \| stop \| scan [--no-coverage]` | Manage the shared SonarQube server and scan the project. |
| `qa-kit zap` | Passive ZAP scan of the configured Playwright traffic. |
| `qa-kit perf [profile] [repeats]` | Performance journey (`PERFORMANCE_PROFILE` / `PERFORMANCE_REPEATS` also work). |
| `qa-kit report [--open]` | Regenerate the Allure report. |
| `qa-kit control` | Start the dashboard (default port 5400, `QA_CONTROL_PORT`). |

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

`qa-kit sonar start` runs one shared server (`docker/compose.sonar.yml`, compose project `qa-kit-sonar`) and waits
until it is ready. The default port is 9000; set `QA_SONAR_PORT` consistently for start and scan to use another
port. Scans also wait for readiness and report the URL when the server does not become available.

The managed server's credentials are stored in `~/.qa-kit/sonar` (`QA_HOME`) and never printed. When no
`SONAR_TOKEN` is supplied, qa-kit creates and revokes a temporary token if it can access the managed administrator.
To use an existing server, set `sonar.url` and the Docker `sonar.network` in `qa.config.mjs`, then supply a
`SONAR_TOKEN` for that server through a runtime secret manager. The scanner expects that network to expose the
server under the `sonarqube` hostname. Create the project and a suitable analysis token in SonarQube if needed.
Never put the token in configuration files, command-line arguments or shell history. Do not run `sonar start` to
connect to an existing server: that command starts qa-kit's separate managed server.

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
