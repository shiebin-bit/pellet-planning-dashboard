const GITHUB_FEED = Object.freeze({
  provider: "github",
  owner: "shiebin-bit",
  repo: "pellet-planning-dashboard",
});

function createUpdateController(options) {
  const updater = options.updater;
  const enabled = options.enabled !== false;
  let state = { status: enabled ? "idle" : "disabled" };
  let availableResult;
  let checkPromise;
  let downloadPromise;
  let installPromise;
  const now = options.now || (() => new Date().toISOString());

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.disableWebInstaller = true;
  if (options.installDirectory) updater.installDirectory = options.installDirectory;
  updater.setFeedURL(GITHUB_FEED);
  updater.on("error", error => options.logError?.("Application update failed", error));
  updater.on("download-progress", progress => {
    const normalized = normalizeProgress(progress);
    options.onProgress?.(normalized);
    if (state.status === "downloading") setState({ ...state, percent: normalized.percent });
  });

  function getState() {
    return { ...state };
  }

  async function check() {
    if (!enabled) return getState();
    if (checkPromise) return checkPromise;
    if (downloadPromise || installPromise || ["downloading", "downloaded", "installing"].includes(state.status)) return getState();
    checkPromise = checkOnce().finally(() => { checkPromise = undefined; });
    return checkPromise;
  }

  async function checkOnce() {
    setState({ status: "checking", checkedAt: state.checkedAt });
    try {
      const result = await updater.checkForUpdates();
      if (!result?.isUpdateAvailable) {
        availableResult = undefined;
        return setState({ status: "current", checkedAt: now() });
      }
      availableResult = result;
      return setState({
        status: "available",
        version: result.updateInfo.version,
        notes: formatReleaseNotes(result.updateInfo.releaseNotes),
        checkedAt: now(),
      });
    } catch (error) {
      await options.logError?.("Application update check failed", error);
      return setState({ status: "error", checkedAt: now(), message: "Could not reach the public update feed. Millplan can continue to be used offline." });
    }
  }

  async function download() {
    if (downloadPromise) return downloadPromise;
    downloadPromise = authorizeAndDownload().finally(() => { downloadPromise = undefined; });
    return downloadPromise;
  }

  async function authorizeAndDownload() {
    if (!availableResult || state.status !== "available") {
      return setState({ ...state, message: "Check for an available update before downloading." });
    }
    try {
      if (!await options.authorize("download")) {
        return setState({ ...state, message: "Administrator sign-in is required to download application updates." });
      }
    } catch (error) {
      await options.logError?.("Application update authorization failed", error);
      return setState({ ...state, message: "Administrator authorization could not be verified. Try again." });
    }
    if (!availableResult || state.status !== "available") return getState();
    return downloadOnce();
  }

  async function downloadOnce() {
    const info = availableResult.updateInfo;
    const checkedAt = state.checkedAt;
    setState({ status: "downloading", version: info.version, notes: formatReleaseNotes(info.releaseNotes), percent: 0, checkedAt });
    options.onDownloadStarted?.(info);
    try {
      await updater.downloadUpdate(availableResult.cancellationToken);
      options.onProgress?.(null);
      return setState({ status: "downloaded", version: info.version, notes: formatReleaseNotes(info.releaseNotes), percent: 100, checkedAt });
    } catch (error) {
      options.onProgress?.(null);
      await options.logError?.("Application update download failed", error);
      return setState({ status: "error", version: info.version, checkedAt, message: "The update could not be downloaded. Check the internet connection and try again." });
    }
  }

  async function install() {
    if (installPromise) return installPromise;
    installPromise = installOnce().finally(() => { installPromise = undefined; });
    return installPromise;
  }

  async function installOnce() {
    if (state.status !== "downloaded") {
      return setState({ ...state, message: "Download an update before installing it." });
    }
    try {
      if (!await options.authorize("install")) {
        return setState({ ...state, message: "Administrator sign-in is required to install application updates." });
      }
    } catch (error) {
      await options.logError?.("Application update authorization failed", error);
      return setState({ ...state, message: "Administrator authorization could not be verified. Try again." });
    }
    if (state.status !== "downloaded") return getState();
    const downloadedState = getState();
    setState({ ...downloadedState, status: "installing", message: undefined });
    try {
      const prepared = await options.prepareInstall();
      const ready = prepared === true || prepared?.ready === true;
      if (!ready) {
        return setState({
          status: "error",
          version: downloadedState.version,
          notes: downloadedState.notes,
          message: prepared?.handled
            ? "The update was cancelled because Millplan could not confirm that its local services stopped."
            : "The update was cancelled because Millplan could not safely stop its local services.",
        });
      }
      updater.quitAndInstall(true, true);
      return getState();
    } catch (error) {
      await options.logError?.("Application update installation failed", error);
      await options.onInstallError?.(error);
      return setState({
        status: "error",
        version: downloadedState.version,
        notes: downloadedState.notes,
        message: "The update could not be installed. Restart Millplan and try again.",
      });
    }
  }

  function setState(next) {
    state = compactState(next);
    const snapshot = getState();
    options.onStateChanged?.(snapshot);
    return snapshot;
  }

  return { check, download, getState, install };
}

function compactState(value) {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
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
