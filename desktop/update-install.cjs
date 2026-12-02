async function prepareUpdateInstallLifecycle(options) {
  await options.waitForBackup();
  const serviceState = await options.shutdownRuntime();
  if (isInstallCleanupComplete(serviceState)) {
    return { ready: true, handled: false, serviceState };
  }
  await options.handleUnsafeState(serviceState);
  return { ready: false, handled: true, serviceState };
}

function isInstallCleanupComplete(state) {
  return state?.ok === true && state.backend === "stopped" && state.database === "stopped";
}

module.exports = { isInstallCleanupComplete, prepareUpdateInstallLifecycle };
