const fs = require("node:fs");
const path = require("node:path");

const SHORTCUT_NAME = "Millplan.lnk";
const APP_USER_MODEL_ID = "com.ffm.millplan";

function createDesktopShortcut({ app, shell, executablePath }) {
  if (!app?.isPackaged || process.platform !== "win32") {
    throw new Error("Desktop shortcuts are available only in the installed Windows app.");
  }
  const shortcutPath = path.join(app.getPath("desktop"), SHORTCUT_NAME);
  const exists = fs.existsSync(shortcutPath);
  if (exists) {
    let current;
    try {
      current = shell.readShortcutLink(shortcutPath);
    } catch {
      throw new Error("The existing Millplan.lnk is not a shortcut and was not replaced.");
    }
    if (path.basename(current.target || "").toLowerCase() !== "millplan.exe") {
      throw new Error("The existing Millplan.lnk belongs to another application and was not replaced.");
    }
  }
  const written = shell.writeShortcutLink(shortcutPath, exists ? "replace" : "create", {
    target: executablePath,
    cwd: path.dirname(executablePath),
    icon: executablePath,
    iconIndex: 0,
    description: "Millplan",
    appUserModelId: APP_USER_MODEL_ID,
  });
  if (!written) throw new Error("Windows could not create the desktop shortcut.");
  return shortcutPath;
}

module.exports = { APP_USER_MODEL_ID, SHORTCUT_NAME, createDesktopShortcut };
