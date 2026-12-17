import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";

const MAX_FILES = 5;
const MAX_FILE_BYTES = 16000;
const MAX_TOTAL_BYTES = 40000;
const UNSAFE_TEXT = /[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;

function readContextFile(root, name) {
  if (!name || path.isAbsolute(name) || path.win32.isAbsolute(name) || name.split(/[\\/]/).some((part) => !part || part === "." || part === "..")
    || UNSAFE_TEXT.test(name) || /[\r\n\t]/.test(name)) {
    throw new Error("Context paths must be relative file paths inside the project, without . or .. components.");
  }
  const parts = name.split(/[\\/]/);
  let current = path.resolve(root);
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error(`Context path contains a symbolic link: ${JSON.stringify(name)}.`);
    if (index === parts.length - 1 && !stat.isFile()) {
      throw new Error(`Context path must be a regular file: ${JSON.stringify(name)}.`);
    }
  }
  const fd = openSync(current, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Context path must be a regular file: ${JSON.stringify(name)}.`);
    if (stat.size > MAX_FILE_BYTES) throw new Error(`Context file exceeds ${MAX_FILE_BYTES} bytes: ${JSON.stringify(name)}.`);
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (!count) break;
      length += count;
    }
    if (length > MAX_FILE_BYTES) throw new Error(`Context file exceeds ${MAX_FILE_BYTES} bytes: ${JSON.stringify(name)}.`);
    let content;
    try { content = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length)); }
    catch { throw new Error(`Context file must be UTF-8 text: ${JSON.stringify(name)}.`); }
    if (UNSAFE_TEXT.test(content)) throw new Error(`Context file contains unsafe control characters: ${JSON.stringify(name)}.`);
    return { path: parts.join("/"), content, bytes: length };
  } finally {
    closeSync(fd);
  }
}

export async function selectAIContext(root, { ask, log = console.log }) {
  log(`Select up to ${MAX_FILES} project-relative source, test or documentation files (max ${MAX_FILE_BYTES} bytes each, ${MAX_TOTAL_BYTES} total).`);
  log("Selected files will be read and their full contents displayed. Do not select secrets, private data, or files you cannot share with OpenAI.");
  const files = [];
  let bytes = 0;
  while (files.length < MAX_FILES) {
    const name = (await ask("Context file path (Enter to finish): ")).trim();
    if (!name) break;
    const file = readContextFile(root, name);
    if (files.some((item) => item.path === file.path)) throw new Error(`Context file selected more than once: ${JSON.stringify(file.path)}.`);
    bytes += file.bytes;
    if (bytes > MAX_TOTAL_BYTES) throw new Error(`Context files exceed ${MAX_TOTAL_BYTES} bytes in total.`);
    files.push(file);
  }
  if (!files.length) throw new Error("--context requires at least one selected file.");
  return files.map(({ path: file, content }) => ({ path: file, content }));
}
