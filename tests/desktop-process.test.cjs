const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const { startBackend } = require("../desktop/backend-process.cjs");
const { redactSensitive } = require("../desktop/startup-log.cjs");

const token = "A".repeat(43);

class FakeChild extends EventEmitter {
  constructor({ exitOnShutdown = true, exitOnKill = true } = {}) {
    super();
    this.pid = 123;
    this.connected = true;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.exitOnShutdown = exitOnShutdown;
    this.exitOnKill = exitOnKill;
    this.sent = [];
    this.killedWith = [];
  }
  send(message) {
    this.sent.push(message);
    if (message.type === "shutdown" && this.exitOnShutdown) queueMicrotask(() => this.emit("exit", 0, null));
  }
  kill(signal) {
    this.killedWith.push(signal);
    if (this.exitOnKill) queueMicrotask(() => this.emit("exit", null, signal));
  }
}

function fakeStart(child, overrides = {}) {
  let invocation;
  const backend = startBackend({
    launcher: path.resolve(__dirname, "../desktop/backend.cjs"),
    expectedPort: 8080,
    env: { SENTINEL: "kept" },
    spawnImpl(command, args, options) { invocation = { command, args, options }; return child; },
    startupTimeoutMs: 50,
    shutdownGraceMs: 10,
    shutdownBoundMs: 30,
    ...overrides,
  });
  return { backend, get invocation() { return invocation; } };
}

test("backend is spawned as a supervised Node child and releases its setup token once", async () => {
  const child = new FakeChild();
  const run = fakeStart(child);
  assert.equal(run.invocation.command, process.execPath);
  assert.deepEqual(run.invocation.options.stdio, ["ignore", "pipe", "pipe", "ipc"]);
  assert.equal(run.invocation.options.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(run.invocation.options.env.SENTINEL, "kept");
  child.emit("message", { type: "ready", port: 8080, bootstrapToken: token });
  const backend = await run.backend.ready;
  assert.equal(backend.takeBootstrapToken(), token);
  assert.equal(backend.takeBootstrapToken(), undefined);
  await backend.shutdown();
  assert.deepEqual(child.sent, [{ type: "shutdown" }]);
});

test("invalid ready data is rejected only after the backend has exited", async () => {
  const child = new FakeChild();
  const run = fakeStart(child);
  child.emit("message", { type: "ready", port: 8081, bootstrapToken: "bad" });
  await assert.rejects(run.backend.ready, /invalid ready port/);
  assert.deepEqual(child.sent, [{ type: "shutdown" }]);
});

test("startup failure and timeout terminate their child before rejecting", async () => {
  const failedChild = new FakeChild();
  const failed = fakeStart(failedChild);
  failedChild.emit("message", { type: "fatal", message: "migration failed" });
  await assert.rejects(failed.backend.ready, /migration failed/);
  assert.equal(failedChild.sent.at(-1).type, "shutdown");

  const timedChild = new FakeChild();
  const timed = fakeStart(timedChild, { startupTimeoutMs: 5 });
  await assert.rejects(timed.backend.ready, /did not become ready/);
  assert.equal(timedChild.sent.at(-1).type, "shutdown");
});

test("a failed readiness promise retains the child handle when cleanup cannot confirm exit", async () => {
  const child = new FakeChild({ exitOnShutdown: false, exitOnKill: false });
  const run = fakeStart(child, { shutdownGraceMs: 2, shutdownBoundMs: 4 });
  child.emit("message", { type: "ready", port: 8081 });
  await assert.rejects(run.backend.ready, /process did not exit/);
  await assert.rejects(run.backend.shutdown(), /did not exit/);
  assert.deepEqual(child.killedWith, ["SIGKILL"]);
});

test("post-ready crash is reported once and shutdown force-kills after the grace period", async () => {
  const crashes = [];
  const crashChild = new FakeChild();
  const crashRun = fakeStart(crashChild, { onUnexpectedExit: error => crashes.push(error.message) });
  crashChild.emit("message", { type: "ready", port: 8080 });
  await crashRun.backend.ready;
  crashChild.emit("exit", 7, null);
  crashChild.emit("error", new Error("late duplicate"));
  assert.equal(crashes.length, 1);
  assert.match(crashes[0], /exit 7/);

  const stubbornChild = new FakeChild({ exitOnShutdown: false });
  const stubbornRun = fakeStart(stubbornChild);
  stubbornChild.emit("message", { type: "ready", port: 8080 });
  const stubborn = await stubbornRun.backend.ready;
  await stubborn.shutdown();
  assert.deepEqual(stubbornChild.killedWith, ["SIGKILL"]);
});

test("backend diagnostics redact database URLs, passwords, and setup tokens", () => {
  const password = "Secret-Password-For-Test";
  const diagnostic = redactSensitive(`DATABASE_URL=postgresql://millplan:${password}@127.0.0.1/db setupToken=${token} #setup=${token}`, [password]);
  assert.ok(!diagnostic.includes(password));
  assert.ok(!diagnostic.includes(token));
  assert.match(diagnostic, /postgresql:\/\/\[redacted\]@/);
});

test("backend output buffers complete lines before redacting split secrets", async () => {
  const password = "Secret-Password-For-Split-Test";
  const diagnostics = [];
  const child = new FakeChild();
  const run = fakeStart(child, {
    secrets: [password],
    onOutput: diagnostic => diagnostics.push(diagnostic.text),
  });
  child.stderr.write("postgresql://millplan:Secret-Password-");
  child.stderr.write(`For-Split-Test@127.0.0.1/db setupToken=${token.slice(0, 18)}`);
  child.stderr.write(`${token.slice(18)}\n`);
  const combined = diagnostics.join("");
  assert.ok(!combined.includes(password));
  assert.ok(!combined.includes(token));
  assert.match(combined, /postgresql:\/\/\[redacted\]@/);
  child.emit("message", { type: "ready", port: 8080 });
  await run.backend.ready;
  await run.backend.shutdown();
});

test("real launcher reports ready over IPC and closes its fixture server", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "millplan-backend-fixture-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const entry = path.join(root, "index.cjs");
  await fs.writeFile(entry, `module.exports.startServer = async () => ({ bootstrapToken: "${token}", close: async () => undefined });\n`);
  const backend = startBackend({
    launcher: path.resolve(__dirname, "../desktop/backend.cjs"),
    expectedPort: 49123,
    env: { ...process.env, PORT: "49123", MILLPLAN_SERVER_ENTRY: entry },
    startupTimeoutMs: 5_000,
    shutdownGraceMs: 1_000,
    shutdownBoundMs: 3_000,
  });
  await backend.ready;
  assert.equal(backend.port, 49123);
  assert.equal(backend.takeBootstrapToken(), token);
  await backend.shutdown();
});

test("launcher closes a server that finishes starting after shutdown was requested", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "millplan-backend-cancel-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const marker = path.join(root, "closed.txt");
  const entry = path.join(root, "index.cjs");
  await fs.writeFile(entry, `
    const fs = require("node:fs/promises");
    module.exports.startServer = async () => {
      await new Promise(resolve => setTimeout(resolve, 80));
      return { close: async () => fs.writeFile(${JSON.stringify(marker)}, "closed") };
    };
  `);
  const backend = startBackend({
    launcher: path.resolve(__dirname, "../desktop/backend.cjs"),
    expectedPort: 49124,
    env: { ...process.env, PORT: "49124", MILLPLAN_SERVER_ENTRY: entry },
    startupTimeoutMs: 20,
    shutdownGraceMs: 5_000,
    shutdownBoundMs: 6_000,
  });
  await assert.rejects(backend.ready, /did not become ready/);
  assert.equal(await fs.readFile(marker, "utf8"), "closed");
});

test("launcher exits cleanly after close even when the server fixture leaks a handle", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "millplan-backend-leak-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const entry = path.join(root, "index.cjs");
  await fs.writeFile(entry, `
    const leaked = setInterval(() => undefined, 1000);
    module.exports.startServer = async () => ({ close: async () => undefined });
  `);
  const backend = startBackend({
    launcher: path.resolve(__dirname, "../desktop/backend.cjs"),
    expectedPort: 49125,
    env: { ...process.env, PORT: "49125", MILLPLAN_SERVER_ENTRY: entry },
    startupTimeoutMs: 5_000,
    shutdownGraceMs: 1_000,
    shutdownBoundMs: 2_000,
  });
  await backend.ready;
  assert.deepEqual(await backend.shutdown(), { code: 0, signal: null });
});
