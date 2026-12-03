const assert = require("node:assert/strict");
const test = require("node:test");
const { createDiagnosticReport, exportDiagnosticReport } = require("../desktop/diagnostics.cjs");

test("diagnostic report contains only allowlisted runtime metadata", () => {
  const report = createDiagnosticReport({
    version: "0.5.4",
    platform: "win32",
    architecture: "x64",
    packaged: true,
    closeToTray: true,
    services: { application: "running", backend: "running", database: "running", checkedAt: "2026-12-03T07:59:00Z" },
    update: { status: "current", checkedAt: "2026-12-03T08:00:00Z", version: "0.5.4" },
    username: "sensitive-user",
    databaseUrl: "postgresql://user:secret@localhost/millplan",
    logs: ["company order 123"],
  }, () => "2026-12-03T08:01:00Z");
  assert.deepEqual(report, {
    schemaVersion: 1,
    generatedAt: "2026-12-03T08:01:00.000Z",
    application: { name: "Millplan", version: "0.5.4", platform: "win32", architecture: "x64", packaged: true, closeToTray: true },
    services: { application: "running", backend: "running", database: "running", checkedAt: "2026-12-03T07:59:00.000Z" },
    update: { status: "current", checkedAt: "2026-12-03T08:00:00.000Z", availableVersion: "0.5.4" },
    failureClassification: "none",
  });
  const serialized = JSON.stringify(report);
  for (const forbidden of ["sensitive-user", "secret", "postgresql", "company order", "databaseUrl", "logs"]) assert.ok(!serialized.includes(forbidden));
});

test("diagnostic report reduces invalid or attacker-controlled values to fixed classifications", () => {
  const report = createDiagnosticReport({
    version: "0.5.4 C:\\Users\\Person",
    platform: "win32; token=secret",
    architecture: "x64/path",
    services: { application: "running", backend: "C:\\private\\log", database: "unavailable", checkedAt: "not-a-date" },
    update: { status: "network error: token", checkedAt: "bad", version: "../../../secret" },
    failureClassification: "postgresql://user:secret@host/db",
  }, () => "2026-12-03T08:01:00Z");
  assert.equal(report.application.version, "unknown");
  assert.equal(report.application.platform, "unknown");
  assert.equal(report.application.architecture, "unknown");
  assert.equal(report.services.backend, "unknown");
  assert.equal(report.services.database, "unavailable");
  assert.equal(report.update.status, "disabled");
  assert.equal(report.update.availableVersion, null);
  assert.equal(report.failureClassification, "database-unavailable");
  assert.equal(JSON.stringify(report).includes("secret"), false);
});

test("diagnostic export authorizes before opening a destination or writing", async () => {
  const calls = [];
  await assert.rejects(exportDiagnosticReport({
    authorize: async () => false,
    chooseDestination: async () => { calls.push("choose"); return "never.json"; },
    getSnapshot: async () => { calls.push("snapshot"); return {}; },
    writeFile: async () => calls.push("write"),
  }), /Administrator sign-in/);
  assert.deepEqual(calls, []);

  const output = [];
  assert.deepEqual(await exportDiagnosticReport({
    authorize: async () => true,
    chooseDestination: async () => "diagnostics.json",
    getSnapshot: async () => ({ version: "0.5.4", platform: "win32", architecture: "x64", services: { application: "running", backend: "running", database: "running" }, update: { status: "idle" } }),
    writeFile: async (file, contents) => output.push({ file, contents }),
    now: () => "2026-12-03T08:01:00Z",
  }), { saved: true });
  assert.equal(output[0].file, "diagnostics.json");
  assert.equal(JSON.parse(output[0].contents).application.version, "0.5.4");
});
