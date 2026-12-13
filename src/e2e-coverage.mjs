import path from "node:path";
import MCR from "monocart-coverage-reports";

export const E2E_COVERAGE_ENV = "QA_E2E_COVERAGE";
export const e2eCoverageEnabled = () => process.env[E2E_COVERAGE_ENV] === "1";

const servedPrefix = /^[^/]+-\d+\//;

/**
 * Maps the paths MCR reports for browser code to project-relative source files. MCR passes either the
 * module-relative sourcemap source ("App.jsx") or the served path ("127.0.0.1-5190/src/App.jsx"), and it
 * also maps the served dist file, so the mapper must be idempotent.
 */
export function sourcePathMapper(sourceRoot = "") {
  const root = sourceRoot.replace(/\/+$/, "");
  const prefix = root ? `${root}/` : "";
  return (filePath, { distFile } = {}) => {
    if (prefix && filePath.startsWith(prefix)) return filePath;
    const served = filePath.replace(servedPrefix, "");
    if (prefix && served.startsWith(prefix)) return served;
    if (served !== filePath || served.startsWith("src/")) return path.posix.join(root, served);
    const directory = distFile ? path.posix.dirname(distFile.replace(servedPrefix, "")) : "src";
    return path.posix.join(prefix && directory.startsWith(root) ? "" : root, directory, filePath);
  };
}

/** Shared by the per-test collector and the report step; raw V8 data is cached on disk across workers. */
export function e2eCoverageReport(config, options = {}) {
  const e2e = { sourceRoot: "", include: /\/src\/.+\.[cm]?[jt]sx?(\?|$)/, ...config.coverage.e2e };
  return MCR({
    name: `${config.name} E2E coverage`,
    outputDir: path.resolve(config.root, config.coverage.dir, "e2e"),
    reports: [["lcovonly", { file: "lcov.info" }]],
    entryFilter: (entry) => e2e.include.test(entry.url) && !entry.url.includes("/node_modules/"),
    sourcePath: sourcePathMapper(e2e.sourceRoot),
    ...options,
  });
}
