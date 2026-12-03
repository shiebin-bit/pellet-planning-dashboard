const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, safeStorage, session, shell, Tray } = require("electron");
const { autoUpdater } = require("electron-updater");
const { startBackend } = require("./backend-process.cjs");
const runtime = require("./runtime.cjs");
const { appendStartupLog, redactSensitive, registerSecret } = require("./startup-log.cjs");
const { createUpdateController } = require("./updater.cjs");
const { prepareUpdateInstallLifecycle } = require("./update-install.cjs");
const { IPC_CHANNELS, registerDesktopApi } = require("./desktop-api.cjs");
const { createDesktopShortcut } = require("./shortcut.cjs");
const { exportDiagnosticReport } = require("./diagnostics.cjs");

let paths;
let initialArguments;
let currentPassword;

async function startDesktop() {
  app.setName("Millplan");
  paths = runtime.getDesktopPaths({
    projectRoot: path.join(__dirname, ".."),
    resourcesRoot: process.resourcesPath,
    packaged: app.isPackaged,
  });
  fs.mkdirSync(paths.dataRoot, { recursive: true });
  app.setPath("userData", paths.dataRoot);
  initialArguments = runtime.parseDesktopArguments(process.argv.slice(1));
  if (!app.requestSingleInstanceLock({ request: initialArguments })) {
    app.quit();
    return;
  }
  await runOwnerInstance();
}

async function runOwnerInstance() {
  let config;
  let password;
  let server;
  let database;
  let mainWindow;
  let startupWindow;
  let tray;
  let updateController;
  let canManage;
  let unregisterDesktopApi = () => undefined;
  let quitting = false;
  let shutdownFinished = false;
  let startupFinished = false;
  let backendCrashHandled = false;
  let databaseRunning = false;
  let shutdownRuntimeTail = Promise.resolve();
  let backupQueue = Promise.resolve();
  let serviceHealth = { application: "running", backend: "unknown", database: "unknown" };

  app.on("second-instance", (_event, argv, _workingDirectory, additionalData) => {
    let request;
    try {
      request = additionalData?.request
        ? runtime.parseDesktopRequest(additionalData.request)
        : runtime.parseDesktopArguments(argv.slice(1));
    }
    catch (error) { void logError("Invalid secondary-instance request", error); return; }
    if (request.quit) {
      void requestFullQuit();
    } else if (request.backupOutput) {
      backupQueue = backupQueue
        .catch(() => undefined)
        .then(() => performBackup(request.backupOutput))
        .catch(error => logError("Forwarded database backup failed", error));
    } else if (!request.hidden) {
      showMainWindow();
    }
  });

  app.on("before-quit", event => {
    if (shutdownFinished) return;
    event.preventDefault();
    void requestFullQuit();
  });
  app.on("activate", () => showMainWindow());
  await app.whenReady();
  Menu.setApplicationMenu(null);

  if (initialArguments.quit) {
    shutdownFinished = true;
    app.quit();
    return;
  }
  configureSessionSecurity();

  if (initialArguments.backupOutput) {
    try {
      await prepareDatabase();
      await performBackup(initialArguments.backupOutput);
    } catch (error) {
      await runtime.writeBackupStatus(initialArguments.backupOutput, { ok: false, error }).catch(() => undefined);
      await logError("Database backup failed", error);
      process.exitCode = 1;
    } finally {
      await shutdownRuntime({ stopAdopted: false });
      shutdownFinished = true;
      app.quit();
    }
    return;
  }

  startupWindow = createStartupWindow();
  while (!startupFinished && !quitting) {
    try {
      await prepareDatabase();
      await runtime.assertPortAvailable(config.httpPort, "HTTP");
      appendStartupLog("http-start", `port=${config.httpPort}`);
      server = startBackend({
        launcher: path.join(__dirname, "backend.cjs"),
        expectedPort: config.httpPort,
        env: buildServerEnvironment(config, password),
        secrets: [password],
        onOutput: diagnostic => void logBackendOutput(diagnostic),
        onUnexpectedExit: error => void handleUnexpectedBackendExit(error),
      });
      await server.ready;
      appendStartupLog("http-ready", `port=${server.port}`);
      mainWindow = createMainWindow(config.httpPort);
      updateController = createUpdateController({
        updater: autoUpdater,
        currentVersion: app.getVersion(),
        enabled: app.isPackaged && process.platform === "win32",
        installDirectory: path.dirname(process.execPath),
        authorize: authorizeUpdateAction,
        prepareInstall: prepareUpdateInstall,
        onDownloadStarted: info => setUpdateProgress({ percent: 0, version: info.version }),
        onProgress: progress => setUpdateProgress(progress),
        onStateChanged: broadcastDesktopState,
        onInstallError: handleUpdateInstallError,
        logError,
      });
      registerDashboardDesktopApi(config.httpPort);
      tray = createTray();
      const bootstrapToken = server.takeBootstrapToken();
      const setupFragment = bootstrapToken ? `#setup=${encodeURIComponent(bootstrapToken)}` : '';
      await mainWindow.loadURL(`http://127.0.0.1:${config.httpPort}/${setupFragment}`);
      if (quitting || backendCrashHandled) {
        await shutdownRuntime();
        break;
      }
      startupFinished = true;
      startupWindow?.destroy();
      startupWindow = undefined;
      if (!initialArguments.hidden) mainWindow.show();
      setTimeout(() => { void updateController.check(); }, 1_500).unref?.();
    } catch (error) {
      if (!quitting && !backendCrashHandled) await logError("Desktop startup failed", error);
      const cleaned = await shutdownRuntime({ stopAdopted: false });
      if (quitting || backendCrashHandled) break;
      if (!cleaned.ok) {
        await requestFullQuit();
        break;
      }
      const choice = await dialog.showMessageBox(startupWindow, {
        type: "error",
        title: "Millplan could not start",
        message: "Millplan could not start its local services.",
        detail: publicMessage(error),
        buttons: ["Retry", "Quit"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response !== 0) await requestFullQuit();
    }
  }

  function showMainWindow() {
    if (!startupFinished || !mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }

  async function prepareDatabase() {
    appendStartupLog("config-load");
    config = await runtime.loadDesktopConfig(paths, safeStorage);
    appendStartupLog("config-ready", `httpPort=${config.httpPort} postgresPort=${config.postgresPort}`);
    appendStartupLog("credential-decrypt");
    password = await runtime.loadDatabaseSecretAsync(config, safeStorage, paths);
    currentPassword = password;
    registerSecret(password);
    appendStartupLog("credential-ready");
    appendStartupLog("database-start", `port=${config.postgresPort}`);
    database = await runtime.ensureDatabase(paths, config, password);
    databaseRunning = true;
    appendStartupLog("database-ready", `ownership=${database.started ? "owned" : "adopted"}`);
  }

  async function handleUnexpectedBackendExit(error) {
    if (backendCrashHandled || quitting) return;
    backendCrashHandled = true;
    await logError("Backend process exited unexpectedly", error);
    if (app.isReady()) dialog.showErrorBox("Millplan stopped", "Millplan's local service stopped unexpectedly. The application will now close.");
    await requestFullQuit();
  }

  async function performBackup(outputFile) {
    try {
      if (!config || !password) await prepareDatabase();
      const output = await runtime.createDatabaseBackup(paths, config, password, outputFile);
      await runtime.writeBackupStatus(outputFile, { ok: true });
      return output;
    } catch (error) {
      await runtime.writeBackupStatus(outputFile, { ok: false, error }).catch(() => undefined);
      await logError("Database backup failed", error);
      throw error;
    }
  }

  function createTray() {
    const icon = nativeImage.createFromPath(path.join(__dirname, "assets", "icon.ico"));
    const item = new Tray(icon);
    item.setToolTip("Millplan");
    item.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Millplan", click: showMainWindow },
      { label: "Back up database…", click: () => void chooseDatabaseBackup() },
      { label: "Open backups folder", click: () => void openBackupsFolder() },
      { type: "separator" },
      { label: "Quit", click: () => void requestFullQuit() },
    ]));
    item.on("double-click", showMainWindow);
    return item;
  }

  async function chooseDatabaseBackup({ initiallyAuthorized = false } = {}) {
    if (!initiallyAuthorized && !await requireDesktopAdministrator()) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const selection = owner
      ? await dialog.showSaveDialog(owner, {
        title: "Back up Millplan database",
        defaultPath: path.join(paths.databaseBackupDir, `millplan-database-${stamp}.dump`),
        filters: [{ name: "PostgreSQL database backup", extensions: ["dump"] }],
      })
      : await dialog.showSaveDialog({
        title: "Back up Millplan database",
        defaultPath: path.join(paths.databaseBackupDir, `millplan-database-${stamp}.dump`),
        filters: [{ name: "PostgreSQL database backup", extensions: ["dump"] }],
      });
    if (selection.canceled || !selection.filePath) return;
    backupQueue = backupQueue
      .catch(() => undefined)
      .then(async () => { if (await requireDesktopAdministrator()) return performBackup(selection.filePath); throw new Error('Administrator sign-in is required.'); })
      .then(() => notifyUser("Database backup complete", `Saved to ${selection.filePath}`))
      .catch(error => notifyUser("Database backup failed", publicMessage(error), true));
    await backupQueue;
  }

  async function requireDesktopAdministrator(action = "access desktop administration features") {
    if (await isDesktopAdministrator()) return true;
    showMainWindow();
    await showDesktopMessageBox({
      type: 'info',
      title: 'Administrator sign-in required',
      message: `Sign in to Millplan as an administrator to ${action}.`,
      buttons: ['OK'],
    });
    return false;
  }

  async function isDesktopAdministrator() {
    try {
      const origin = `http://127.0.0.1:${config.httpPort}`;
      const cookies = await session.defaultSession.cookies.get({ url: origin, name: 'millplan_session' });
      const response = await fetch(origin + '/api/auth/session', {
        headers: { Cookie: cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ') },
        signal: AbortSignal.timeout(5_000),
      });
      const { user } = await response.json();
      return Boolean(response.ok && user?.active && user.role === 'admin' && !user.mustChangePassword);
    } catch {
      return false;
    }
  }

  async function openBackupsFolder({ initiallyAuthorized = false } = {}) {
    if (initiallyAuthorized || await requireDesktopAdministrator()) await shell.openPath(path.join(paths.dataRoot, 'backups'));
  }

  async function openLogsFolder({ initiallyAuthorized = false } = {}) {
    if (initiallyAuthorized || await requireDesktopAdministrator()) await shell.openPath(paths.logsDir);
  }

  function registerDashboardDesktopApi(port) {
    unregisterDesktopApi();
    const dispose = registerDesktopApi({
      ipcMain,
      mainWindow,
      allowedOrigin: `http://127.0.0.1:${port}`,
      getState: refreshDesktopState,
      checkForUpdates: async () => { await updateController.check(); return refreshDesktopState(); },
      downloadUpdate: async () => { await updateController.download(); return desktopStateSnapshot(); },
      installUpdate: async () => { await updateController.install(); return desktopStateSnapshot(); },
      setCloseToTray: setCloseToTray,
      backupDatabase: async () => {
        await assertDashboardAdministrator("back up the database");
        await chooseDatabaseBackup({ initiallyAuthorized: true });
        return desktopStateSnapshot();
      },
      openBackupFolder: async () => {
        await assertDashboardAdministrator("open the backups folder");
        await openBackupsFolder({ initiallyAuthorized: true });
        return desktopStateSnapshot();
      },
      openLogsFolder: async () => {
        await assertDashboardAdministrator("open the logs folder");
        await openLogsFolder({ initiallyAuthorized: true });
        return desktopStateSnapshot();
      },
      createDesktopShortcut: async () => {
        await assertDashboardAdministrator("create a desktop shortcut");
        createDesktopShortcut({ app, shell, executablePath: process.execPath });
        return desktopStateSnapshot();
      },
      exportDiagnostics: async () => {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        await exportDiagnosticReport({
          authorize: async () => { await assertDashboardAdministrator("download a diagnostic report"); return true; },
          chooseDestination: async () => {
            const selection = await dialog.showSaveDialog(mainWindow, {
              title: "Save Millplan diagnostic report",
              defaultPath: path.join(app.getPath("downloads"), `millplan-diagnostics-${stamp}.json`),
              filters: [{ name: "JSON diagnostic report", extensions: ["json"] }],
            });
            return selection.canceled ? null : selection.filePath;
          },
          getSnapshot: async () => {
            await refreshServiceHealth();
            return {
              version: app.getVersion(),
              platform: process.platform,
              architecture: process.arch,
              packaged: app.isPackaged,
              closeToTray: config?.closeToTray !== false,
              services: serviceHealth,
              update: updateController?.getState() || { status: "disabled" },
            };
          },
          writeFile: (file, contents) => fsp.writeFile(file, contents, { encoding: "utf8", mode: 0o600 }),
        });
        return desktopStateSnapshot();
      },
      quitApp: async () => {
        await assertDashboardAdministrator("quit Millplan");
        await requestFullQuit();
      },
    });
    unregisterDesktopApi = dispose;
    mainWindow.once("closed", () => {
      if (unregisterDesktopApi !== dispose) return;
      dispose();
      unregisterDesktopApi = () => undefined;
    });
  }

  async function refreshDesktopState() {
    [canManage] = await Promise.all([isDesktopAdministrator(), refreshServiceHealth()]);
    const state = desktopStateSnapshot();
    broadcastDesktopState();
    return state;
  }

  function desktopStateSnapshot() {
    return {
      version: app.getVersion(),
      closeToTray: config?.closeToTray !== false,
      update: updateController?.getState() || { status: "disabled" },
      services: { ...serviceHealth },
      ...(typeof canManage === "boolean" ? { canManage } : {}),
    };
  }

  function broadcastDesktopState() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send(IPC_CHANNELS.stateChanged, desktopStateSnapshot());
  }

  async function authorizeUpdateAction() {
    canManage = await isDesktopAdministrator();
    broadcastDesktopState();
    return canManage;
  }

  async function refreshServiceHealth() {
    const checkedAt = new Date().toISOString();
    if (!server || backendCrashHandled || quitting) {
      serviceHealth = { application: "running", backend: "unavailable", database: databaseRunning ? "unknown" : "unavailable", checkedAt };
      return serviceHealth;
    }
    try {
      const response = await fetch(`http://127.0.0.1:${config.httpPort}/api/health`, { signal: AbortSignal.timeout(3_000) });
      serviceHealth = response.ok
        ? { application: "running", backend: "running", database: "running", checkedAt }
        : { application: "running", backend: "running", database: "unavailable", checkedAt };
    } catch {
      serviceHealth = { application: "running", backend: "unavailable", database: databaseRunning ? "unknown" : "unavailable", checkedAt };
    }
    return serviceHealth;
  }

  async function assertDashboardAdministrator(action) {
    canManage = await isDesktopAdministrator();
    broadcastDesktopState();
    if (!canManage) throw new Error(`Administrator sign-in is required to ${action}.`);
  }

  async function setCloseToTray(value) {
    await assertDashboardAdministrator("change close-to-tray settings");
    const nextConfig = { ...config, closeToTray: value };
    await runtime.writeDesktopConfig(paths, nextConfig);
    config = nextConfig;
    broadcastDesktopState();
    return desktopStateSnapshot();
  }

  async function requestFullQuit() {
    if (quitting) return;
    quitting = true;
    tray?.destroy();
    tray = undefined;
    startupWindow?.hide();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    await backupQueue.catch(() => undefined);
    await shutdownRuntime();
    shutdownFinished = true;
    app.quit();
  }

  async function prepareUpdateInstall() {
    if (quitting) return false;
    quitting = true;
    tray?.destroy();
    tray = undefined;
    startupWindow?.hide();
    mainWindow?.hide();
    const prepared = await prepareUpdateInstallLifecycle({
      waitForBackup: () => backupQueue.catch(() => undefined),
      shutdownRuntime,
      handleUnsafeState: handleUnsafeUpdateCleanup,
    });
    if (prepared.ready) shutdownFinished = true;
    return prepared;
  }

  async function handleUnsafeUpdateCleanup(serviceState) {
    const choice = await showDesktopMessageBox({
      type: "error",
      title: "Update installation stopped",
      message: "Millplan could not safely stop all local services.",
      detail: `The update was not started.\n\nBackend: ${serviceState.backend}\nDatabase: ${serviceState.database}\n\nMillplan must close because its workspace is no longer fully operational. Restart it after closing; the existing private database will be reused.`,
      buttons: ["Retry cleanup", "Close Millplan"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (choice.response === 0) {
      const retried = await shutdownRuntime();
      if (!retried.ok) await showDesktopMessageBox({
        type: "error",
        title: "Cleanup is still incomplete",
        message: "Millplan still could not confirm that all local services stopped.",
        detail: `Backend: ${retried.backend}\nDatabase: ${retried.database}\n\nThe update remains cancelled. Close Millplan, then restart it before trying again.`,
        buttons: ["Close Millplan"],
        noLink: true,
      });
    }
    shutdownFinished = true;
    app.quit();
  }

  async function handleUpdateInstallError() {
    if (!quitting) return;
    await showDesktopMessageBox({
      type: "error",
      title: "Update could not start",
      message: "Millplan stopped its local services, but Windows could not start the update installer.",
      detail: "Millplan will close without installing the update. Restart it and try again.",
      buttons: ["Close Millplan"],
      noLink: true,
    });
    shutdownFinished = true;
    app.quit();
  }

  function shutdownRuntime(options = {}) {
    const operation = shutdownRuntimeTail.then(() => shutdownRuntimeOnce(options));
    shutdownRuntimeTail = operation.catch(() => ({ ok: false, backend: "unknown", database: "unknown" }));
    return operation;
  }

  async function shutdownRuntimeOnce({ stopAdopted = true } = {}) {
    let failure;
    let backendExited = true;
    let databaseState = databaseRunning ? "running" : "stopped";
    if (server) {
      try {
        await server.shutdown();
        server = undefined;
      } catch (error) {
        backendExited = false;
        failure = error;
      }
    }
    if (backendExited && databaseRunning && config && password && (stopAdopted || database?.started)) {
      try {
        await runtime.stopDatabase(paths, config, password);
        databaseRunning = false;
        databaseState = "stopped";
      } catch (error) {
        databaseState = "unknown";
        failure ||= error;
      }
    }
    if (backendExited) database = undefined;
    if (failure) await logError("Desktop shutdown was incomplete", failure);
    return {
      ok: backendExited && !failure,
      backend: backendExited ? "stopped" : "unknown",
      database: databaseState,
    };
  }

  function setUpdateProgress(progress) {
    if (!progress) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(-1);
      tray?.setToolTip("Millplan");
      return;
    }
    const percent = Math.round(progress.percent || 0);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setProgressBar(percent / 100);
    tray?.setToolTip(`Millplan — downloading update ${percent}%`);
  }

  function showDesktopMessageBox(options) {
    const owner = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() ? mainWindow : undefined;
    return owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options);
  }

  function createMainWindow(port) {
    const allowedOrigin = `http://127.0.0.1:${port}`;
    const window = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1040,
      minHeight: 700,
      show: false,
      title: "Millplan",
      icon: path.join(__dirname, "assets", "icon.ico"),
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        preload: path.join(__dirname, "preload.cjs"),
      },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      try { if (new URL(url).origin !== allowedOrigin) event.preventDefault(); }
      catch { event.preventDefault(); }
    });
    window.webContents.on("will-attach-webview", event => event.preventDefault());
    window.on("close", async event => {
      if (quitting) return;
      if (config.closeToTray === false) {
        window.once("closed", () => { void requestFullQuit(); });
        return;
      }
      event.preventDefault();
      window.hide();
      if (config.closeToTrayExplained) return;
      config.closeToTrayExplained = true;
      await runtime.writeDesktopConfig(paths, config).catch(error => logError("Could not save tray preference", error));
      await dialog.showMessageBox({
        type: "info",
        title: "Millplan is still running",
        message: "Millplan was minimized to the notification area.",
        detail: "Its local services and any active tunnel remain available. Use Quit from the tray menu to stop Millplan completely.",
        buttons: ["OK"],
        noLink: true,
      });
    });
    return window;
  }
}

function configureSessionSecurity() {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.on("will-download", (_event, item) => {
    item.pause();
    const filename = path.basename(item.getFilename());
    void dialog.showSaveDialog({
      title: "Save Millplan export",
      defaultPath: path.join(app.getPath("downloads"), filename),
    }).then(selection => {
      if (selection.canceled || !selection.filePath) {
        item.cancel();
        return;
      }
      item.setSavePath(selection.filePath);
      item.once("done", (_downloadEvent, state) => {
        if (state === "completed") notifyUser("Export saved", `Saved to ${selection.filePath}`);
        else if (state !== "cancelled") notifyUser("Export failed", `The export ended with status: ${state}.`, true);
      });
      item.resume();
    }).catch(error => {
      item.cancel();
      notifyUser("Export failed", publicMessage(error), true);
    });
  });
}

function notifyUser(title, body, error = false) {
  if (Notification.isSupported()) {
    new Notification({ title, body }).show();
  } else if (error) {
    dialog.showErrorBox(title, body);
  }
}

function createStartupWindow() {
  const window = new BrowserWindow({
    width: 460, height: 250, resizable: false, maximizable: false, minimizable: false,
    show: true, frame: false, alwaysOnTop: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Starting Millplan</title><style>body{margin:0;background:#f6f4ed;color:#17352c;font:16px system-ui;display:grid;place-items:center;height:100vh}main{text-align:center}h1{font-size:27px;margin:0 0 12px}p{color:#557269;margin:0}.dot{margin:24px auto 0;width:34px;height:34px;border:4px solid #d8e1dc;border-top-color:#26745d;border-radius:50%;animation:s 1s linear infinite}@keyframes s{to{transform:rotate(360deg)}}</style><main><h1>Millplan</h1><p>Starting local database and workspace…</p><div class="dot"></div></main>`;
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return window;
}

function buildServerEnvironment(config, password) {
  return {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(config.httpPort),
    PUBLIC_PORT: String(config.httpPort),
    DATABASE_URL: `postgresql://${encodeURIComponent(config.database.user)}:${encodeURIComponent(password)}@127.0.0.1:${config.postgresPort}/${encodeURIComponent(config.database.name)}`,
    DIST_DIR: paths.uiDir,
    MIGRATIONS_DIR: path.join(paths.serverDir, "migrations"),
    ALLOWED_ORIGINS: config.allowedOrigins.join(","),
    AUTOMATIC_BACKUP_ENABLED: "true",
    AUTOMATIC_BACKUP_DIR: paths.automaticBackupDir,
    AUTOMATIC_BACKUP_INTERVAL_HOURS: process.env.AUTOMATIC_BACKUP_INTERVAL_HOURS || "24",
    AUTOMATIC_BACKUP_RETENTION_COUNT: process.env.AUTOMATIC_BACKUP_RETENTION_COUNT || "14",
    MILLPLAN_SERVER_ENTRY: path.join(paths.serverDir, "index.cjs"),
  };
}

async function logError(context, error) {
  const message = `[${new Date().toISOString()}] ${context}: ${publicMessage(error)}\n`;
  await fsp.mkdir(paths.logsDir, { recursive: true }).catch(() => undefined);
  await fsp.appendFile(paths.logFile, message, "utf8").catch(() => undefined);
}

async function logBackendOutput({ stream, text }) {
  const message = `[${new Date().toISOString()}] Backend ${stream}: ${redactSensitive(text, currentPassword ? [currentPassword] : []).replace(/[\r\n]+/g, " ")}\n`;
  await fsp.mkdir(paths.logsDir, { recursive: true }).catch(() => undefined);
  await fsp.appendFile(paths.logFile, message, "utf8").catch(() => undefined);
}

function publicMessage(error) {
  return redactSensitive(error instanceof Error ? error.message : error, currentPassword ? [currentPassword] : []).slice(0, 2_000);
}

module.exports = { startDesktop };
