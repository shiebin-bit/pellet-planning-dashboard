// Fictional records only; uses the authenticated disposable browser server.
const { chromium } = require('playwright');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const base = process.env.BROWSER_BASE_URL;
if (!base || process.env.BROWSER_ALLOW_REPLACE !== '1' || !process.env.TEST_DATABASE_URL ||
    !['localhost', '127.0.0.1'].includes(new URL(base).hostname) || ['', '80', '8080'].includes(new URL(base).port) ||
    !/test/i.test(new URL(process.env.TEST_DATABASE_URL).pathname)) throw Error('Use the isolated browser test database and server.');
const output = 'output/playwright/issue-selection';
const hash = value => createHash('sha256').update(value).digest('hex');
const add = (date, count) => new Date(Date.parse(date + 'T12:00:00Z') + count * 86400000).toISOString().slice(0, 10);
async function json(route) {
  const response = await fetch(base + route), data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data)); return data;
}
async function command(value) {
  const { revision } = await json('/api/workspace');
  const response = await fetch(base + '/api/commands', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedRevision: revision, commandId: randomUUID(), command: value }) });
  const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;
}
(async () => {
  await fs.mkdir(output, { recursive: true });
  const original = await json('/api/backup'), context = await json('/api/data/import-context');
  const dates = [1, 2, 3].map(days => add(context.asOfDate, days));
  let browser, page;
  try {
    const clean = { ...original, planning: { ...original.planning, jobs: [], events: [], settings: { ...original.planning.settings,
      dayStart: '07:00', availableHours: 12, rates: { PM1: 10, PM2: 10, PM3: 10, PM4: 10 }, changeoverMinutes: 0,
      slowProductPrefixes: [], downtime: [], workingHoursOverrides: [], calendarHistory: undefined, calendarCutover: undefined,
    } } };
    for (const key of ['sourceData', 'inventory', 'productionProgress', 'baselineHistory', 'dailyPlanning']) {
      clean[key] = Object.fromEntries(Object.keys(original[key]).map(name => [name, []]));
    }
    await command({ type: 'workspace.restore', backup: clean });
    const product = { materialCode: '7.9999999522050', description: 'FS 5220 FICTIONAL ISSUE-DATE FEED 50KG', unit: 'Bags' };
    await command({ type: 'inventory.importStockReports', reports: [{ fileName: 'fictional-stock.xlsm', digest: hash('issue-stock'), sheetName: 'daily', asOfDate: context.asOfDate,
      stockRows: [{ ...product, bagWeightKg: 50, strategy: 'mto', targetQuantity: 0, needsReview: false, medication: '', fmrOmed: '', opening: 0, production: 0, received: 0, salesReturn: 0, rework: 0, issue: 0, closing: 0 }],
    }], reconcile: false, reason: '' });
    const references = ['FICTION-ISSUE-A1', 'FICTION-ISSUE-A2', 'FICTION-ISSUE-B', 'FICTION-ISSUE-C'];
    const rows = references.map((doNo, index) => ({ ...product, doNo, deliveryDate: dates[index < 2 ? 0 : index - 1], soldToParty: 'Fictional buyer', shipToParty: 'Fictional buyer',
      quantity: 20, deliveryLeadDays: null, remark: '', daysOutstanding: null, medication: '', fmrOmed: '' }));
    await command({ type: 'data.importBatch', inputs: [{ fileName: 'fictional-sap.xlsx', sheetName: 'bag order', digest: hash('issue-orders'), asOfDate: context.asOfDate, rows }] });
    const orders = (await json('/api/inventory/orders')).orders;
    const first = orders.find(order => order.doNo === references[0]);
    let note = 'Call before loading.\nKeep the order separate for collection.';
    await command({ type: 'data.setOrderNotes', sourceOrderId: first.sourceOrderId, notes: note });
    browser = await chromium.launch({ headless: true, ...(!existsSync(chromium.executablePath()) ? { channel: 'msedge' } : {}) });
    page = await browser.newPage({ viewport: { width: 1366, height: 900 }, timezoneId: 'Asia/Kuala_Lumpur' });
    page.setDefaultTimeout(15000); page.on('dialog', dialog => dialog.accept());
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.getByRole('navigation', { name: 'Main navigation', exact: true }).getByRole('button', { name: 'Orders', exact: true }).click();
    // Named filters apply the full criteria, persist only after explicit saving,
    // and resolve relative dates when applied again after reload.
    await page.getByRole('button', { name: 'Advanced filters', exact: true }).click();
    await page.getByLabel('Unit', { exact: true }).selectOption('Bags');
    await page.getByRole('button', { name: 'Save / manage filters', exact: true }).click();
    const savedFilters = page.getByRole('region', { name: 'Saved order filters' });
    await savedFilters.getByLabel('Filter name').fill('Tomorrow Bags');
    await savedFilters.getByLabel('Issue date behaviour').selectOption('relative');
    await savedFilters.getByLabel('Through day offset').fill('1');
    await page.screenshot({ path: output + '/saved-filters-desktop.png', fullPage: true });
    await savedFilters.getByRole('button', { name: 'Save as new & apply', exact: true }).click();
    assert.equal(await page.getByLabel('Issue date from', { exact: true }).inputValue(), dates[0]);
    assert.equal(await page.getByLabel('Issue date to', { exact: true }).inputValue(), dates[0]);
    const presetId = await page.getByRole('combobox', { name: 'Saved order filter', exact: true }).inputValue();
    await page.getByLabel('Unit', { exact: true }).selectOption('MT');
    await savedFilters.getByText('Modified · not saved', { exact: true }).waitFor();
    await savedFilters.getByRole('button', { name: 'Reapply saved filter', exact: true }).click();
    assert.equal(await page.getByLabel('Unit', { exact: true }).inputValue(), 'Bags');
    await page.reload();
    await page.getByRole('combobox', { name: 'Saved order filter', exact: true }).selectOption(presetId);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 1);
    await page.getByRole('button', { name: 'Save / manage filters', exact: true }).click();
    await savedFilters.getByLabel('Filter name').fill('Tomorrow bag orders');
    await page.screenshot({ path: output + '/saved-filters-editor-mobile.png', fullPage: true });
    await savedFilters.getByRole('button', { name: 'Update selected & apply', exact: true }).click();
    await page.screenshot({ path: output + '/saved-filters-mobile.png', fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole('button', { name: 'Save / manage filters', exact: true }).click();
    await savedFilters.getByRole('button', { name: 'Save as new & apply', exact: true }).click();
    await savedFilters.getByRole('alert').getByText('A saved filter already uses this name.', { exact: true }).waitFor();
    await savedFilters.getByRole('button', { name: 'Delete selected', exact: true }).click();
    assert.equal(await page.getByRole('option', { name: 'Tomorrow bag orders', exact: true }).count(), 0);
    await page.setViewportSize({ width: 1366, height: 900 });
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await page.getByRole('button', { name: references[0], exact: true }).click();
    const orderDialog = page.getByRole('dialog', { name: 'Order details', exact: true });
    assert.equal(await orderDialog.getByRole('textbox', { name: 'Manual notes', exact: true }).inputValue(), note);
    note += '\nUpdated by the planner.';
    await orderDialog.getByRole('textbox', { name: 'Manual notes', exact: true }).fill(note);
    const saved = page.waitForResponse(response => response.url().endsWith('/api/commands') && response.request().postDataJSON()?.command?.type === 'data.setOrderNotes');
    await orderDialog.getByRole('button', { name: 'Save notes', exact: true }).click();
    assert.equal((await saved).status(), 200);
    assert.equal((await json('/api/data/' + first.sourceOrderId)).manualNotes, note);
    await orderDialog.getByRole('button', { name: 'Close order details', exact: true }).click();
    await page.getByRole('checkbox',{name:'Select order '+references[0],exact:true}).check();
    await page.getByText('Generate selected',{exact:true}).click();
    const selectionDialog=page.getByRole('dialog',{name:'Generate planning draft',exact:true});
    await selectionDialog.getByText(/1 of 2 orders selected/).waitFor();
    await page.keyboard.press('Escape');
    await selectionDialog.waitFor({state:'hidden'});
    await page.getByRole('button', { name: 'Planning board', exact: true }).click();
    await page.getByRole('button', { name: 'Generate planning', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Generate planning draft', exact: true });
    await dialog.getByRole('button', { name: 'Refresh eligible orders', exact: true }).waitFor();
    assert.equal(await dialog.getByLabel('Orders due by', { exact: true }).count(), 0);
    await dialog.getByLabel('Plan from', { exact: true }).fill(dates[0]);
    await dialog.getByLabel('Plan through', { exact: true }).fill(dates[2]);
    await dialog.getByLabel(`Issue date ${dates[0]}`, { exact: true }).check();
    await dialog.getByLabel(`Issue date ${dates[2]}`, { exact: true }).check();
    assert.equal(await dialog.getByLabel(`Issue date ${dates[1]}`, { exact: true }).isChecked(), false);
    assert.equal(await dialog.getByRole('checkbox', { name: 'Select order ' + references[2], exact: true }).count(), 0);
    assert.ok((await dialog.getByTestId('inventory-issue-date-picker').innerText()).includes(note));
    const excluded=dialog.getByRole('checkbox', { name: 'Select order ' + references[1], exact: true });
    await excluded.uncheck();
    await dialog.getByLabel(`Issue date ${dates[1]}`, { exact: true }).check();
    assert.equal(await excluded.isChecked(),false);
    await dialog.getByLabel(`Issue date ${dates[1]}`, { exact: true }).uncheck();
    assert.equal(await dialog.getByRole('button', { name: /^Confirm \d+ proposals$/ }).count(), 0, 'Selection never submits production');
    const productCell = dialog.getByRole('region', { name: 'Planning-eligible orders' }).locator('tbody tr').first().locator('td').nth(2);
    assert.match(await productCell.locator('.product-identity-title').innerText(), /5220.*50kg Bags/);
    await productCell.locator('summary').click();
    assert.match(await productCell.innerText(), /SAP 7\.9999999522050/);
    await page.screenshot({ path: output + '/choose-orders-desktop.png', fullPage: true });
    await dialog.getByRole('radio', { name: /^Preference first/ }).check();
    const previewResponse = page.waitForResponse(response => response.url().endsWith('/api/inventory/draft') && response.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Generate draft', exact: true }).click();
    const response = await previewResponse; assert.equal(response.status(), 200);
    const preview = await response.json();
    assert.deepEqual(preview.request.issueDates, [dates[0], dates[2]]);
    const selected = preview.demand.filter(row => row.sourceOrderId).map(row => row.orderNo).sort();
    assert.deepEqual(selected, [references[0], references[3]].sort());
    await dialog.getByTestId('draft-new-card-table').waitFor();
    assert.equal(await dialog.getByLabel('Choose planning orders').isVisible(), false);
    const matrix=dialog.locator('.draft-capacity-scroll:visible');
    assert.equal(await matrix.locator('thead th').count(),5);
    assert.ok(await matrix.locator('[data-capacity-pm]').count()>=4);
    assert.match(await matrix.innerText(),/unallocated after changeovers/);
    await matrix.screenshot({path:output+'/capacity-matrix.png'});
    const beforeReview = await json('/api/workspace');
    const assignmentReason = dialog.locator('.draft-assignment-reason').first();
    assert.match(await assignmentReason.locator('summary').innerText(), /Preferred PM/);
    await assignmentReason.locator('summary').click();
    assert.match(await assignmentReason.innerText(), /usable capacity/);
    const quantity = dialog.locator('input[aria-label^="Quantity draft-"]').first();
    const originalQuantity = await quantity.inputValue();
    await quantity.fill(String(Number(originalQuantity) - 1));
    await assignmentReason.getByText('Manual adjustment', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: 'Back to orders', exact: true }).click();
    await dialog.getByRole('button', { name: 'Adjust draft', exact: true }).click();
    assert.equal(await quantity.inputValue(), String(Number(originalQuantity) - 1), 'Returning through selection preserves edits');
    await quantity.fill(originalQuantity);
    await assignmentReason.getByText(/Preferred PM/).waitFor();
    assert.equal((await json('/api/workspace')).revision, beforeReview.revision, 'Step navigation does not save proposals');
    await page.screenshot({ path: output + '/desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: output + '/mobile.png', fullPage: true });
    await page.setViewportSize({ width: 1366, height: 900 });
    await dialog.getByRole('button', { name: 'Review planning', exact: true }).click();
    await dialog.getByRole('region', { name: 'Planning confirmation summary' }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Confirm 2 proposals', exact: true }).isEnabled(), true);
    await page.screenshot({ path: output + '/confirm-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: output + '/confirm-mobile.png', fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await dialog.getByRole('button', { name: 'Confirm 2 proposals', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1366, height: 900 });
    const job = (await json('/api/workspace')).state.jobs.find(job => job.sourceOrderId === first.sourceOrderId || job.sourceAllocations?.some(allocation => allocation.sourceOrderId === first.sourceOrderId));
    assert.ok(job);
    await page.locator(`[data-job-id="${job.id}"] .hplan-card-open`).click();
    const production = page.getByRole('dialog', { name: '5220', exact: true });
    await production.locator('.production-order-manual-notes').waitFor();
    assert.ok((await production.locator('.production-order-manual-notes').textContent()).includes(note));
    assert.deepEqual(errors, []);
    console.log('PASS nonconsecutive Issue Dates, individual order exclusion, manual note editing/selection/production details, no due cutoff, independent production dates, commit and responsive draft.');
  } catch (error) {
    if (page) await page.screenshot({ path: output + '/failure.png', fullPage: true }).catch(() => {});
    throw error;
  } finally {
    if (browser) await browser.close();
    await command({ type: 'workspace.restore', backup: original });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
