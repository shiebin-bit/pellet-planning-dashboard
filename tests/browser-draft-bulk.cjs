// Fictional fixtures only; refuses production 8080 and restores the disposable workspace.
const { chromium } = require('playwright');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');

const base = process.env.BROWSER_BASE_URL;
if (!base || process.env.BROWSER_ALLOW_REPLACE !== '1' || !['127.0.0.1', 'localhost'].includes(new URL(base).hostname) || ['8080', '80', ''].includes(new URL(base).port)) {
  throw Error('Use an explicitly disposable loopback server, never production, with BROWSER_ALLOW_REPLACE=1.');
}
const output = 'output/playwright/draft-bulk';
const draftKey = 'millplan.planning-draft.v1';
const addDays = (date, count) => new Date(Date.parse(date + 'T12:00:00Z') + count * 86400000).toISOString().slice(0, 10);
const digest = value => createHash('sha256').update(value).digest('hex');
async function json(route) {
  const response = await fetch(base + route), data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data)); return data;
}
async function command(command) {
  const { revision } = await json('/api/workspace');
  const response = await fetch(base + '/api/commands', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ commandId: randomUUID(), expectedRevision: revision, command }) });
  const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;
}
async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw Error('Timed out waiting for draft bulk editing state.');
}
async function fits(locator) {
  assert.ok(await locator.evaluate(element => { const box = element.getBoundingClientRect(); return box.left >= -1 && box.top >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1; }), 'Dialog/footer fits the viewport');
}

(async () => {
  await fs.mkdir(output, { recursive: true });
  const original = await json('/api/backup');
  const context = await json('/api/data/import-context');
  const tomorrow = context.targetIssueDate, nextDay = addDays(tomorrow, 1);
  let browser, page;
  try {
    const clean = { ...original, planning: { ...original.planning, catalog: [], jobs: [], events: [], settings: {
      ...original.planning.settings, dayStart: '07:00', availableHours: 12,
      rates: { PM1: 10, PM2: 10, PM3: 10, PM4: 10 }, changeoverMinutes: 0,
      slowProductPrefixes: [], downtime: [], workingHoursOverrides: [], calendarHistory: undefined, calendarCutover: undefined,
    } } };
    for (const key of ['sourceData', 'inventory', 'productionProgress', 'baselineHistory', 'dailyPlanning']) clean[key] = Object.fromEntries(Object.keys(original[key]).map(name => [name, []]));
    await command({ type: 'workspace.restore', backup: clean });
    const products = [
      { materialCode: '7.9999999522000', description: 'FS 5220 FICTIONAL BULK' },
      { materialCode: '7.9999999581100', description: 'FS 5811 FICTIONAL BULK' },
    ];
    await command({ type: 'inventory.importStockReports', reports: [{ fileName: 'fictional-bulk-stock.xlsm', digest: digest('draft-bulk-stock'), sheetName: 'daily', asOfDate: context.asOfDate,
      stockRows: products.map(product => ({ ...product, unit: 'MT', bagWeightKg: null, strategy: 'mto', targetQuantity: 0, needsReview: false, medication: '', fmrOmed: '', opening: 0, production: 0, received: 0, salesReturn: 0, rework: 0, issue: 0, closing: 0 })),
    }], reconcile: false, reason: '' });
    await command({ type: 'data.importBatch', inputs: [{ fileName: 'fictional-bulk-orders.xlsx', sheetName: 'bulk order', digest: digest('draft-bulk-orders'), asOfDate: context.asOfDate,
      rows: Array.from({ length: 52 }, (_, index) => ({ ...products[index === 51 ? 1 : 0], doNo: `FICTION-BULK-${String(index + 1).padStart(3, '0')}`, deliveryDate: tomorrow, soldToParty: 'Fictional buyer', shipToParty: 'Fictional buyer', quantity: 1, unit: 'MT', deliveryLeadDays: 1, remark: '', daysOutstanding: null, medication: '', fmrOmed: '' })),
    }] });
    await require('./confirm-bulk-fixture.cjs').confirmBulkFixture(json, command);
    const manual = (orderNo, date, lineId, quantityMt) => ({ orderNo, date, lineId, productCode: '5999', description: 'FS 5999 FICTIONAL BULK', bin: 'QA', mode: 'bulk', bagCount: null, quantityMt, remarks: 'Disposable bulk draft fixture' });
    await command({ type: 'job.create', input: manual('FICTION-FIXED-CAPACITY', nextDay, 'PM4', 119) });
    await command({ type: 'job.create', input: manual('FICTION-OLD-PENDING', addDays(context.asOfDate, -1), 'PM2', 1) });
    const baseline = await json('/api/workspace');
    browser = await chromium.launch({ headless: true, ...(!existsSync(chromium.executablePath()) ? { channel: 'chrome' } : {}) });
    page = await browser.newPage({ viewport: { width: 1366, height: 768 }, timezoneId: 'Asia/Kuala_Lumpur', reducedMotion: 'reduce' });
    page.setDefaultTimeout(15000); page.on('dialog', dialog => dialog.accept());
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/#/planning');
    await page.getByRole('button', { name: 'Generate planning', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Generate planning draft', exact: true });
    await modal.getByLabel('Plan from', { exact: true }).fill(tomorrow);
    await modal.getByLabel('Plan through', { exact: true }).fill(nextDay);
    await modal.getByLabel('Combine same-product orders with the same Goods Issue Date', { exact: true }).uncheck();
    const previousRevision=(await json('/api/workspace')).revision;
    await modal.getByRole('button', { name: 'Compare plans', exact: true }).click();
    const compare=modal.getByRole('region',{name:'Plan comparison'});
    await compare.waitFor();
    assert.equal(await compare.locator('article').count(),3);
    assert.equal((await json('/api/workspace')).revision,previousRevision);
    await compare.screenshot({path:output+'/comparison.png'});
    for(const width of [390,1366]){
      await page.setViewportSize({width,height:768});
      assert.ok(await compare.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    await compare.getByRole('button',{name:'Use Orders first',exact:true}).click();
    const table = modal.getByTestId('draft-new-card-table');
    await table.waitFor();
    await waitFor(async () => await table.locator('tbody tr').count() === 50);
    const unfinished = modal.getByRole('region', { name: 'Unfinished production proposals', exact: true });
    assert.equal(await unfinished.getByRole('checkbox').count(), 0, 'Carryover proposals are never selectable');
    const summary = modal.getByTestId('draft-selection-summary');
    const checkboxes = () => table.getByRole('checkbox', { name: /^Select draft card / });
    await checkboxes().first().check();
    await modal.getByRole('region', { name: 'New production cards', exact: true }).getByRole('button', { name: 'Next', exact: true }).click();
    assert.equal(await checkboxes().count(), 2);
    await checkboxes().first().check();
    assert.match(await summary.innerText(), /2\s+(?:cards?\s+)?selected/i, 'Selection survives page changes');
    await modal.getByTestId('draft-card-search').fill('5811');
    assert.equal(await table.locator('tbody tr').count(), 1);
    assert.match(await summary.innerText(), /0\s+(?:cards?\s+)?selected/i);
    await modal.getByTestId('draft-card-search').fill('FICTION-BULK-001');
    assert.equal(await table.locator('tbody tr').count(), 1, 'Search matches DO references');
    await modal.getByTestId('draft-card-search').fill('7.9999999522000');
    assert.equal(await table.locator('tbody tr').count(), 50, 'Search runs before pagination');
    await modal.getByTestId('draft-card-line-filter').selectOption('PM1');
    assert.ok(await checkboxes().count() > 0);
    assert.ok(await table.locator('tbody tr select').evaluateAll(elements => elements.every(element => element.value === 'PM1')), 'PM filter combines with product search');
    await modal.getByTestId('draft-card-date-filter').selectOption(tomorrow);
    assert.ok(await checkboxes().count() > 0, 'Date and PM filters combine with the material search');
    await modal.getByTestId('draft-card-search').fill('NO-FICTIONAL-MATCH');
    assert.equal(await checkboxes().count(), 0, 'Combined filters can return an empty result without hiding the draft');
    await modal.getByTestId('draft-card-search').fill('7.9999999522000');
    await modal.getByTestId('draft-card-date-filter').selectOption({ index: 0 });
    await modal.getByTestId('draft-card-line-filter').selectOption({ index: 0 });
    await modal.getByRole('checkbox', { name: 'Select this page', exact: true }).check();
    assert.equal(await checkboxes().evaluateAll(elements => elements.filter(element => element.checked).length), 50);
    assert.match(await summary.innerText(), /50\s+(?:cards?\s+)?selected/i);
    await modal.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await checkboxes().nth(0).check(); await checkboxes().nth(1).check();
    const selectedIds = await checkboxes().evaluateAll(elements => elements.filter(element => element.checked).map(element => element.getAttribute('aria-label').replace('Select draft card ', '')));
    await modal.getByRole('button', { name: 'Save draft to this browser', exact: true }).click();
    const before = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), draftKey);
    await modal.getByRole('button', { name: 'Bulk adjust selected', exact: true }).click();
    await modal.getByTestId('draft-bulk-line').selectOption('PM4');
    await modal.getByTestId('draft-bulk-date').selectOption(nextDay);
    await modal.getByRole('button', { name: 'Preview changes', exact: true }).click();
    const review = modal.getByTestId('draft-bulk-preview'); await review.waitFor();
    const apply = modal.getByRole('button', { name: 'Apply to draft', exact: true });
    assert.equal(await apply.isDisabled(), true, 'Insufficient full-draft capacity blocks the entire group');
    assert.match(await review.innerText(), /capacity|fit|shift|available/i);
    assert.deepEqual((await page.evaluate(key => JSON.parse(localStorage.getItem(key)), draftKey)).jobs, before.jobs);
    assert.equal((await json('/api/workspace')).revision, baseline.revision, 'Preview makes no database writes');
    await modal.getByTestId('draft-bulk-line').selectOption('PM3');
    assert.equal(await apply.count() > 0 && await apply.isEnabled(), false, 'Changing target invalidates the old preview');
    await modal.getByRole('button', { name: 'Preview changes', exact: true }).click();
    await waitFor(() => apply.isEnabled());
    for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await review.getByRole('heading', { name: 'Bulk adjust selected', exact: true }).scrollIntoViewIfNeeded();
      await fits(modal); await fits(modal.locator('.editor-footer'));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await page.screenshot({ path: `${output}/draft-bulk-preview-${viewport.width}.png` });
    }
    await apply.click();
    await modal.getByRole('button', { name: 'Save draft to this browser', exact: true }).click();
    const after = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), draftKey);
    assert.deepEqual(after.jobs.map(job => job.draftId), before.jobs.map(job => job.draftId), 'Bulk edit preserves all draft identities and relative order');
    for (const old of before.jobs) {
      const current = after.jobs.find(job => job.draftId === old.draftId);
      const { date: oldDate, lineId: oldLine, notBefore: oldFloor, ...oldRecord } = old;
      const { date, lineId, notBefore, ...currentRecord } = current;
      assert.deepEqual(currentRecord, oldRecord, 'Quantities, extras and allocations are preserved');
      if (selectedIds.includes(old.draftId)) { assert.equal(date, nextDay); assert.equal(lineId, 'PM3'); }
      else assert.deepEqual(current, old, 'Unselected draft values remain unchanged');
    }
    assert.equal((await json('/api/workspace')).revision, baseline.revision, 'Apply updates the browser draft only');
    assert.deepEqual(after.preview.carryovers, before.preview.carryovers);
    for (const viewport of [{ width: 1366, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await modal.getByRole('heading', { name: /^New production cards/ }).scrollIntoViewIfNeeded();
      await fits(modal); await fits(modal.locator('.editor-footer'));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      for (let index = 0; index < 6; index++) { await page.keyboard.press('Tab'); assert.ok(await modal.evaluate(element => element.contains(document.activeElement)), 'Keyboard focus stays in the planning dialog'); }
      await page.screenshot({ path: `${output}/draft-bulk-${viewport.width}.png` });
    }
    await modal.getByRole('button', { name: 'Review planning', exact: true }).click();
    await modal.getByRole('button', { name: /^Confirm \d+ proposals$/ }).click();
    await modal.waitFor({ state: 'hidden' });
    const committed = await json('/api/workspace');
    assert.equal(committed.state.jobs.length, 54, 'All 52 new cards commit once while both original cards retain their identities');
    for (const old of baseline.state.jobs) assert.ok(committed.state.jobs.some(job => job.id === old.id));
    const fixed = committed.state.jobs.find(job => job.orderNo === 'FICTION-FIXED-CAPACITY');
    assert.equal(fixed.date, nextDay); assert.equal(fixed.lineId, 'PM4'); assert.equal(fixed.quantityMt, 119);
    const selectedOrderIds = new Set(before.jobs.filter(job => selectedIds.includes(job.draftId)).flatMap(job => job.sourceAllocations?.map(row => row.sourceOrderId) ?? [job.sourceOrderId]));
    const scheduledChanges = committed.state.jobs.filter(job => (job.sourceAllocations?.some(row => selectedOrderIds.has(row.sourceOrderId))) || selectedOrderIds.has(job.sourceOrderId));
    assert.equal(scheduledChanges.length, 2);
    assert.ok(scheduledChanges.every(job => job.date === nextDay && job.lineId === 'PM3'));
    await page.reload();
    await page.getByRole('button',{name:'Generate planning',exact:true}).click();
    assert.equal(await modal.getByLabel('Combine same-product orders with the same Goods Issue Date',{exact:true}).isChecked(),false);
    await modal.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.deepEqual(errors, []);
    console.log('PASS draft filters, 50-row pagination, cross-page selection, filter clearing, whole-group blocked capacity, preview invalidation, atomic draft application, unchanged allocations, carryover isolation, responsive layout and final database commit.');
  } catch (error) {
    if (page) await page.screenshot({ path: output + '/failure.png', fullPage: true }).catch(() => {});
    throw error;
  } finally {
    if (browser) await browser.close();
    await command({ type: 'workspace.restore', backup: original });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
