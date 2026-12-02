const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { prepareUpdateInstallLifecycle } = require("../desktop/update-install.cjs");
const { createUpdateController } = require("../desktop/updater.cjs");

test("a stopped backend plus failed PostgreSQL stop closes through recovery and never hands off the update", async () => {
  const updater = new EventEmitter();
  updater.setFeedURL = () => undefined;
  updater.checkForUpdates = async () => ({
    isUpdateAvailable: true,
    updateInfo: { version: "0.5.1", releaseNotes: "Fixture" },
  });
  updater.downloadUpdate = async () => ["fixture.exe"];
  updater.quitAndInstall = (...args) => updater.installArgs = args;
  const dialogs = [0, 0];
  const unsafeStates = [];
  const controller = createUpdateController({
    updater,
    currentVersion: "0.5.0",
    showMessageBox: async () => ({ response: dialogs.shift() ?? 0 }),
    authorize: async () => true,
    logError: async () => undefined,
    prepareInstall: () => prepareUpdateInstallLifecycle({
      waitForBackup: async () => undefined,
      shutdownRuntime: async () => ({ ok: false, backend: "stopped", database: "unknown" }),
      handleUnsafeState: async state => unsafeStates.push(state),
    }),
  });

  assert.equal((await controller.check()).status, "cleanup-failed");
  assert.deepEqual(unsafeStates, [{ ok: false, backend: "stopped", database: "unknown" }]);
  assert.equal(updater.installArgs, undefined);
});
