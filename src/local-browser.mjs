export function localOrigin(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error("Provide a local HTTP(S) origin, such as http://127.0.0.1:5173."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash
    || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("The app origin must be local HTTP(S), without credentials, path, query or fragment.");
  }
  return url.origin;
}

export function browserEnvironment() {
  const env = {};
  for (const name of ["PATH", "HOME", "USERPROFILE", "SystemRoot", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "LOCALAPPDATA", "APPDATA", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "PLAYWRIGHT_BROWSERS_PATH"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}
