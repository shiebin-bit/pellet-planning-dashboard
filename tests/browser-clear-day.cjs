// Fictional demonstration records, disposable database only.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { chromium } = require('playwright');
const { planningAction } = require('./planning-actions.cjs');
const base = process.env.BROWSER_BASE_URL;
if (!base || process.env.BROWSER_ALLOW_REPLACE !== '1' || !process.env.TEST_DATABASE_URL || !['127.0.0.1', 'localhost'].includes(new URL(base).hostname) || ['', '80', '8080'].includes(new URL(base).port)) throw Error('Use a disposable loopback browser database.');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const tomorrow = new Date(Date.parse(today + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
async function json(route) { const response = await fetch(base + route); assert.equal(response.status, 200); return response.json(); }
async function command(command) {
  const { revision } = await json('/api/workspace');
  const response = await fetch(base + '/api/commands', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ expectedRevision: revision, commandId: randomUUID(), command }) });
  const body = await response.json(); assert.equal(response.status, 200, JSON.stringify(body)); return body;
}
(async () => {
  const baseline = await json('/api/backup');
  let browser;
  try {
    await command({ type: 'workspace.resetDemo', date: today });
    await command({ type: 'job.create', input: { date: tomorrow, lineId: 'PM1', orderNo: 'QA-OTHER-DAY', productCode: 'QA-DEMO', description: 'Fictional next-day card', bin: '', mode: 'bulk', bagCount: null, quantityMt: 1, remarks: '' } });
    let before = await json('/api/workspace');
    const pending = before.state.jobs.filter(job => job.date === today && job.status === 'pending');
    const retained = before.state.jobs.filter(job => job.date !== today || job.status !== 'pending');
    assert.ok(pending.length && retained.length);
    browser = await chromium.launch({ headless: true, ...(!existsSync(chromium.executablePath()) ? { channel: 'chrome' } : {}) });
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/#/planning');
    await planningAction(page, "Delete day's planning");
    let dialog = page.getByRole('dialog', { name: "Delete day's planning?", exact: true });
    await dialog.waitFor();
    const confirm = () => dialog.getByRole('button', { name: 'Delete not-started planning', exact: true });
    assert.equal(await confirm().isDisabled(), true);
    assert.match(await dialog.innerText(), new RegExp(`${pending.length}\\s+not-started cards`));
    await dialog.getByRole('button', { name: 'Keep planning', exact: true }).click();
    assert.equal((await json('/api/workspace')).revision, before.revision);
    await page.setViewportSize({ width: 390, height: 844 });
    await planningAction(page, "Delete day's planning");
    dialog = page.getByRole('dialog', { name: "Delete day's planning?", exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
    await dialog.getByRole('checkbox').check();
    await command({ type: 'catalog.create', input: { code: 'QA-CLEAR-DEMO', description: 'Fictional concurrent change', defaultMode: 'bulk' } });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('.clear-day-confirm input')?.checked === false);
    assert.equal(await confirm().isDisabled(), true, 'A changed workspace requires confirmation again.');
    before = await json('/api/workspace');
    await dialog.getByRole('checkbox').check();
    await fs.mkdir('output/playwright/clear-day', { recursive: true });
    await page.screenshot({ path: 'output/playwright/clear-day/confirmation-mobile.png' });
    await confirm().click();
    await dialog.waitFor({ state: 'hidden' });
    const after = await json('/api/workspace');
    assert.equal(after.revision, before.revision + 1);
    for (const job of pending) assert.equal(after.state.jobs.find(row => row.id === job.id).status, 'cancelled');
    for (const job of retained) assert.deepEqual(after.state.jobs.find(row => row.id === job.id), job);
    await page.reload();
    await page.locator('.planning-more > summary').click();
    assert.equal(await page.getByRole('button', { name: "Delete day's planning", exact: true }).isDisabled(), true);
    assert.deepEqual(errors, []);
    console.log('PASS clear-day confirmation, cancel without mutation, mobile layout, selected-day-only cancellation, protected cards and persistence.');
  } finally {
    if (browser) await browser.close();
    await command({ type: 'workspace.restore', backup: baseline });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
