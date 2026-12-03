const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { GITHUB_FEED, createUpdateController } = require("../desktop/updater.cjs");

const updateInfo = {
  version: "0.5.1",
  releaseNotes: "Safer desktop updates.",
  files: [{ url: "Millplan-Setup-0.5.1.exe", sha512: "fictional-sha512" }],
};

class FakeUpdater extends EventEmitter {
  constructor(result = { isUpdateAvailable: true, updateInfo, cancellationToken: { test: true } }) {
    super();
    this.result = result;
    this.downloads = [];
    this.installs = [];
  }
  setFeedURL(feed) { this.feed = feed; }
  async checkForUpdates() {
    if (this.result instanceof Error) {
      this.emit("error", this.result);
      throw this.result;
    }
    return this.result;
  }
  async downloadUpdate(token) {
    this.downloads.push(token);
    this.emit("download-progress", { percent: 52.4, bytesPerSecond: 2048, transferred: 52, total: 100 });
    return ["fictional-installer.exe"];
  }
  quitAndInstall(...args) { this.installs.push(args); }
}

function fixture({ updater = new FakeUpdater(), authorize = async () => true, prepareInstall = async () => true, onInstallError, enabled = true } = {}) {
  const progress = [];
  const authorization = [];
  const states = [];
  const controller = createUpdateController({
    updater,
    enabled,
    currentVersion: "0.5.0",
    installDirectory: "C:\\Custom Millplan",
    authorize: async action => { authorization.push(action); return authorize(action); },
    prepareInstall,
    onProgress: value => progress.push(value),
    onStateChanged: value => states.push(value),
    onInstallError,
    logError: async () => undefined,
    now: () => "2026-12-03T08:00:00.000Z",
  });
  return { updater, controller, progress, authorization, states };
}

test("check reports a new version without downloading or prompting", async () => {
  const run = fixture();
  assert.deepEqual(await run.controller.check(), {
    status: "available",
    version: "0.5.1",
    notes: "Safer desktop updates.",
    checkedAt: "2026-12-03T08:00:00.000Z",
  });
  assert.deepEqual(run.updater.feed, GITHUB_FEED);
  assert.equal(run.updater.autoDownload, false);
  assert.equal(run.updater.autoInstallOnAppQuit, false);
  assert.equal(run.updater.disableWebInstaller, true);
  assert.equal(run.updater.installDirectory, "C:\\Custom Millplan");
  assert.deepEqual(run.authorization, []);
  assert.deepEqual(run.updater.downloads, []);
  assert.deepEqual(run.states.map(state => state.status), ["checking", "available"]);
});

test("no-change, offline, and disabled checks produce plain UI state", async () => {
  const current = fixture({ updater: new FakeUpdater({ isUpdateAvailable: false, updateInfo: { version: "0.5.0" } }) });
  assert.deepEqual(await current.controller.check(), { status: "current", checkedAt: "2026-12-03T08:00:00.000Z" });

  const offline = fixture({ updater: new FakeUpdater(new Error("network unavailable")) });
  const failed = await offline.controller.check();
  assert.equal(failed.status, "error");
  assert.equal(failed.checkedAt, "2026-12-03T08:00:00.000Z");
  assert.match(failed.message, /continue to be used offline/);

  const disabled = fixture({ enabled: false });
  assert.deepEqual(await disabled.controller.check(), { status: "disabled" });
});

test("download requires a current administrator and publishes progress", async () => {
  const denied = fixture({ authorize: async () => false });
  await denied.controller.check();
  const deniedState = await denied.controller.download();
  assert.equal(deniedState.status, "available");
  assert.match(deniedState.message, /Administrator sign-in/);
  assert.deepEqual(denied.updater.downloads, []);

  const run = fixture();
  await run.controller.check();
  const downloaded = await run.controller.download();
  assert.equal(downloaded.status, "downloaded");
  assert.equal(downloaded.percent, 100);
  assert.deepEqual(run.authorization, ["download"]);
  assert.equal(run.progress[0].percent, 52.4);
  assert.equal(run.progress.at(-1), null);
});

test("install revalidates admin, aborts failed cleanup, and silently hands off only after success", async () => {
  let checks = 0;
  const denied = fixture({ authorize: async () => ++checks === 1 });
  await denied.controller.check();
  await denied.controller.download();
  const deniedState = await denied.controller.install();
  assert.equal(deniedState.status, "downloaded");
  assert.match(deniedState.message, /Administrator sign-in/);
  assert.deepEqual(denied.updater.installs, []);

  const aborted = fixture({ prepareInstall: async () => false });
  await aborted.controller.check();
  await aborted.controller.download();
  assert.equal((await aborted.controller.install()).status, "error");
  assert.deepEqual(aborted.updater.installs, []);

  const run = fixture();
  await run.controller.check();
  await run.controller.download();
  assert.equal((await run.controller.install()).status, "installing");
  assert.deepEqual(run.authorization, ["download", "install"]);
  assert.deepEqual(run.updater.installs, [[true, true]]);
});

test("downloaded state survives rechecks and update mutations are serialized across concurrent IPC calls", async () => {
  let releaseDownloadAuth;
  let downloadAuthCalls = 0;
  const downloadGate = new Promise(resolve => { releaseDownloadAuth = resolve; });
  const run = fixture({ authorize: async action => {
    if (action === "download") { downloadAuthCalls += 1; await downloadGate; }
    return true;
  } });
  await run.controller.check();
  const firstDownload = run.controller.download();
  const secondDownload = run.controller.download();
  releaseDownloadAuth();
  await Promise.all([firstDownload, secondDownload]);
  assert.equal(downloadAuthCalls, 1);
  assert.equal(run.updater.downloads.length, 1);
  assert.equal((await run.controller.check()).status, "downloaded");

  let releaseCleanup;
  let cleanupCalls = 0;
  const cleanupGate = new Promise(resolve => { releaseCleanup = resolve; });
  const installing = fixture({ prepareInstall: async () => { cleanupCalls += 1; await cleanupGate; return true; } });
  await installing.controller.check();
  await installing.controller.download();
  const firstInstall = installing.controller.install();
  const secondInstall = installing.controller.install();
  releaseCleanup();
  await Promise.all([firstInstall, secondInstall]);
  assert.equal(cleanupCalls, 1);
  assert.deepEqual(installing.updater.installs, [[true, true]]);
});

test("installer handoff exceptions publish an error and invoke safe main-process recovery", async () => {
  const updater = new FakeUpdater();
  updater.quitAndInstall = () => { throw new Error("installer launch failed"); };
  const failures = [];
  const run = fixture({ updater, onInstallError: async error => failures.push(error.message) });
  await run.controller.check();
  await run.controller.download();
  const failed = await run.controller.install();
  assert.equal(failed.status, "error");
  assert.deepEqual(failures, ["installer launch failed"]);
});
