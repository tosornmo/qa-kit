import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { distribution } from "./performance-metrics.mjs";

const colors = { baseline: "#1769aa", constrained: "#b86000", slow: "#9333a0" };
const escape = (value) => String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const text = (x, y, value, size = 14) => `<text x="${x}" y="${y}" font-size="${size}">${escape(value)}</text>`;

function svg(title, subtitle, height, content) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="${height}" viewBox="0 0 1100 ${height}" role="img" aria-label="${escape(title)}">
<rect width="1100" height="${height}" fill="white"/><g font-family="Arial, sans-serif" fill="#172b3a">
${text(25, 32, title, 23)}${text(25, 58, subtitle)}
${Object.entries(colors).map(([profile, color], index) => `<rect x="${25 + index * 210}" y="77" width="14" height="14" fill="${color}"/>${text(47 + index * 210, 90, profile)}`).join("")}
${content}</g></svg>`;
}

function bars(rows, top, title) {
  const maximum = Math.max(1, ...rows.map((row) => row.p95Ms));
  return `${text(25, top, title, 18)}${rows.map((row, index) => {
    const y = top + 23 + index * 34;
    const scale = (value) => value / maximum * 480;
    return `${text(25, y + 14, row.profile)}
<rect x="155" y="${y}" width="${scale(row.medianMs)}" height="19" fill="${colors[row.profile]}"/>
<line x1="${155 + scale(row.p95Ms)}" x2="${155 + scale(row.p95Ms)}" y1="${y - 3}" y2="${y + 23}" stroke="${colors[row.profile]}" stroke-width="3"/>
${text(660, y + 14, `median ${row.medianMs.toFixed(2)}; p95 ${row.p95Ms.toFixed(2)}; n=${row.samples}${row.deltaMs === undefined || row.deltaMs === null ? "" : `; delta ${row.deltaMs.toFixed(2)}`}`)}`;
  }).join("")}${text(155, top + 30 + rows.length * 34, `0 to ${maximum.toFixed(2)} (independent axis for this panel)`, 12)}`;
}

export function performanceCharts(result, history) {
  const metrics = [...new Set(result.summaries.map((row) => row.metric))];
  const comparison = svg("Performance profile comparison", "Action-to-ready milliseconds: bars = median, markers = nearest-rank p95; delta versus baseline. Timing is report-only.",
    145 + Math.max(1, metrics.length) * 155,
    metrics.length ? metrics.map((metric, index) => bars(result.summaries.filter((row) => row.metric === metric), 130 + index * 155, metric)).join("")
      : text(25, 140, "No passing samples available. Inspect the failed sample evidence."));
  const calibrations = [
    ["Observed ping / latency (ms)", "latencyMs"],
    ["Effective download (Mbps)", "effectiveDownloadMbps"],
    ["Effective upload (Mbps)", "effectiveUploadMbps"],
  ];
  const calibration = svg("Configured versus observed network calibration", "Observed rates include overhead. Higher bandwidth is better; lower latency is better. p95 is exploratory with small samples.", 690,
    calibrations.map(([title, key], index) => {
      const rows = Object.keys(result.conditions).flatMap((profile) => {
        const values = result.samples.filter((sample) => sample.profile === profile && sample.state === "passed" && sample.calibration)
          .map((sample) => sample.calibration[key]);
        return values.length ? [{ profile, ...distribution(values) }] : [];
      });
      const configured = Object.entries(result.conditions).map(([profile, conditions]) => {
        const value = conditions[{ latencyMs: "latencyMs", effectiveDownloadMbps: "downloadMbps", effectiveUploadMbps: "uploadMbps" }[key]];
        return `${profile}: ${value === null ? "unrestricted" : value}`;
      }).join("; ");
      return bars(rows, 130 + index * 185, title) + text(25, 295 + index * 185, `Configured: ${configured}`, 12);
    }).join(""));
  const runs = history.filter((run) => run.state === "passed").slice(-10);
  const trendMetrics = [...new Set(runs.flatMap((run) => run.summaries.map((row) => row.metric)))];
  const trends = svg("Performance history: latest 10 passing runs", "Solid lines = median; dashed lines = p95 (ms). Missing profile measurements are not zero. Isolated run history, not Allure suite duration.",
    175 + Math.max(1, trendMetrics.length) * 200 + runs.length * 20,
    trendMetrics.map((metric, index) => {
      const top = 130 + index * 200;
      const maximum = Math.max(1, ...runs.flatMap((run) => run.summaries.filter((row) => row.metric === metric).map((row) => row.p95Ms)));
      const x = (index) => 100 + index * 950 / Math.max(1, runs.length - 1);
      const y = (value) => top + 135 - value / maximum * 100;
      return text(25, top, `${metric}: 0 to ${maximum.toFixed(2)} ms`, 18)
        + `<line x1="100" x2="1050" y1="${top + 135}" y2="${top + 135}" stroke="#aaa"/>`
        + Object.entries(colors).map(([profile, color]) => {
          const points = runs.flatMap((run, index) => run.summaries.filter((row) => row.profile === profile && row.metric === metric)
            .map((row) => ({ row, index })));
          return ["medianMs", "p95Ms"].map((key) => `<polyline fill="none" stroke="${color}" stroke-width="2" ${key === "p95Ms" ? 'stroke-dasharray="5 4"' : ""}
points="${points.map(({ row, index }) => `${x(index)},${y(row[key])}`).join(" ")}"/>`
            + points.map(({ row, index }) => `<circle cx="${x(index)}" cy="${y(row[key])}" r="4" fill="${color}"><title>${escape(`${profile}: ${key} ${row[key].toFixed(2)} ms; n=${row.samples}; run ${runs[index].id}`)}</title></circle>`).join("")).join("");
        }).join("")
        + runs.map((run, index) => text(x(index) - 10, top + 157, index + 1, 12)).join("");
    }).join("")
    + (runs.length ? runs.map((run, index) => text(25, 155 + Math.max(1, trendMetrics.length) * 200 + index * 20,
      `${index + 1}: ${run.startedAt} / ${run.id}`, 12)).join("") : text(25, 140, "No passing run history yet.")));
  return { comparison, calibration, trends };
}

export function performanceHistory(root) {
  const directory = path.join(root, "performance-results");
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((id) => /^[a-f0-9]{32}$/.test(id) && existsSync(path.join(directory, id, "summary.json")))
    .map((id) => JSON.parse(readFileSync(path.join(directory, id, "summary.json"), "utf8")))
    .filter((run) => run.finishedAt)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

async function renderCharts(charts) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const images = {};
    for (const [name, contents] of Object.entries(charts)) {
      await page.setContent(contents);
      images[name] = await page.locator("svg").screenshot();
    }
    return images;
  } finally {
    await browser.close();
  }
}

export async function writePerformanceAllure(result, directory, { history = [result], render = renderCharts } = {}) {
  const output = path.join(directory, "allure-results");
  mkdirSync(output, { recursive: true });
  const charts = performanceCharts(result, history);
  const images = await render(charts);
  for (const name of Object.keys(charts)) {
    if (!Buffer.isBuffer(images[name]) || !images[name].length) throw new Error(`Missing rendered performance graph: ${name}`);
  }
  const attachment = (name, contents, type, extension) => {
    const source = `performance-${result.id}-${name}-attachment.${extension}`;
    writeFileSync(path.join(output, source), contents);
    return { name, source, type };
  };
  const write = (name, status, details = {}) => {
    const fullName = `performance#${name}`;
    const id = createHash("sha256").update(fullName).digest("hex");
    const record = {
      uuid: `${result.id}-${id}`, historyId: id, testCaseId: id, fullName, name, status, stage: "finished",
      labels: [{ name: "epic", value: "Performance" }, { name: "layer", value: "e2e" }, { name: "tag", value: "performance" },
        { name: "framework", value: "playwright" }, { name: "parentSuite", value: "Performance" }],
      steps: [], attachments: [], parameters: [], ...details,
    };
    writeFileSync(path.join(output, `performance-${result.id}-${id}-result.json`), JSON.stringify(record, null, 2));
  };
  write("Performance graphs and run summary", result.state === "passed" ? "passed" : "failed", {
    start: Date.parse(result.startedAt), stop: Date.parse(result.finishedAt),
    description: "Opt-in browser network emulation. Timing is report-only. Open the comparison, calibration and history image attachments. Raw measurements include typed correctness evidence and request timings.",
    statusDetails: result.error ? { message: result.error } : {},
    labels: [{ name: "epic", value: "Performance" }, { name: "feature", value: "Graphs and run summary" }, { name: "layer", value: "e2e" }, { name: "tag", value: "performance" }],
    attachments: [
      ...Object.entries(images).map(([name, image]) => attachment(`${name}-graph`, image, "image/png", "png")),
      attachment("raw-measurements", JSON.stringify(result, null, 2), "application/json", "json"),
      attachment("run-history", JSON.stringify(history.map(({ id, startedAt, state, summaries }) => ({ id, startedAt, state, summaries })), null, 2), "application/json", "json"),
    ],
  });
  for (const sample of result.samples) {
    const prefix = `${sample.profile}-${sample.iteration}`;
    const steps = [
      ...Object.entries(sample.metrics).map(([metric, duration]) => {
        const screenshot = path.join(directory, `${prefix}-${metric}.png`);
        if (!existsSync(screenshot) && sample.state === "passed") throw new Error(`Missing performance screenshot: ${prefix}-${metric}.png`);
        return { name: `${metric}: ${duration.toFixed(2)} ms`, status: existsSync(screenshot) ? "passed" : "broken",
          statusDetails: existsSync(screenshot) ? {} : { message: "Screenshot unavailable after the failed sample. See sample error." },
          attachments: existsSync(screenshot) ? [attachment(`${prefix}-${metric}`, readFileSync(screenshot), "image/png", "png")] : [] };
      }),
      ...sample.checks.map((check) => ({
        name: `${check.name}: before=${JSON.stringify(check.before)}, expected=${JSON.stringify(check.expected)} (${check.expectedType}), actual=${JSON.stringify(check.actual)} (${check.actualType})`,
        status: check.state === "passed" ? "passed" : "failed",
        statusDetails: check.state === "passed" ? {} : { message: `Expected ${JSON.stringify(check.expected)} (${check.expectedType}); actual ${JSON.stringify(check.actual)} (${check.actualType})` },
      })),
    ];
    write(`${sample.profile} / sample ${sample.iteration}`, sample.state === "passed" ? "passed" : "failed", {
      ...(sample.start === undefined ? {} : { start: sample.start, stop: sample.stop }),
      statusDetails: sample.error ? { message: sample.error } : {},
      parameters: [{ name: "Network profile", value: sample.profile }, { name: "Sample", value: String(sample.iteration) }],
      labels: [{ name: "epic", value: "Performance" }, { name: "feature", value: sample.profile }, { name: "story", value: "Measured journeys and correctness" },
        { name: "layer", value: "e2e" }, { name: "tag", value: "performance" }, { name: "framework", value: "playwright" }],
      steps, attachments: [attachment(`${prefix}-evidence`, JSON.stringify(sample, null, 2), "application/json", "json")],
    });
  }
  return images;
}
