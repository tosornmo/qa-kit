import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Throws when another live process holds the lock; stale locks from dead processes are ignored. */
export function assertInactiveRun(lock, label, ownerPid) {
  if (!existsSync(lock)) return;
  const pid = Number(readFileSync(lock, "utf8"));
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(`Invalid ${label} lock: ${lock}`);
  if (pid === ownerPid) return;
  try { process.kill(pid, 0); }
  catch (error) { if (error.code === "ESRCH") return; throw error; }
  throw new Error(`${label} is active (PID ${pid}). Wait for it to finish.`);
}

/** Atomically takes a PID lock, replacing a stale one. Returns a release function. */
export function acquireLock(lock, label) {
  mkdirSync(path.dirname(lock), { recursive: true });
  if (existsSync(lock)) {
    assertInactiveRun(lock, label);
    rmSync(lock);
  }
  writeFileSync(lock, String(process.pid), { flag: "wx" });
  return () => rmSync(lock, { force: true });
}

export const lockPath = (config, name) => path.join(config.stateDir, `${name}.lock`);
