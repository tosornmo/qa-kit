import { spawnSync } from "node:child_process";
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";

const KEY_FILE = ".qa-kit/openai.key";
const IGNORE_RULE = `/${KEY_FILE}`;

function inspectDirectory(root) {
  const directory = path.join(root, ".qa-kit");
  try {
    const info = lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(".qa-kit must be a regular directory, not a symbolic link.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return directory;
}

function git(root, args) {
  const result = spawnSync("git", args, {
    cwd: root, encoding: "utf8", env: { ...process.env, LC_ALL: "C", GIT_OPTIONAL_LOCKS: "0" },
  });
  if (result.error) throw new Error(`Cannot verify Git protection for the project key: ${result.error.message}`);
  return result;
}

function gitRepository(root) {
  const result = git(root, ["rev-parse", "--is-inside-work-tree"]);
  if (result.status === 0 && result.stdout.trim() === "true") return true;
  if (result.status === 128 && /not a git repository/i.test(result.stderr)) return false;
  throw new Error("Cannot determine whether the project belongs to a Git worktree.");
}

function ensureIgnored(root) {
  const repository = gitRepository(root);
  if (repository) {
    const tracked = git(root, ["ls-files", "--error-unmatch", "--", KEY_FILE]);
    if (tracked.status === 0) throw new Error(`${KEY_FILE} is tracked by Git; remove it from the index before storing a key.`);
    if (tracked.status !== 1) throw new Error("Cannot verify whether the project key is tracked by Git.");
    const ignored = git(root, ["check-ignore", "-q", "--", KEY_FILE]);
    if (ignored.status === 0) return;
    if (ignored.status !== 1) throw new Error("Cannot verify Git ignore rules for the project key.");
  }

  const file = path.join(root, ".gitignore");
  let contents = "";
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(".gitignore must be a regular file to protect the project key.");
    contents = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!contents.split(/\r?\n/).includes(IGNORE_RULE)) {
    appendFileSync(file, `${contents && !contents.endsWith("\n") ? "\n" : ""}\n# qa-kit OpenAI key\n${IGNORE_RULE}\n`);
  }
  if (repository && git(root, ["check-ignore", "-q", "--", KEY_FILE]).status !== 0) {
    throw new Error(`Git does not ignore ${KEY_FILE}; fix the ignore rules before storing a key.`);
  }
}

function validateKey(key) {
  if (typeof key !== "string" || !key || key.length > 4096 || /[\s\x00-\x1f\x7f]/.test(key)) {
    throw new Error("The OpenAI API key must be a non-empty single-line value without whitespace.");
  }
  return key;
}

function readKey(file) {
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > 4096) throw new Error(`${KEY_FILE} must be a regular file containing one key.`);
    if (process.platform !== "win32" && (info.mode & 0o077)) {
      throw new Error(`${KEY_FILE} must not be accessible to group or other users; set its permissions to 600.`);
    }
    return validateKey(readFileSync(descriptor, "utf8").trim());
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export async function projectOpenAIKey(root, { envKey, askSecret, log = console.log } = {}) {
  if (envKey) return validateKey(envKey.trim());
  const directory = inspectDirectory(root);
  const file = path.join(root, KEY_FILE);
  let exists = false;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${KEY_FILE} must be a regular file, not a symbolic link.`);
    exists = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (exists) {
    ensureIgnored(root);
    return readKey(file);
  }

  log(`The OpenAI key will be saved as plaintext in ${KEY_FILE}, excluded from ordinary Git commits.`);
  log("Project software, other processes with file access, and backups may read it. Use OPENAI_API_KEY instead to avoid saving it.");
  const key = (await askSecret("OpenAI API key (hidden; press Enter to cancel): ")).trim();
  if (!key) throw new Error("OpenAI key entry cancelled; no key was saved.");
  validateKey(key);
  ensureIgnored(root);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  inspectDirectory(root);
  writeFileSync(file, key, { flag: "wx", mode: 0o600 });
  log(`Saved project key in ${KEY_FILE}.`);
  return key;
}
