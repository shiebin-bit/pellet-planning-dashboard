const GITHUB_FEED = Object.freeze({
  provider: "github",
  owner: "shiebin-bit",
  repo: "pellet-planning-dashboard",
});

function createUpdateController(options) {
  const updater = options.updater;
  const enabled = options.enabled !== false;
  const currentVersion = options.currentVersion;
  let checkPromise;
  let downloadedInfo;

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableWebInstaller = true;
  if (options.installDirectory) updater.installDirectory = options.installDirectory;
  updater.setFeedURL(GITHUB_FEED);
  updater.on("error", error => options.logError?.("Application update failed", error));
  updater.on("download-progress", progress => options.onProgress?.(normalizeProgress(progress)));

  async function check({ manual = false } = {}) {
    if (!enabled) {
      if (manual) await show({
        type: "info",
        title: "Updates are available in installed Millplan",
        message: "Update checks run from the installed Windows application.",
        detail: `This development copy is Millplan ${currentVersion}.`,
        buttons: ["OK"],
      });
      return { status: "disabled" };
    }
    if (checkPromise) return checkPromise;
    checkPromise = checkOnce(manual).finally(() => { checkPromise = undefined; });
    return checkPromise;
  }

  async function checkOnce(manual) {
    try {
      const result = await updater.checkForUpdates();
      if (!result?.isUpdateAvailable) {
        if (manual) await show({
          type: "info",
          title: "Millplan is up to date",
          message: `Millplan ${currentVersion} is the latest available version.`,
          buttons: ["OK"],
        });
        return { status: "current" };
      }

      const info = result.updateInfo;
      const decision = await show({
        type: "info",
        title: "Millplan update available",
        message: `Millplan ${info.version} is available.`,
        detail: `Installed version: ${currentVersion}\n\nRelease notes:\n${formatReleaseNotes(info.releaseNotes)}`,
        buttons: ["Download update", "Later"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (decision.response !== 0) return { status: "declined", updateInfo: info };
      if (!await options.authorize("download")) return { status: "unauthorized", updateInfo: info };

      options.onDownloadStarted?.(info);
      await updater.downloadUpdate(result.cancellationToken);
      downloadedInfo = info;
      options.onProgress?.(null);

      const ready = await show({
        type: "info",
        title: "Millplan update ready",
        message: `Millplan ${info.version} has been downloaded.`,
        detail: `Installed version: ${currentVersion}\nDownloaded: 100%\n\nInstall now only when other users are not actively using this Millplan desktop.`,
        buttons: ["Install now", "Later"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (ready.response !== 0) return { status: "downloaded", updateInfo: info };
      return installDownloaded();
    } catch (error) {
      options.onProgress?.(null);
      await options.logError?.("Application update check failed", error);
      if (manual) await show({
        type: "warning",
        title: "Could not check for updates",
        message: "Millplan could not reach its public update feed.",
        detail: "Check the internet connection and try again. Millplan can continue to be used offline.",
        buttons: ["OK"],
      });
      return { status: "error", error };
    }
  }

  async function installDownloaded() {
    if (!downloadedInfo) return { status: "not-downloaded" };
    if (!await options.authorize("install")) return { status: "unauthorized", updateInfo: downloadedInfo };
    const prepared = await options.prepareInstall();
    const ready = prepared === true || prepared?.ready === true;
    if (!ready) {
      if (!prepared?.handled) await show({
        type: "error",
        title: "Update installation stopped",
        message: "Millplan could not safely stop its local services.",
        detail: "The update was not started. Restart Millplan, confirm that no backup is running, and try again.",
        buttons: ["OK"],
      });
      return { status: "cleanup-failed", updateInfo: downloadedInfo };
    }
    updater.quitAndInstall(true, true);
    return { status: "installing", updateInfo: downloadedInfo };
  }

  function show(message) {
    return options.showMessageBox(message);
  }

  return { check, installDownloaded };
}

function normalizeProgress(progress) {
  const percent = Number(progress?.percent);
  return {
    percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0,
    bytesPerSecond: Number(progress?.bytesPerSecond) || 0,
    transferred: Number(progress?.transferred) || 0,
    total: Number(progress?.total) || 0,
  };
}

function formatReleaseNotes(notes) {
  let text;
  if (typeof notes === "string") text = notes;
  else if (Array.isArray(notes)) text = notes.map(note => {
    if (typeof note === "string") return note;
    const version = note?.version ? `${note.version}: ` : "";
    return `${version}${note?.note || ""}`;
  }).join("\n\n");
  else text = "No release notes were provided.";
  const normalized = String(text).replace(/<[^>]+>/g, " ").replace(/\r/g, "").trim();
  return (normalized || "No release notes were provided.").slice(0, 4_000);
}

module.exports = { GITHUB_FEED, createUpdateController, formatReleaseNotes, normalizeProgress };
