const fs = require("node:fs");
const path = require("node:path");
const { appendStartupLog, logPath, redactSensitive } = require("./startup-log.cjs");

let electron;
let fatalHandled = false;

appendStartupLog("bootstrap", `runtime=${process.versions.node} platform=${process.platform}/${process.arch} main=${fs.existsSync(path.join(__dirname, "main.cjs")) ? "present" : "missing"}`);

process.once("uncaughtException", error => { void handleFatal(error); });
process.once("unhandledRejection", error => { void handleFatal(error); });

launch().catch(error => handleFatal(error));

async function launch() {
  appendStartupLog("electron-require");
  electron = require("electron");
  appendStartupLog("main-require");
  const desktop = require("./main.cjs");
  appendStartupLog("main-start");
  await desktop.startDesktop();
}

async function handleFatal(error) {
  if (fatalHandled) return;
  fatalHandled = true;
  const detail = redactSensitive(error);
  appendStartupLog("fatal", detail);
  process.exitCode = 1;
  try {
    electron ||= require("electron");
    await electron.app.whenReady();
    electron.dialog.showErrorBox(
      "Millplan could not start",
      `Millplan encountered an unrecoverable startup error.\n\n${redactSensitive(error instanceof Error ? error.message : error)}\n\nDiagnostic log: ${logPath}`,
    );
    electron.app.quit();
  } catch {
    process.stderr.write(`Millplan could not start. Diagnostic log: ${logPath}\n`);
  }
}
