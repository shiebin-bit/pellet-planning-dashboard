const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const registeredSecrets = new Set();

function registerSecret(secret) {
  if (typeof secret === "string" && secret) registeredSecrets.add(secret);
}

function redactSensitive(value, secrets = []) {
  let text = value instanceof Error ? (value.stack || value.message) : String(value ?? "Unknown error.");
  text = text
    .replace(/postgres(?:ql)?:\/\/[^\s@]+@/gi, "postgresql://[redacted]@")
    .replace(/(#setup=)[^\s\"'<>]+/gi, "$1[redacted]")
    .replace(/([\"']?(?:bootstrapToken|setupToken)[\"']?\s*[:=]\s*[\"']?)[A-Za-z0-9_-]+/gi, "$1[redacted]")
    .replace(/\b[A-Za-z0-9_-]{43}\b/g, "[redacted-token]");
  for (const secret of [...registeredSecrets, ...secrets]) {
    if (typeof secret !== "string" || !secret) continue;
    for (const form of new Set([secret, encodeURIComponent(secret)])) {
      text = text.split(form).join("[redacted]");
    }
  }
  return text.slice(0, 4_000);
}

function defaultDataRoot() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "FFM", "MillPlan");
}

function validOverride(value) {
  if (typeof value !== "string" || !value.trim() || !path.isAbsolute(value)) return false;
  const resolved = path.resolve(value);
  return resolved.toLocaleLowerCase("en-US") !== path.parse(resolved).root.toLocaleLowerCase("en-US");
}

function chooseLogPath() {
  try {
    const override = process.env.MILLPLAN_DESKTOP_DATA_DIR;
    if (override !== undefined && !validOverride(override)) throw new Error("Invalid data root override.");
    const dataRoot = path.resolve(override === undefined ? defaultDataRoot() : override);
    const logsDir = path.join(dataRoot, "logs");
    fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
    const candidate = path.join(logsDir, "startup.log");
    const handle = fs.openSync(candidate, "a", 0o600);
    fs.closeSync(handle);
    return candidate;
  } catch {
    return path.join(process.env.TEMP || process.env.TMP || os.tmpdir(), "millplan-startup.log");
  }
}

let selectedLogPath;

function getLogPath() {
  selectedLogPath ||= chooseLogPath();
  return selectedLogPath;
}

function appendStartupLog(stage, detail = "") {
  const suffix = detail ? ` ${redactSensitive(detail).replace(/[\r\n]+/g, " ")}` : "";
  const logPath = getLogPath();
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] stage=${stage}${suffix}\n`, "utf8");
  } catch {
    // Diagnostics must never mask the original startup failure.
  }
}

module.exports = {
  appendStartupLog,
  get logPath() { return getLogPath(); },
  redactSensitive,
  registerSecret,
};
