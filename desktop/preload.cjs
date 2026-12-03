const { contextBridge, ipcRenderer } = require("electron");

const channels = Object.freeze({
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

contextBridge.exposeInMainWorld("millplanDesktop", Object.freeze({
  getState: () => ipcRenderer.invoke(channels.getState),
  checkForUpdates: () => ipcRenderer.invoke(channels.checkForUpdates),
  downloadUpdate: () => ipcRenderer.invoke(channels.downloadUpdate),
  installUpdate: () => ipcRenderer.invoke(channels.installUpdate),
  setCloseToTray: value => ipcRenderer.invoke(channels.setCloseToTray, value),
  backupDatabase: () => ipcRenderer.invoke(channels.backupDatabase),
  openBackupFolder: () => ipcRenderer.invoke(channels.openBackupFolder),
  openLogsFolder: () => ipcRenderer.invoke(channels.openLogsFolder),
  createDesktopShortcut: () => ipcRenderer.invoke(channels.createDesktopShortcut),
  exportDiagnostics: () => ipcRenderer.invoke(channels.exportDiagnostics),
  quitApp: () => ipcRenderer.invoke(channels.quitApp),
  onStateChanged: callback => {
    if (typeof callback !== "function") throw new TypeError("onStateChanged requires a callback.");
    const listener = (_event, state) => callback(state);
    ipcRenderer.on(channels.stateChanged, listener);
    return () => ipcRenderer.removeListener(channels.stateChanged, listener);
  },
}));
