import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

// Prefers the project virtual environment so commands work without activating it first.
export function pythonExecutable(root = process.cwd(), venv = ".venv") {
  if (process.env.QA_PYTHON) return process.env.QA_PYTHON;
  const venvPython = process.platform === "win32"
    ? path.join(root, venv, "Scripts", "python.exe")
    : path.join(root, venv, "bin", "python");
  const candidates = [
    ...(existsSync(venvPython) ? [venvPython] : []),
    ...(process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]),
  ];
  const executable = candidates.find((candidate) => spawnSync(candidate, ["--version"], { stdio: "ignore" }).status === 0);
  if (!executable) throw new Error(`Python was not found. Create ${venv} in the project or set QA_PYTHON.`);
  return executable;
}
