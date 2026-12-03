// Windows-only, isolated packaged-app smoke. Never opens the normal workspace.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { _electron: electron } = require('playwright');
const runtime = require('../desktop/runtime.cjs');
const expectedManifest = require('../package.json');

async function unusedPort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function request(page, route, body) {
  return page.evaluate(async ({ route, body }) => {
    const response = await fetch(route, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  }, { route, body });
}

(async () => {
  assert.equal(process.platform, 'win32', 'Run this smoke on Windows with packaged resources.');
  const executable = path.resolve(process.env.MILLPLAN_SMOKE_EXECUTABLE
    || path.join(__dirname, '../output/installer/win-unpacked/Millplan.exe'));
  await fs.access(executable);
  const artifactRoot = path.join(path.dirname(executable), 'resources', 'app');
  const packagedManifest = JSON.parse(await fs.readFile(path.join(artifactRoot, 'package.json'), 'utf8'));
  assert.equal(packagedManifest.version, expectedManifest.version, 'Build the current artifact before running this smoke');
  assert.equal(packagedManifest.main, expectedManifest.main);
  assert.equal(await fs.access(path.join(path.dirname(artifactRoot), 'app.asar')).then(() => true, () => false), false);
  // A stale artifact without the override would risk opening the normal workspace.
  for (const name of ['bootstrap.cjs', 'runtime.cjs', 'backend.cjs', 'backend-process.cjs', 'startup-log.cjs', 'main.cjs', 'preload.cjs', 'desktop-api.cjs', 'updater.cjs', 'update-install.cjs']) {
    const shipped = await fs.readFile(path.join(artifactRoot, 'desktop', name));
    const source = await fs.readFile(path.join(__dirname, '../desktop', name));
    assert.ok(shipped.equals(source), `Rebuild the artifact: ${name} does not match the reviewed source`);
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'millplan-packaged-smoke-'));
  const config = runtime.defaultConfig();
  config.httpPort = await unusedPort();
  do { config.postgresPort = await unusedPort(); } while (config.postgresPort === config.httpPort);
  config.closeToTrayExplained = true;
  const configDir = path.join(root, 'config');
  await fs.mkdir(configDir);
  await fs.writeFile(path.join(configDir, 'desktop.json'), JSON.stringify(config));
  const origin = `http://127.0.0.1:${config.httpPort}`;
  const password = randomBytes(20).toString('base64url');
  const username = 'packaged.smoke.admin';
  const env = { ...process.env, MILLPLAN_DESKTOP_DATA_DIR: root };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  let completed = false;
  async function open() {
    app = await electron.launch({ executablePath: executable, env, timeout: 120_000 });
    const actual = await app.evaluate(({ app, Menu }) => ({
      version: app.getVersion(), electron: process.versions.electron, dataRoot: app.getPath('userData'),
      menuHidden: Menu.getApplicationMenu() === null,
    }));
    assert.equal(actual.version, expectedManifest.version);
    assert.equal(actual.electron, expectedManifest.devDependencies.electron);
    assert.equal(path.resolve(actual.dataRoot), path.resolve(root), 'Packaged app uses only the isolated workspace');
    assert.equal(actual.menuHidden, true, 'Packaged app has no File/Help menu bar');
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline) {
      const page = app.windows().find(window => window.url().startsWith(origin));
      if (page) {
        page.setDefaultTimeout(30_000);
        assert.deepEqual(await page.evaluate(() => Object.keys(window.millplanDesktop || {}).sort()), [
          'backupDatabase', 'checkForUpdates', 'createDesktopShortcut', 'downloadUpdate', 'exportDiagnostics', 'getState', 'installUpdate',
          'onStateChanged', 'openBackupFolder', 'openLogsFolder', 'quitApp', 'setCloseToTray',
        ]);
        return page;
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const { redactSensitive } = require('../desktop/startup-log.cjs');
    for (const name of ['startup.log', 'desktop.log']) {
      const diagnostic = await fs.readFile(path.join(root, 'logs', name), 'utf8').catch(() => 'Unavailable');
      console.error(`Packaged startup diagnostic (${name}):\n${redactSensitive(diagnostic).slice(-16000)}`);
    }
    throw new Error('Packaged dashboard did not open; inspect the isolated private startup logs.');
  }
  async function close() {
    if (!app) return;
    await app.close();
    app = undefined;
    assert.equal(await runtime.isPortAvailable(config.httpPort), true, 'API exited');
    assert.equal(await runtime.isPortAvailable(config.postgresPort), true, 'Owned PostgreSQL exited');
  }
  async function closeWindowAndExpectQuit(page) {
    await page.evaluate(() => window.millplanDesktop.setCloseToTray(false));
    const closed = app.waitForEvent('close');
    await app.evaluate(({ BrowserWindow }) => {
      const dashboard = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http://127.0.0.1:'));
      if (!dashboard) throw new Error('Packaged dashboard window is unavailable');
      dashboard.close();
    });
    await closed;
    app = undefined;
    assert.equal(await runtime.isPortAvailable(config.httpPort), true, 'API exited when close-to-tray was disabled');
    assert.equal(await runtime.isPortAvailable(config.postgresPort), true, 'PostgreSQL exited when close-to-tray was disabled');
  }
  try {
    let page = await open();
    await page.getByRole('heading', { name: 'Create the first administrator', exact: true }).waitFor();
    assert.equal((await request(page, '/api/workspace')).status, 401);
    await page.getByLabel('Username', { exact: true }).fill(username);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Confirm password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Create administrator', exact: true }).click();
    await page.getByRole('button', { name: 'My account', exact: true }).waitFor();
    const before = await request(page, '/api/workspace');
    assert.equal(before.status, 200);
    assert.equal(before.data.state.jobs.length, 0, 'Fresh test workspace has no company data');
    const saved = await request(page, '/api/commands', {
      expectedRevision: before.data.revision, commandId: randomUUID(),
      command: { type: 'catalog.create', input: {
        code: 'SMOKE-DEMO', description: 'Fictional packaged persistence check', defaultMode: 'bulk',
      } },
    });
    assert.equal(saved.status, 200);
    const expectedRevision = saved.data.revision;
    assert.equal((await request(page, '/api/backup')).status, 200);
    await closeWindowAndExpectQuit(page);

    page = await open();
    // A retained valid session is acceptable; otherwise the same account must sign in.
    const session = await request(page, '/api/auth/session');
    assert.equal(session.data.setupRequired, false, 'First-admin setup stays consumed after restart');
    if (!session.data.user) {
      await page.getByLabel('Username', { exact: true }).fill(username);
      await page.getByLabel('Password', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
    await page.getByRole('button', { name: 'My account', exact: true }).waitFor();
    const after = await request(page, '/api/workspace');
    assert.equal(after.status, 200);
    assert.equal(after.data.revision, expectedRevision);
    assert.ok(after.data.state.catalog.some(product => product.code === 'SMOKE-DEMO'));
    await close();
    const startup = await fs.readFile(path.join(root, 'logs', 'startup.log'), 'utf8');
    assert.ok(startup.length > 0);
    const diskConfig = await fs.readFile(path.join(configDir, 'desktop.json'), 'utf8');
    assert.ok(!diskConfig.includes(password));
    const logs = await fs.readdir(path.join(root, 'logs'));
    for (const name of logs) {
      const contents = await fs.readFile(path.join(root, 'logs', name), 'utf8');
      assert.ok(!contents.includes(password), 'Smoke account password is absent from logs');
      assert.ok(!/postgres(?:ql)?:\/\/[^\s@]+:[^\s@]+@/i.test(contents), 'No connection credential in logs');
      assert.ok(!/#setup=[A-Za-z0-9_-]{40,}/.test(contents), 'No first-admin ticket in logs');
      assert.ok(!/(?:bootstrapToken|setupToken)["']?\s*[:=]\s*["']?[A-Za-z0-9_-]{40,}/.test(contents), 'No IPC ticket in logs');
    }
    completed = true;
    console.log('PASS packaged first launch, private Admin setup, API command, backup, restart persistence and clean API/PostgreSQL shutdown');
  } finally {
    await close().catch(error => { process.exitCode = 1; console.error(error.message); });
    // Retain failed evidence; never delete a directory with a live database.
    if (completed && await runtime.isPortAvailable(config.postgresPort)) {
      const resolved = path.resolve(root);
      assert.ok(resolved.startsWith(path.join(os.tmpdir(), 'millplan-packaged-smoke-')));
      await fs.rm(resolved, { recursive: true, force: true });
    } else {
      console.error(`Isolated smoke evidence retained at ${root}`);
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
