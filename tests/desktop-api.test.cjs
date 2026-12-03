const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const { IPC_CHANNELS, registerDesktopApi } = require("../desktop/desktop-api.cjs");

test("desktop IPC accepts only the exact main loopback frame and fixed arguments", async () => {
  const handlers = new Map();
  const ipcMain = {
    handle: (channel, handler) => handlers.set(channel, handler),
    removeHandler: channel => handlers.delete(channel),
  };
  const mainFrame = { url: "http://127.0.0.1:8080/#settings" };
  const webContents = { mainFrame };
  const mainWindow = { webContents, isDestroyed: () => false };
  const calls = [];
  const dispose = registerDesktopApi({
    ipcMain,
    mainWindow,
    allowedOrigin: "http://127.0.0.1:8080",
    getState: async () => ({ version: "0.5.0", closeToTray: true, update: { status: "idle" } }),
    checkForUpdates: async () => undefined,
    downloadUpdate: async () => undefined,
    installUpdate: async () => undefined,
    setCloseToTray: async value => calls.push(value),
    backupDatabase: async () => undefined,
    openBackupFolder: async () => undefined,
    openLogsFolder: async () => undefined,
    createDesktopShortcut: async () => calls.push("shortcut"),
    exportDiagnostics: async () => calls.push("diagnostics"),
    quitApp: async () => undefined,
  });
  const trusted = { sender: webContents, senderFrame: mainFrame };

  assert.equal((await handlers.get(IPC_CHANNELS.getState)(trusted)).version, "0.5.0");
  await handlers.get(IPC_CHANNELS.setCloseToTray)(trusted, false);
  await handlers.get(IPC_CHANNELS.createDesktopShortcut)(trusted);
  await handlers.get(IPC_CHANNELS.exportDiagnostics)(trusted);
  assert.deepEqual(calls, [false, "shortcut", "diagnostics"]);
  await assert.rejects(handlers.get(IPC_CHANNELS.setCloseToTray)(trusted, "false"), /must be true or false/);
  await assert.rejects(handlers.get(IPC_CHANNELS.getState)(trusted, "unexpected"), /unexpected arguments/);
  await assert.rejects(handlers.get(IPC_CHANNELS.getState)({ sender: webContents, senderFrame: { url: mainFrame.url } }), /rejected/);
  await assert.rejects(handlers.get(IPC_CHANNELS.getState)({ sender: webContents, senderFrame: { ...mainFrame, url: "http://localhost:8080/" } }), /rejected/);

  dispose();
  assert.equal(handlers.size, 0);
});

test("sandbox preload exposes only fixed methods and removes state listeners", () => {
  const exposed = {};
  const listeners = new Map();
  const ipcRenderer = {
    invoke: (channel, ...args) => Promise.resolve({ channel, args }),
    on: (channel, listener) => listeners.set(channel, listener),
    removeListener: (channel, listener) => { if (listeners.get(channel) === listener) listeners.delete(channel); },
  };
  const originalLoad = Module._load;
  const preloadPath = path.resolve(__dirname, "../desktop/preload.cjs");
  delete require.cache[preloadPath];
  Module._load = function(request, parent, isMain) {
    if (request === "electron") return {
      contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value; } },
      ipcRenderer,
    };
    return originalLoad.call(this, request, parent, isMain);
  };
  try { require(preloadPath); }
  finally { Module._load = originalLoad; delete require.cache[preloadPath]; }

  assert.deepEqual(Object.keys(exposed.millplanDesktop).sort(), [
    "backupDatabase", "checkForUpdates", "createDesktopShortcut", "downloadUpdate", "exportDiagnostics", "getState",
    "installUpdate", "onStateChanged", "openBackupFolder", "openLogsFolder", "quitApp", "setCloseToTray",
  ]);
  const received = [];
  const unsubscribe = exposed.millplanDesktop.onStateChanged(state => received.push(state));
  listeners.get(IPC_CHANNELS.stateChanged)({}, { update: { status: "checking" } });
  assert.equal(received[0].update.status, "checking");
  unsubscribe();
  assert.equal(listeners.has(IPC_CHANNELS.stateChanged), false);
});
