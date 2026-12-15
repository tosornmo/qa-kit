import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expandFiles, findConfig } from "./config.mjs";
import { detectStack, init } from "./init.mjs";

const TYPES = [
  ["node", "Node.js built-in test runner (not Jest or Vitest)"],
  ["playwright", "Playwright"],
  ["pytest", "pytest"],
  ["dotnet", ".NET"],
  ["maven", "Maven"],
  ["gradle", "Gradle"],
  ["command", "Other test command"],
];
const EXCLUDED = new Set(["node_modules", ".git", ".venv", "venv", "target", "build", "dist", "bin", "obj", "coverage", "allure-results", "allure-report", "test-results", "playwright-report", "security-results", "performance-results", ".qa-kit"]);

function find(root, patterns) {
  const exclude = (entry) => EXCLUDED.has(typeof entry === "string" ? path.basename(entry) : entry.name);
  return [...new Set(patterns.flatMap((pattern) => globSync(pattern, { cwd: root, exclude })))].sort();
}

export function discoverSetup(root) {
  const stack = detectStack(root);
  const pkgFile = path.join(root, "package.json");
  const pkg = existsSync(pkgFile) ? JSON.parse(readFileSync(pkgFile, "utf8")) : {};
  return {
    stack,
    scripts: pkg.scripts ?? {},
    tests: find(root, ["**/*.test.{js,mjs,cjs,ts,tsx,jsx}", "**/*.spec.{js,mjs,cjs,ts,tsx,jsx}", "**/test_*.py", "**/*_test.py", "**/*Tests.cs", "**/*Test.java"]),
    dotnet: find(root, ["*.sln", "*.slnx", "*.csproj", "**/*Tests.csproj", "**/*Test.csproj"]),
    playwright: find(root, ["playwright.config.{js,mjs,cjs,ts,mts,cts}", "qa.playwright.config.{js,mjs,cjs,ts,mts,cts}"]),
    sources: ["src", "app", "lib"].filter((dir) => existsSync(path.join(root, dir))),
    maven: existsSync(path.join(root, "pom.xml")),
    gradle: ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].some((file) => existsSync(path.join(root, file))),
  };
}

function list(log, label, values) {
  log(`${label}: ${values.length ? values.slice(0, 20).join(", ") : "none detected"}${values.length > 20 ? ` (and ${values.length - 20} more)` : ""}`);
}

function promptText(discovery, suites, sources) {
  return `# Test review and generation request

Review this project and help me improve its tests. Inspect the actual source and existing tests before proposing changes; do not assume a missing file means a missing scenario.

Starting points (project-relative, detected names are only hints):
- Source locations supplied during setup: ${JSON.stringify(sources)}
- Detected candidate test files: ${JSON.stringify(discovery.tests)}
- Configured suites: ${JSON.stringify(suites.map(({ name, type, files, project }) => ({ name, type, files, project })))}
- Existing package script names: ${JSON.stringify(Object.keys(discovery.scripts))}

Identify important behaviours, boundaries, failures, and integration paths not adequately covered by existing tests. Distinguish evidence from uncertainty, prioritize the gaps, and explain which files support each finding. Ask me about unclear product requirements instead of inventing expected behaviour.

Propose focused tests using this project's existing frameworks and conventions. Before creating or modifying files, show me the proposed tests and ask for approval. Avoid external services, credentials, or destructive operations unless explicitly approved. Run appropriate targeted tests after implementing approved changes and report the results. Coverage percentages and filenames alone do not prove a behaviour is tested.
`;
}

/** Asks for explicit suite selection; discovery is only a hint, never a claim about coverage. */
export async function guidedInit(root, { ask, log = console.log, force = false } = {}) {
  const existing = findConfig(root);
  if (existing && (!force || path.basename(existing) !== "qa.config.mjs")) {
    throw new Error(`Configuration already exists at ${existing}. Guided setup will not replace it; review it or use --force with qa.config.mjs.`);
  }
  const discovery = discoverSetup(root);
  const { stack } = discovery;
  log(`\nProject: ${root}\nDiscovery is advisory; files and scripts do not prove which tests or behaviours work.`);
  list(log, "Possible test files", discovery.tests);
  list(log, "Possible source directories", discovery.sources);
  list(log, "Playwright configs", discovery.playwright);
  list(log, ".NET projects/solutions", discovery.dotnet);
  list(log, "Package scripts", Object.keys(discovery.scripts));
  log(`Root manifests: ${[stack.python && "Python", discovery.maven && "Maven", discovery.gradle && "Gradle"].filter(Boolean).join(", ") || "none detected"}`);
  log("\nChoose only runners your project actually uses:");
  TYPES.forEach(([, label], index) => log(`  ${index + 1}. ${label}`));

  const question = async (label, fallback = "") => {
    const answer = (await ask(`${label}${fallback ? ` [${fallback}]` : ""}: `)).trim();
    return answer || fallback;
  };
  const yes = async (label) => {
    while (true) {
      const answer = (await question(`${label} [y/N]`)).toLowerCase();
      if (!answer || answer === "n" || answer === "no") return false;
      if (answer === "y" || answer === "yes") return true;
      log("Enter y or n.");
    }
  };

  let selected;
  while (true) {
    const value = await question("Runner numbers, comma-separated (leave empty for none)");
    const numbers = value ? value.split(",").map((item) => item.trim()) : [];
    if (numbers.every((number) => /^[1-7]$/.test(number)) && new Set(numbers).size === numbers.length) {
      selected = numbers.map((number) => TYPES[Number(number) - 1][0]);
      break;
    }
    log("Enter distinct runner numbers from 1 to 7, separated by commas.");
  }

  const suites = [];
  for (const type of selected) {
    if (type === "node") {
      let pattern;
      while (true) {
        pattern = await question("Node test file glob (node:test files only)", "**/*.test.{js,mjs,cjs}");
        const files = expandFiles(root, [pattern]);
        list(log, "Matching files", files);
        if (files.length && await yes("Use these files for node:test?")) break;
        log("Choose a matching glob. Only select files compatible with node:test.");
      }
      suites.push({ name: "Node tests", type, files: [pattern] });
    } else if (type === "playwright") {
      log("Playwright uses its own config for test directories, servers and reporters; configure allure-playwright there.");
      const selectedConfig = await question("Playwright config path (enter - for Playwright defaults)", discovery.playwright.length === 1 ? discovery.playwright[0] : "");
      const config = selectedConfig === "-" ? "" : selectedConfig;
      if (config && !existsSync(path.resolve(root, config))) throw new Error(`Playwright config not found: ${config}`);
      const target = await question("Playwright test file or directory (empty uses its config)");
      if (target && !existsSync(path.resolve(root, target))) throw new Error(`Playwright test path not found: ${target}`);
      suites.push({ name: "Playwright tests", type, ...((config || target) && { args: [...(config ? ["--config", config] : []), ...(target ? [target] : [])] }) });
    } else if (type === "pytest") {
      log("pytest and allure-pytest must be installed in .venv, or select an interpreter with QA_PYTHON.");
      const target = await question("pytest file or directory (empty uses pytest discovery)");
      if (target && !existsSync(path.resolve(root, target))) throw new Error(`pytest test path not found: ${target}`);
      suites.push({ name: "Python tests", type, ...(target && { args: [target] }) });
    } else if (type === "dotnet") {
      const project = await question(".NET solution or test project path", discovery.dotnet.length === 1 ? discovery.dotnet[0] : "");
      if (!project || !existsSync(path.resolve(root, project))) throw new Error(`Select an existing .NET solution or test project: ${project || "(empty)"}`);
      suites.push({ name: ".NET tests", type, project });
    } else if (type === "maven" || type === "gradle") {
      log(`${type} runs from the project root using its wrapper when available. Ensure its root build file and test report configuration are correct.`);
      suites.push({ name: type === "maven" ? "Maven tests" : "Gradle tests", type });
    } else {
      const executable = await question("Test executable (not a shell command line)");
      if (!executable) throw new Error("A test executable is required.");
      let args;
      try { args = JSON.parse(await question("Arguments as a JSON string array", "[]")); }
      catch (error) { throw new Error(`Invalid command arguments JSON: ${error.message}`); }
      if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) throw new Error("Command arguments must be a JSON array of strings.");
      const report = await question("JUnit or TRX report glob (empty if the command does not produce one)");
      let format;
      if (report) {
        while (true) {
          format = (await question("Report format: junit or trx", "junit")).toLowerCase();
          if (format === "junit" || format === "trx") break;
          log("Enter junit or trx.");
        }
      } else {
        log("Without a report, the command's results cannot be imported into Allure.");
      }
      suites.push({ name: "Custom tests", type, command: executable, args, ...(report && { reports: [report], format }) });
    }
  }

  const sourceInput = await question("Source directories to review, comma-separated (enter - for none)", discovery.sources.join(", "));
  const sources = sourceInput && sourceInput !== "-" ? sourceInput.split(",").map((item) => item.trim()).filter(Boolean) : [];
  const coverage = {};
  const nodeSuite = suites.find((suite) => suite.type === "node");
  if (nodeSuite && await yes("Configure Node coverage for the selected node:test files?")) {
    const include = await question("Node coverage source glob (empty includes all eligible files)");
    coverage.node = { files: nodeSuite.files, ...(include && { include: [include] }) };
  }
  const makePrompt = await yes("Create a reviewable AI test-gap prompt (no code is sent anywhere)?");
  const promptFile = path.join(root, "qa-test-plan.prompt.md");
  if (makePrompt && existsSync(promptFile) && !force) throw new Error("qa-test-plan.prompt.md already exists; preserve it or use --force.");
  const config = { name: stack.name, suites, ...(Object.keys(coverage).length && { coverage }) };
  log(`\nProposed qa.config.mjs:\nexport default ${JSON.stringify(config, null, 2)};`);
  log(`The initializer also adds missing package scripts and .gitignore entries and ${force ? "overwrites" : "writes if absent"} sonar-project.properties.`);
  if (force) log("--force also allows existing qa.config.mjs and the optional AI prompt to be overwritten.");
  if (!suites.length) log("No suites selected: qa-kit test will not run until you configure one.");
  if (!await yes("Write these files?")) {
    log("Setup cancelled; no files changed.");
    return false;
  }
  await init(root, {
    force, log, config: `export default ${JSON.stringify(config, null, 2)};\n`,
    next: "\nNext: review qa.config.mjs and run `npm exec -- qa-kit test`. Add services, coverage, Sonar, ZAP or performance when needed; see README.",
  });
  if (makePrompt) {
    writeFileSync(promptFile, promptText(discovery, suites, sources));
    log("create qa-test-plan.prompt.md (review it before sharing with your AI assistant)");
  }
  return true;
}
