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

function fixture({ updater = new FakeUpdater(), responses = [], authorize = async () => true, prepareInstall = async () => true } = {}) {
  const dialogs = [];
  const progress = [];
  const authorization = [];
  const controller = createUpdateController({
    updater,
    currentVersion: "0.5.0",
    installDirectory: "C:\\Custom Millplan",
    showMessageBox: async options => {
      dialogs.push(options);
      return { response: responses.shift() ?? 0 };
    },
    authorize: async action => { authorization.push(action); return authorize(action); },
    prepareInstall,
    onProgress: value => progress.push(value),
    logError: async () => undefined,
  });
  return { updater, controller, dialogs, progress, authorization };
}

test("new version uses the pinned public GitHub feed and downloads only after confirmation", async () => {
  const run = fixture({ responses: [0, 1] });
  const result = await run.controller.check({ manual: true });
  assert.deepEqual(run.updater.feed, GITHUB_FEED);
  assert.equal(run.updater.autoDownload, false);
  assert.equal(run.updater.autoInstallOnAppQuit, false);
  assert.equal(run.updater.disableWebInstaller, true);
  assert.equal(run.updater.installDirectory, "C:\\Custom Millplan");
  assert.deepEqual(run.authorization, ["download"]);
  assert.equal(run.updater.downloads.length, 1);
  assert.equal(run.updater.installs.length, 0);
  assert.equal(result.status, "downloaded");
  assert.match(run.dialogs[0].detail, /Installed version: 0\.5\.0/);
  assert.match(run.dialogs[0].detail, /Safer desktop updates/);
  assert.equal(run.progress[0].percent, 52.4);
  assert.equal(run.progress.at(-1), null);
});

test("no-change and offline checks are non-fatal and explain manual results", async () => {
  const current = fixture({ updater: new FakeUpdater({ isUpdateAvailable: false, updateInfo: { version: "0.5.0" } }) });
  assert.equal((await current.controller.check({ manual: true })).status, "current");
  assert.match(current.dialogs[0].message, /0\.5\.0/);

  const offline = fixture({ updater: new FakeUpdater(new Error("network unavailable")) });
  assert.equal((await offline.controller.check({ manual: true })).status, "error");
  assert.match(offline.dialogs[0].detail, /continue to be used offline/);

  const startupOffline = fixture({ updater: new FakeUpdater(new Error("network unavailable")) });
  assert.equal((await startupOffline.controller.check()).status, "error");
  assert.deepEqual(startupOffline.dialogs, []);
});

test("declining an update performs no privileged or download action", async () => {
  const run = fixture({ responses: [1] });
  assert.equal((await run.controller.check()).status, "declined");
  assert.deepEqual(run.authorization, []);
  assert.deepEqual(run.updater.downloads, []);
});

test("a current Millplan administrator is required before downloading", async () => {
  const run = fixture({ responses: [0], authorize: async () => false });
  assert.equal((await run.controller.check({ manual: true })).status, "unauthorized");
  assert.deepEqual(run.authorization, ["download"]);
  assert.deepEqual(run.updater.downloads, []);
});

test("administrator access is revalidated before installing a downloaded update", async () => {
  let checks = 0;
  let prepared = false;
  const run = fixture({
    responses: [0, 0],
    authorize: async () => ++checks === 1,
    prepareInstall: async () => { prepared = true; return true; },
  });
  assert.equal((await run.controller.check()).status, "unauthorized");
  assert.deepEqual(run.authorization, ["download", "install"]);
  assert.equal(prepared, false);
  assert.deepEqual(run.updater.installs, []);
});

test("failed serialized service cleanup aborts installation", async () => {
  const run = fixture({ responses: [0, 0], prepareInstall: async () => false });
  assert.equal((await run.controller.check()).status, "cleanup-failed");
  assert.deepEqual(run.authorization, ["download", "install"]);
  assert.deepEqual(run.updater.installs, []);
  assert.match(run.dialogs.at(-1).message, /could not safely stop/);
});

test("confirmed cleanup hands the downloaded update to NSIS in silent update mode", async () => {
  const lifecycle = [];
  const run = fixture({
    responses: [0, 0],
    prepareInstall: async () => { lifecycle.push("backup-backend-postgres-stopped"); return true; },
  });
  assert.equal((await run.controller.check()).status, "installing");
  assert.deepEqual(lifecycle, ["backup-backend-postgres-stopped"]);
  assert.deepEqual(run.updater.installs, [[true, true]]);
});
