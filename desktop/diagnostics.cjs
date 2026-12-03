const SERVICE_STATES = new Set(["running", "unavailable", "unknown"]);
const UPDATE_STATES = new Set(["idle", "checking", "current", "available", "downloading", "downloaded", "installing", "error", "disabled"]);

function createDiagnosticReport(input, now = () => new Date().toISOString()) {
  const services = input?.services || {};
  const update = input?.update || {};
  const updateStatus = UPDATE_STATES.has(update.status) ? update.status : "disabled";
  return {
    schemaVersion: 1,
    generatedAt: safeTimestamp(now()),
    application: {
      name: "Millplan",
      version: safeVersion(input?.version),
      platform: safePlatform(input?.platform),
      architecture: safeArchitecture(input?.architecture),
      packaged: input?.packaged === true,
      closeToTray: input?.closeToTray !== false,
    },
    services: {
      application: normalizeService(services.application),
      backend: normalizeService(services.backend),
      database: normalizeService(services.database),
      checkedAt: safeOptionalTimestamp(services.checkedAt),
    },
    update: {
      status: updateStatus,
      checkedAt: safeOptionalTimestamp(update.checkedAt),
      availableVersion: safeOptionalVersion(update.version),
    },
    failureClassification: classifyFailure(input?.failureClassification, services, updateStatus),
  };
}

async function exportDiagnosticReport(options) {
  if (!await options.authorize()) throw new Error("Administrator sign-in is required to download a diagnostic report.");
  const destination = await options.chooseDestination();
  if (!destination) return { saved: false };
  const report = createDiagnosticReport(await options.getSnapshot(), options.now);
  await options.writeFile(destination, JSON.stringify(report, null, 2) + "\n");
  return { saved: true };
}

function normalizeService(value) {
  return SERVICE_STATES.has(value) ? value : "unknown";
}

function classifyFailure(value, services, updateStatus) {
  const allowed = new Set(["none", "backend-unavailable", "database-unavailable", "update-unavailable", "service-status-unknown"]);
  if (allowed.has(value)) return value;
  if (services.database === "unavailable") return "database-unavailable";
  if (services.backend === "unavailable") return "backend-unavailable";
  if (updateStatus === "error") return "update-unavailable";
  if (services.backend === "unknown" || services.database === "unknown") return "service-status-unknown";
  return "none";
}

function safeVersion(value) {
  return typeof value === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(value) ? value : "unknown";
}

function safeOptionalVersion(value) {
  const version = safeVersion(value);
  return version === "unknown" ? null : version;
}

function safePlatform(value) {
  return ["win32", "linux", "darwin"].includes(value) ? value : "unknown";
}

function safeArchitecture(value) {
  return ["x64", "arm64", "ia32"].includes(value) ? value : "unknown";
}

function safeTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : new Date(0).toISOString();
}

function safeOptionalTimestamp(value) {
  const result = safeTimestamp(value);
  return result === new Date(0).toISOString() ? null : result;
}

module.exports = { createDiagnosticReport, exportDiagnosticReport };
