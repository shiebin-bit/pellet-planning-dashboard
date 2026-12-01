const path = require("node:path");
const { redactSensitive, registerSecret } = require("./startup-log.cjs");

try { registerSecret(new URL(process.env.DATABASE_URL).password); }
catch { /* Startup validation will report malformed or missing configuration safely. */ }

let running;
let startPromise;
let shutdownPromise;
let stopRequested = false;
let fatalHandled = false;

process.on("message", message => {
  if (message && message.type === "shutdown") void shutdown("parent request");
});
process.once("disconnect", () => { void shutdown("parent disconnect"); });
process.once("SIGTERM", () => { void shutdown("SIGTERM"); });
process.once("SIGINT", () => { void shutdown("SIGINT"); });
process.once("uncaughtException", error => { void fatal(error); });
process.once("unhandledRejection", error => { void fatal(error); });

startPromise = startServer();
void announceReady();

async function startServer() {
  if (typeof process.send !== "function") throw new Error("The Millplan backend requires a supervised IPC channel.");
  const entry = process.env.MILLPLAN_SERVER_ENTRY;
  if (!entry || !path.isAbsolute(entry)) throw new Error("The bundled backend entry path is invalid.");
  const serverModule = require(entry);
  if (typeof serverModule.startServer !== "function") throw new Error("The bundled backend does not expose startServer().");
  return serverModule.startServer();
}

async function announceReady() {
  try {
    running = await startPromise;
    if (stopRequested) return;
    const port = Number(process.env.PORT);
    const ready = { type: "ready", port };
    if (running.bootstrapToken !== undefined) ready.bootstrapToken = running.bootstrapToken;
    if (!process.connected) {
      stopRequested = true;
      void shutdown();
      return;
    }
    process.send(ready, error => { if (error) { stopRequested = true; void shutdown(); } });
  } catch (error) {
    if (!stopRequested) await fatal(error);
  }
}

function shutdown() {
  if (shutdownPromise) return shutdownPromise;
  stopRequested = true;
  shutdownPromise = (async () => {
    const guard = setTimeout(() => process.exit(1), 25_000);
    try {
      if (!running) running = await startPromise;
      if (running && typeof running.close === "function") await running.close();
      process.exitCode = fatalHandled ? 1 : 0;
    } catch (error) {
      if (!fatalHandled) process.stderr.write(`Backend shutdown failed: ${redactSensitive(error instanceof Error ? error.message : error)}\n`);
      process.exitCode = 1;
    } finally {
      const exitCode = process.exitCode ?? 0;
      if (process.connected) {
        await new Promise(resolve => {
          process.once("disconnect", resolve);
          process.disconnect();
        });
      }
      clearTimeout(guard);
      process.exit(exitCode);
    }
  })();
  return shutdownPromise;
}

async function fatal(error) {
  if (fatalHandled) return;
  fatalHandled = true;
  const message = redactSensitive(error instanceof Error ? error.message : error);
  try {
    if (process.connected && typeof process.send === "function") process.send({ type: "fatal", message });
  } catch { /* The parent may already be gone. */ }
  process.stderr.write(`Backend startup failed: ${message}\n`);
  process.exitCode = 1;
  await shutdown();
  process.exitCode = 1;
}
