const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { APP_USER_MODEL_ID, createDesktopShortcut } = require("../desktop/shortcut.cjs");

test("desktop shortcut helper replaces only Millplan links with the installed executable", {
  skip: process.platform !== "win32" ? "Windows shortcut APIs are required" : false,
}, () => {
  const desktop = fs.mkdtempSync(path.join(os.tmpdir(), "millplan-shortcut-"));
  const shortcutPath = path.join(desktop, "Millplan.lnk");
  const calls = [];
  const app = { isPackaged: true, getPath: name => name === "desktop" ? desktop : "" };
  const shell = {
    readShortcutLink: () => ({ target: "C:\\Old\\Millplan.exe" }),
    writeShortcutLink: (...args) => { calls.push(args); return true; },
  };
  try {
    createDesktopShortcut({ app, shell, executablePath: "C:\\ChosenFolder\\Millplan.exe" });
    assert.equal(calls[0][0], shortcutPath);
    assert.equal(calls[0][1], "create");
    assert.deepEqual(calls[0][2], {
      target: "C:\\ChosenFolder\\Millplan.exe",
      cwd: "C:\\ChosenFolder",
      icon: "C:\\ChosenFolder\\Millplan.exe",
      iconIndex: 0,
      description: "Millplan",
      appUserModelId: APP_USER_MODEL_ID,
    });

    fs.writeFileSync(shortcutPath, "fixture");
    createDesktopShortcut({ app, shell, executablePath: "C:\\ChosenFolder\\Millplan.exe" });
    assert.equal(calls[1][1], "replace");

    shell.readShortcutLink = () => ({ target: "C:\\Other\\Other.exe" });
    assert.throws(
      () => createDesktopShortcut({ app, shell, executablePath: "C:\\ChosenFolder\\Millplan.exe" }),
      /belongs to another application/,
    );
    assert.equal(calls.length, 2);
  } finally {
    fs.rmSync(desktop, { recursive: true, force: true });
  }
});
