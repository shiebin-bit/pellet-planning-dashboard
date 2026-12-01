const { spawn } = require("node:child_process");
const { redactSensitive } = require("./startup-log.cjs");

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function startBackend(options) {
  const spawnImpl = options.spawnImpl || spawn;
  const startupTimeoutMs = options.startupTimeoutMs ?? 90_000;
  const shutdownGraceMs = options.shutdownGraceMs ?? 27_000;
  const shutdownBoundMs = options.shutdownBoundMs ?? 35_000;
  const secrets = options.secrets || [];
  const child = spawnImpl(process.execPath, [options.launcher], {
    env: { ...options.env, ELECTRON_RUN_AS_NODE: "1" },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });

  let exited = false;
  let exitResult;
  let ready = false;
  let intentional = false;
  let crashReported = false;
  let backendPort;
  let bootstrapToken;
  let terminationPromise;
  let terminationExhausted = false;
  let resolveExit;
  const exitPromise = new Promise(resolve => { resolveExit = resolve; });

  const recordExit = (code, signal) => {
    if (exited) return;
    exited = true;
    exitResult = { code, signal };
    resolveExit(exitResult);
    if (ready && !intentional && !crashReported) {
      crashReported = true;
      options.onUnexpectedExit?.(new Error(`Millplan backend exited unexpectedly (${formatExit(exitResult)}).`));
    }
  };
  child.once("exit", recordExit);
  child.once("error", error => {
    if (child.pid === undefined) recordExit(null, null);
    if (ready && !intentional && !crashReported) {
      crashReported = true;
      options.onUnexpectedExit?.(new Error(`Millplan backend process error: ${redactSensitive(error.message, secrets)}`));
    }
  });
  attachOutput(child.stdout, "stdout", options.onOutput, secrets);
  attachOutput(child.stderr, "stderr", options.onOutput, secrets);

  let resolveStartup;
  let rejectStartup;
  let startupSettled = false;
  const readyPromise = new Promise((resolve, reject) => { resolveStartup = resolve; rejectStartup = reject; });
  const startupTimer = setTimeout(() => failStartup(new Error(`Millplan backend did not become ready within ${startupTimeoutMs} ms.`)), startupTimeoutMs);

  const controller = {
    ready: readyPromise,
    get port() { return backendPort; },
    takeBootstrapToken() {
      const value = bootstrapToken;
      bootstrapToken = undefined;
      return value;
    },
    async shutdown() {
      intentional = true;
      const confirmed = await terminateAndWait();
      if (!confirmed) throw new Error("Millplan backend did not exit within the 35 second shutdown bound.");
      return exitResult;
    },
  };

  child.on("message", message => {
    if (startupSettled) return;
    if (message?.type === "fatal") {
      void failStartup(new Error(`Millplan backend could not start: ${redactSensitive(message.message, secrets)}`));
      return;
    }
    if (message?.type !== "ready") return;
    try {
      validateReady(message, options.expectedPort);
    } catch (error) {
      void failStartup(error);
      return;
    }
    startupSettled = true;
    clearTimeout(startupTimer);
    ready = true;
    backendPort = message.port;
    bootstrapToken = message.bootstrapToken;
    resolveStartup(controller);
  });
  child.once("exit", (code, signal) => {
    if (!startupSettled) void failStartup(new Error(`Millplan backend exited before it was ready (${formatExit({ code, signal })}).`));
  });
  child.once("error", error => {
    if (!startupSettled) void failStartup(new Error(`Millplan backend could not be launched: ${redactSensitive(error.message, secrets)}`));
  });

  async function failStartup(error) {
    if (startupSettled) return;
    startupSettled = true;
    clearTimeout(startupTimer);
    intentional = true;
    const confirmed = await terminateAndWait();
    if (!confirmed) {
      rejectStartup(new Error(`${error.message} Its process did not exit within the 35 second cleanup bound.`));
    } else {
      rejectStartup(error);
    }
  }

  async function terminateAndWait() {
    if (exited) return true;
    if (terminationExhausted) return false;
    if (terminationPromise) return terminationPromise;
    terminationPromise = (async () => {
      try { if (child.connected) child.send({ type: "shutdown" }); } catch { /* Fall through to the force bound. */ }
      if (await waitForExit(shutdownGraceMs)) return true;
      try { child.kill("SIGKILL"); } catch { /* The final wait determines whether exit was confirmed. */ }
      const confirmed = await waitForExit(Math.max(0, shutdownBoundMs - shutdownGraceMs));
      if (!confirmed) terminationExhausted = true;
      return confirmed;
    })();
    try { return await terminationPromise; }
    finally { terminationPromise = undefined; }
  }

  function waitForExit(timeoutMs) {
    if (exited) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      exitPromise.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  return controller;
}

function validateReady(message, expectedPort) {
  if (!Number.isInteger(message.port) || message.port < 1 || message.port > 65_535 || message.port !== expectedPort) {
    throw new Error("Millplan backend reported an invalid ready port.");
  }
  if (message.bootstrapToken !== undefined && (typeof message.bootstrapToken !== "string" || !TOKEN_PATTERN.test(message.bootstrapToken))) {
    throw new Error("Millplan backend reported an invalid setup token.");
  }
}

function attachOutput(stream, name, callback, secrets) {
  if (!stream || typeof stream.on !== "function" || !callback) return;
  const maximumLineLength = 16_384;
  let buffered = "";
  let droppingLongLine = false;
  stream.setEncoding?.("utf8");
  stream.on("data", chunk => {
    let remaining = String(chunk);
    while (remaining) {
      if (droppingLongLine) {
        const newline = remaining.indexOf("\n");
        if (newline === -1) return;
        droppingLongLine = false;
        remaining = remaining.slice(newline + 1);
        continue;
      }
      const newline = remaining.indexOf("\n");
      const portion = newline === -1 ? remaining : remaining.slice(0, newline + 1);
      buffered += portion;
      remaining = newline === -1 ? "" : remaining.slice(newline + 1);
      if (buffered.length > maximumLineLength) {
        buffered = "";
        droppingLongLine = newline === -1;
        callback({ stream: name, text: `[backend ${name} line exceeded ${maximumLineLength} bytes and was omitted]\n` });
      } else if (newline !== -1) {
        callback({ stream: name, text: redactSensitive(buffered, secrets) });
        buffered = "";
      }
    }
  });
  const flush = () => {
    if (buffered && !droppingLongLine) callback({ stream: name, text: redactSensitive(buffered, secrets) });
    buffered = "";
  };
  stream.once("end", flush);
  stream.once("error", flush);
}

function formatExit(result) {
  if (result.signal) return `signal ${result.signal}`;
  return `exit ${result.code ?? "unknown"}`;
}

module.exports = { startBackend, validateReady };
