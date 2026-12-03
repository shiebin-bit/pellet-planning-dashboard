// Renderer UI only: fixed bridge fixture; desktop IPC authorization has separate coverage.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { chromium } = require('playwright');
const base = process.env.BROWSER_BASE_URL;

(async () => {
  const browser = await chromium.launch({ headless: true, ...(!existsSync(chromium.executablePath()) ? { channel: 'msedge' } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      let state = { version: '0.5.1', closeToTray: true, canManage: true, services: { application: 'running', backend: 'running', database: 'running', checkedAt: '2026-12-03T08:00:00Z' }, update: { status: 'idle' } };
      const listeners = new Set(); window.desktopFixtureActions = [];
      const emit = () => { for (const listener of listeners) listener(structuredClone(state)); };
      const action = name => async () => { window.desktopFixtureActions.push(name); };
      window.millplanDesktop = {
        getState: async () => structuredClone(state),
        onStateChanged: listener => { listeners.add(listener); return () => listeners.delete(listener); },
        checkForUpdates: async () => { state.update = { status: 'available', version: '0.5.2', notes: 'A fictional release for interface verification.' }; emit(); },
        downloadUpdate: async () => { state.update = { ...state.update, status: 'downloading', percent: 42 }; emit(); await new Promise(resolve => setTimeout(resolve, 500)); state.update.status = 'downloaded'; emit(); },
        installUpdate: action('install'), quitApp: action('quit'), backupDatabase: action('backup'), openBackupFolder: action('backups'), openLogsFolder: action('logs'), createDesktopShortcut: action('shortcut'), exportDiagnostics: action('diagnostics'),
        setCloseToTray: async enabled => { state.closeToTray = enabled; emit(); },
      };
    });
    await page.goto(base);
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'Desktop', exact: true }).click();
    await page.getByText('Millplan 0.5.1', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Refresh service status', exact: true }).click();
    await page.getByText('Running', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'Check for updates', exact: true }).click();
    await page.getByText('Update available', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Download update', exact: true }).click();
    await page.getByRole('progressbar', { name: 'Update download progress' }).waitFor();
    await page.getByRole('button', { name: 'Install and restart', exact: true }).click();
    const confirmation = page.getByRole('region', { name: 'Confirm update installation' });
    await confirmation.waitFor();
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.desktopFixtureActions), []);
    await page.getByLabel('Keep running in the system tray', { exact: true }).uncheck();
    await page.getByText('Window preference saved on this computer.', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Keep running in the system tray', { exact: true }).isChecked(), false);
    await page.getByRole('button', { name: 'Open logs folder', exact: true }).click();
    await page.getByRole('button', { name: 'Create desktop shortcut', exact: true }).click();
    await page.getByText('Desktop shortcut is ready.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Download diagnostic report', exact: true }).click();
    await page.getByRole('button', { name: 'Quit Millplan', exact: true }).click();
    await page.getByRole('region', { name: 'Confirm application shutdown' }).getByRole('button', { name: 'Cancel', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.desktopFixtureActions), ['logs', 'shortcut', 'diagnostics']);
    await fs.mkdir('output/playwright/desktop-settings', { recursive: true });
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: 'output/playwright/desktop-settings/desktop.png' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
    await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 1);
    await page.screenshot({ path: 'output/playwright/desktop-settings/mobile.png' });
    assert.deepEqual(errors, []);
    console.log('PASS integrated desktop settings: update states/progress, explicit install/quit cancellation, immediate tray preference, local tools and responsive layout.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
