import { createRequire } from "node:module";
import { resolvePackageRoot } from "./config.mjs";
import { browserEnvironment, localOrigin } from "./local-browser.mjs";

const ROLES = new Set(["button", "link", "textbox", "checkbox", "radio", "combobox", "switch", "slider", "spinbutton", "tab", "status"]);
const CLICKABLE = new Set(["button", "link", "checkbox", "radio", "switch", "tab"]);
const MAX_CONTROLS = 60;

async function controlsOnPage(page, session) {
  const { nodes } = await session.send("Accessibility.getFullAXTree");
  const seen = new Set();
  const controls = [];
  let omitted = 0;
  for (const node of nodes) {
    const role = node.role?.value;
    const name = node.name?.value;
    if (node.ignored || !ROLES.has(role) || typeof name !== "string" || !name.trim()) continue;
    if (name.length > 200 || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name)) {
      omitted++;
      continue;
    }
    const id = JSON.stringify([role, name]);
    if (seen.has(id)) continue;
    seen.add(id);
    const locator = page.getByRole(role, { name, exact: true });
    const count = await locator.count();
    let visible = 0;
    for (let index = 0; index < count; index++) {
      if (await locator.nth(index).isVisible()) visible++;
    }
    if (!visible) continue;
    if (controls.length >= MAX_CONTROLS) {
      omitted++;
      continue;
    }
    controls.push({ role, name, ...(visible > 1 ? { matches: visible } : {}) });
  }
  return { controls, omitted };
}

function chooseControls(value, controls) {
  const choice = value.trim().toLowerCase();
  if (choice === "none" || !choice) return [];
  if (choice === "all") return controls.map(({ role, name, matches }) => ({ role, name, ...(matches && { matches }) }));
  const numbers = choice.split(",").map((item) => item.trim());
  if (numbers.some((item) => !/^[1-9]\d*$/.test(item) || Number(item) > controls.length)
    || new Set(numbers).size !== numbers.length) return null;
  return numbers.map((number) => controls[Number(number) - 1]);
}

export async function inspectApp(root, { ask, log = console.log, baseURL = process.env.QA_BASE_URL } = {}) {
  const origin = localOrigin(baseURL || (await ask("Local test app origin (for example http://127.0.0.1:5173): ")).trim());
  log(`Inspection will open ${origin}/ in a fresh headless browser. Loading the app executes its code and may change its state.`);
  log("Only same-origin GET/HEAD requests are allowed; service workers and WebSockets are blocked. This is not a network sandbox.");
  if ((await ask("Open this local app for inspection? Type yes to confirm: ")).trim().toLowerCase() !== "yes") {
    log("Inspection cancelled; no app was opened.");
    return null;
  }
  const require = createRequire(import.meta.url);
  const { chromium } = require(resolvePackageRoot(root, "@playwright/test"));
  const browser = await chromium.launch({ headless: true, env: browserEnvironment() });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.routeWebSocket("**/*", (socket) => socket.close());
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || !["GET", "HEAD"].includes(request.method())) await route.abort();
      else await route.continue();
    });
    const page = await context.newPage();
    await page.goto(`${origin}/`, { waitUntil: "load", timeout: 30000 });
    const session = await context.newCDPSession(page);
    const observations = [];
    let action = null;
    for (let screen = 0; screen < 10; screen++) {
      const { controls, omitted } = await controlsOnPage(page, session);
      log(`\nVisible named controls (${controls.length}${omitted ? `; ${omitted} omitted` : ""}):`);
      controls.forEach((control, index) => log(`  ${index + 1}. ${JSON.stringify(control)}`));
      log("Names may contain sensitive data. Select only controls you approve for the OpenAI preview; only roles and names are collected.");
      let selected;
      while (!selected) {
        selected = chooseControls(await ask("Include control numbers (comma-separated), all, or none [none]: "), controls);
        if (!selected) log("Select distinct displayed control numbers, all, or none.");
      }
      observations.push({ ...(action && { afterClick: action }), controls: selected });
      if (screen === 9) {
        log("Inspection reached its 10-screen limit.");
        break;
      }
      let choice;
      let chosen;
      while (true) {
        choice = (await ask("Click a displayed control number, r to rescan, or Enter to finish: ")).trim().toLowerCase();
        if (!choice || choice === "r") break;
        if (!/^[1-9]\d*$/.test(choice) || Number(choice) > controls.length) {
          log("Choose a displayed control number, r, or Enter.");
          continue;
        }
        chosen = controls[Number(choice) - 1];
        if (!CLICKABLE.has(chosen.role) || chosen.matches) {
          log("Only uniquely named buttons, links, checkboxes, radio buttons, switches and tabs can be clicked.");
          continue;
        }
        break;
      }
      if (!choice) break;
      if (choice === "r") {
        action = null;
        continue;
      }
      log(`Clicking ${JSON.stringify(chosen)} may modify the app. Its name will be included in the OpenAI preview.`);
      if ((await ask("Click this control? Type yes to confirm: ")).trim().toLowerCase() !== "yes") {
        log("Click cancelled.");
        break;
      }
      const locator = page.getByRole(chosen.role, { name: chosen.name, exact: true });
      if (await locator.count() !== 1 || !await locator.isVisible()) throw new Error("The selected control changed or became ambiguous; no click was made.");
      await locator.click({ timeout: 10000 });
      action = { role: chosen.role, name: chosen.name };
    }
    return { origin, evidence: { startPath: "/", observations } };
  } finally {
    await browser.close();
  }
}
