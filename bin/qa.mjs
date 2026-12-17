#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadConfig, resolvePackageRoot } from "../src/config.mjs";

const HELP = `Usage: qa-kit <command> [options]

  setup [--yes]                  Scaffold Node security review and Playwright validation
  init [--guided|--yes] [--force] Set up this project (interactive on a terminal; --yes uses legacy defaults)
  suggest [--journey <text>]     Inventory test files and suggest areas to review
          [--openai --model <model> [--context]] Optionally ask OpenAI with selected context
  generate [--inspect] [--context] [--model <model>]  Interactively propose a Playwright test for review
  test [--suite <name>] [-- ...] Run configured suites and generate one Allure report
                                 (arguments after -- go to Playwright)
  coverage [--unit-only]         Produce LCOV / Cobertura coverage for SonarQube
  sonar start|stop|scan          Manage the shared local SonarQube and analyse this project
                                 (scan --no-coverage skips coverage generation)
  zap                            Passive OWASP ZAP scan through the configured Playwright journey
  perf [profile] [repeats]       Network-emulated performance journeys (all|baseline|constrained|slow, 3-20)
  report [--open]                Regenerate (or open) the Allure report
  control                        Start the local control dashboard

Options: --root <dir> (default: current directory), --help, --version`;

async function inTerminal(callback) {
  const { createInterface } = await import("node:readline/promises");
  const { Writable } = await import("node:stream");
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (muted) done();
      else process.stdout.write(chunk, encoding, done);
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const controller = new AbortController();
  rl.on("close", () => controller.abort());
  try {
    const ask = (message) => rl.question(message, { signal: controller.signal });
    const askSecret = async (message) => {
      process.stdout.write(message);
      muted = true;
      try { return await ask(""); }
      finally {
        muted = false;
        process.stdout.write("\n");
      }
    };
    return await callback(ask, askSecret);
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Operation interrupted.");
    throw error;
  } finally {
    rl.close();
  }
}

async function main(argv) {
  const separator = argv.indexOf("--");
  const passthrough = separator >= 0 ? argv.slice(separator + 1) : [];
  const args = separator >= 0 ? argv.slice(0, separator) : [...argv];
  const take = (flag) => {
    const index = args.indexOf(flag);
    if (index < 0) return undefined;
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    args.splice(index, 2);
    return value;
  };
  const flag = (name) => {
    const index = args.indexOf(name);
    if (index >= 0) args.splice(index, 1);
    return index >= 0;
  };
  if (flag("--version")) {
    console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
    return 0;
  }
  const root = path.resolve(take("--root") ?? process.cwd());
  const [command, ...rest] = args;
  if (!command || flag("--help") || command === "help") {
    console.log(HELP);
    return command ? 0 : 1;
  }
  if (command === "generate") {
    const model = take("--model") ?? "gpt-4o-mini";
    const inspect = flag("--inspect");
    const context = flag("--context");
    if (args.length > 1 || passthrough.length) throw new Error(`Unknown generate option: ${args[1] ?? "--"}`);
    if (!(process.stdin.isTTY && process.stdout.isTTY)) throw new Error("generate requires an interactive terminal for review and approval.");
    const { generate } = await import("../src/generate.mjs");
    const { projectOpenAIKey } = await import("../src/openai-credentials.mjs");
    await inTerminal(async (ask, askSecret) => {
      const key = await projectOpenAIKey(root, { envKey: process.env.OPENAI_API_KEY, askSecret });
      await generate(root, { model, key, ask, inspect, context });
    });
    return 0;
  }
  if (command === "suggest") {
    const journey = take("--journey");
    const model = take("--model");
    const openai = flag("--openai");
    const context = flag("--context");
    if (args.length > 1 || passthrough.length) throw new Error(`Unknown suggest option: ${args[1] ?? "--"}`);
    if (model && !openai) throw new Error("--model requires --openai.");
    if (context && !openai) throw new Error("--context requires --openai.");
    if (openai && !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error("--openai requires an interactive terminal to review and confirm the request.");
    const { suggest } = await import("../src/suggest.mjs");
    if (!openai) await suggest(root, { journey });
    else {
      const { projectOpenAIKey } = await import("../src/openai-credentials.mjs");
      await inTerminal((ask, askSecret) => suggest(root, {
        journey, model, openai, context, ask,
        getKey: () => projectOpenAIKey(root, { envKey: process.env.OPENAI_API_KEY, askSecret }),
        confirm: async () => (await ask("Send this input to OpenAI? Type yes to confirm: ")).trim().toLowerCase() === "yes",
      }));
    }
    return 0;
  }
  if (command === "setup") {
    const unknown = rest.find((argument) => argument !== "--yes");
    if (unknown || passthrough.length) throw new Error(`Unknown setup option: ${unknown ?? "--"}`);
    const yes = rest.includes("--yes");
    if (!yes && !(process.stdin.isTTY && process.stdout.isTTY)) throw new Error("Interactive setup requires a terminal. Use --yes to accept the scaffold non-interactively.");
    const { setup } = await import("../src/setup.mjs");
    const run = (confirm) => setup(root, { confirm });
    if (yes) await run(async () => true);
    else await inTerminal((ask) => run(async () => {
      while (true) {
        const answer = (await ask("Create these files? [y/N]: ")).trim().toLowerCase();
        if (!answer || answer === "n" || answer === "no") return false;
        if (answer === "y" || answer === "yes") return true;
        console.log("Enter y or n.");
      }
    }));
    return 0;
  }
  if (command === "init") {
    const valid = new Set(["--force", "--guided", "--yes"]);
    const unknown = rest.find((argument) => !valid.has(argument));
    if (unknown || passthrough.length) throw new Error(`Unknown init option: ${unknown ?? "--"}`);
    if (rest.includes("--guided") && rest.includes("--yes")) throw new Error("Choose either --guided or --yes.");
    const interactive = process.stdin.isTTY && process.stdout.isTTY;
    if (rest.includes("--guided") && !interactive) throw new Error("--guided requires an interactive terminal. Use --yes for non-interactive setup.");
    if (!rest.includes("--yes") && interactive) {
      const { guidedInit } = await import("../src/guided-init.mjs");
      await inTerminal((ask) => guidedInit(root, { force: rest.includes("--force"), ask }));
      return 0;
    }
    const { init } = await import("../src/init.mjs");
    await init(root, { force: rest.includes("--force") });
    return 0;
  }
  const config = await loadConfig(root);
  switch (command) {
    case "test": {
      const { runTests } = await import("../src/test-runner.mjs");
      const suite = take("--suite");
      return await runTests(config, { extraArgs: passthrough, only: suite ? [suite] : undefined }) ? 0 : 1;
    }
    case "coverage": {
      const { generateCoverage } = await import("../src/coverage.mjs");
      const reports = await generateCoverage(config, { e2e: !rest.includes("--unit-only") });
      console.log(`Coverage reports: ${Object.values(reports).flat().map((file) => path.relative(root, file)).join(", ") || "none configured"}`);
      return 0;
    }
    case "sonar": {
      const [action] = rest;
      if (action === "scan") {
        const { sonarScan } = await import("../src/sonar-scan.mjs");
        await sonarScan(config, { coverage: !rest.includes("--no-coverage") });
        return 0;
      }
      if (action !== "start" && action !== "stop") throw new Error("Usage: qa sonar start|stop|scan");
      const { dockerExecutable, sonarComposeArgs, sonarEnvironment, waitForSonar } = await import("../src/security-tools.mjs");
      const compose = action === "start" ? ["up", "-d", "sonarqube"] : ["stop"];
      const port = process.env.QA_SONAR_PORT ?? "9000";
      if (action === "start" && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) throw new Error("QA_SONAR_PORT must be a TCP port.");
      const code = await run(dockerExecutable(), sonarComposeArgs(config, ...compose), { cwd: root, env: sonarEnvironment(config, { create: action === "start" }) });
      if (code !== 0 || action === "stop") return code;
      const url = `http://127.0.0.1:${Number(port)}`;
      console.log(`Waiting for SonarQube at ${url}...`);
      await waitForSonar(url);
      console.log(`SonarQube is ready at ${url}.`);
      if (config.sonar && config.sonar.url.replace(/\/$/, "") !== url) console.log("The configured sonar.url differs; scans use the configured URL.");
      return 0;
    }
    case "zap": {
      const { zapScan } = await import("../src/zap-scan.mjs");
      const summary = await zapScan(config);
      return summary?.state === "passed" ? 0 : 1;
    }
    case "perf": {
      if (rest.length > 2) throw new Error("Usage: qa perf [all|baseline|constrained|slow] [3-20 repeats]");
      const { runPerformance } = await import("../src/performance-runner.mjs");
      const result = await runPerformance(config, {
        profile: rest[0] ?? process.env.PERFORMANCE_PROFILE ?? "all", repeats: rest[1] ?? process.env.PERFORMANCE_REPEATS,
      });
      return result.state === "passed" ? 0 : 1;
    }
    case "report": {
      if (rest.includes("--open")) {
        return await run(process.execPath, [path.join(resolvePackageRoot(root, "allure"), "cli.js"), "open", config.allure.reportDir], { cwd: root });
      }
      const { generateAllureReport } = await import("../src/allure-report.mjs");
      await generateAllureReport(config);
      return 0;
    }
    case "control": {
      const { createControlPanel } = await import("../src/control-panel.mjs");
      const panel = createControlPanel({ config });
      const port = await panel.listen();
      console.log(`${config.control.title}: http://127.0.0.1:${port}`);
      if (config.control.autoStart !== false) panel.action("start").catch((error) => console.error(error.message));
      let stopping = false;
      await new Promise((resolve) => {
        for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, async () => {
          if (stopping) return;
          stopping = true;
          await panel.close();
          resolve();
        });
      });
      return 0;
    }
    default:
      throw new Error(`Unknown command "${command}".\n\n${HELP}`);
  }
}

function run(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.once("error", reject);
    child.once("close", (code) => resolve(code ?? 1));
  });
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
  console.error(`qa: ${error.message}`);
  process.exitCode = 1;
});
