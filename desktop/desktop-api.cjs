const IPC_CHANNELS = Object.freeze({
  getState: "millplan:desktop:get-state",
  checkForUpdates: "millplan:desktop:check-for-updates",
  downloadUpdate: "millplan:desktop:download-update",
  installUpdate: "millplan:desktop:install-update",
  setCloseToTray: "millplan:desktop:set-close-to-tray",
  backupDatabase: "millplan:desktop:backup-database",
  openBackupFolder: "millplan:desktop:open-backup-folder",
  openLogsFolder: "millplan:desktop:open-logs-folder",
  createDesktopShortcut: "millplan:desktop:create-desktop-shortcut",
  exportDiagnostics: "millplan:desktop:export-diagnostics",
  quitApp: "millplan:desktop:quit-app",
  stateChanged: "millplan:desktop:state-changed",
});

function registerDesktopApi(options) {
  const actions = {
    [IPC_CHANNELS.getState]: options.getState,
    [IPC_CHANNELS.checkForUpdates]: options.checkForUpdates,
    [IPC_CHANNELS.downloadUpdate]: options.downloadUpdate,
    [IPC_CHANNELS.installUpdate]: options.installUpdate,
    [IPC_CHANNELS.setCloseToTray]: options.setCloseToTray,
    [IPC_CHANNELS.backupDatabase]: options.backupDatabase,
    [IPC_CHANNELS.openBackupFolder]: options.openBackupFolder,
    [IPC_CHANNELS.openLogsFolder]: options.openLogsFolder,
    [IPC_CHANNELS.createDesktopShortcut]: options.createDesktopShortcut,
    [IPC_CHANNELS.exportDiagnostics]: options.exportDiagnostics,
    [IPC_CHANNELS.quitApp]: options.quitApp,
  };
  for (const [channel, action] of Object.entries(actions)) {
    options.ipcMain.handle(channel, async (event, ...args) => {
      if (!isTrustedDesktopEvent(event, options.mainWindow, options.allowedOrigin)) {
        throw new Error("Desktop settings request rejected.");
      }
      if (channel === IPC_CHANNELS.setCloseToTray && (args.length !== 1 || typeof args[0] !== "boolean")) {
        throw new Error("closeToTray must be true or false.");
      }
      if (channel !== IPC_CHANNELS.setCloseToTray && args.length) throw new Error("Desktop settings request has unexpected arguments.");
      return action(...args);
    });
  }
  return () => {
    for (const channel of Object.keys(actions)) options.ipcMain.removeHandler(channel);
  };
}

function isTrustedDesktopEvent(event, mainWindow, allowedOrigin) {
  if (!mainWindow || mainWindow.isDestroyed?.()) return false;
  const webContents = mainWindow.webContents;
  if (!event || event.sender !== webContents || event.senderFrame !== webContents.mainFrame) return false;
  try {
    const source = new URL(event.senderFrame.url);
    return source.origin === allowedOrigin
      && source.protocol === "http:"
      && source.hostname === "127.0.0.1"
      && source.pathname === "/";
  } catch {
    return false;
  }
}

module.exports = { IPC_CHANNELS, isTrustedDesktopEvent, registerDesktopApi };
