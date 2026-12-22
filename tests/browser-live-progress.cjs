const { historicalFixtureCommand } = require('./historical-fixture.cjs');
// Fictional production only; this replaces and restores a disposable workspace.
const { chromium } = require('playwright');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const base = process.env.BROWSER_BASE_URL;
if (!base || process.env.BROWSER_ALLOW_REPLACE !== '1' || !['localhost', '127.0.0.1'].includes(new URL(base).hostname) || new URL(base).port === '8080') throw Error('Use an isolated loopback test workspace.');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const yesterday = new Date(Date.parse(today + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
const output = path.resolve('output/playwright/redesign/live-progress');
const json = async route => { const r = await fetch(base + route); const data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); return data; };
const command = async command => { const fixture = await historicalFixtureCommand(base, command); if (fixture) return fixture;  const ws = await json('/api/workspace'); const r = await fetch(base + '/api/commands', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ expectedRevision: ws.revision, commandId: randomUUID(), command }) }); const data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); return data; };
const wait = async check => { for (let n = 0; n < 120; n++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw Error('Live progress did not arrive.'); };
const pass = text => console.log('PASS ' + text);

(async () => {
  await fs.mkdir(output, { recursive: true });
  const backup = await json('/api/backup');
  let browser, page;
  try {
    const { calendarHistory, calendarCutover, workingHoursOverrides, ...original } = backup.planning.settings;
    const settings = { ...original, dayStart: '00:00', availableHours: 24, changeoverMinutes: 0, rates: { PM1: 1, PM2: 1, PM3: 1, PM4: 1 }, slowProductPrefixes: [], downtime: [] };
    await command({ type: 'workspace.restore', backup: { ...backup.planning, settings, jobs: [], events: [], catalog: [] } });
    const material = '7.FICTIONAL.PROGRESS';
    await command({ type: 'inventory.importBaseline', input: {
      fileName: 'fictional-live-progress.xlsx', digest: 'a'.repeat(64), asOfDate: yesterday, includeBaseline: true, packingBinTotal: null,
      orders: [{ fileName: 'fictional-live-progress.xlsx', sheetName: 'bag order', digest: 'b'.repeat(64), asOfDate: yesterday, rows: [{ doNo: 'QA-LIVE-PROGRESS', deliveryDate: today, soldToParty: 'Fictional progress customer', shipToParty: 'Fictional destination', materialCode: material, description: 'FS 9701 FICTIONAL PROGRESS FEED 50KG', quantity: 100, unit: 'Bags', deliveryLeadDays: 0, remark: '', daysOutstanding: 0, medication: '', fmrOmed: '' }] }],
      items: [{ materialCode: material, description: 'FS 9701 FICTIONAL PROGRESS FEED 50KG', unit: 'Bags', bagWeightKg: 50, strategy: 'mto', targetQuantity: 0, needsReview: false, opening: 0, production: 0, received: 0, salesReturn: 0, rework: 0, issue: 0, closing: 0, medication: '', fmrOmed: '' }], annotations: [],
    } });
    const item = (await json('/api/inventory')).items[0];
    const planned = await command({ type: 'job.create', input: { date: today, lineId: 'PM1', orderNo: 'QA-LIVE-PROGRESS', productCode: material, description: 'FS 9701 FICTIONAL PROGRESS FEED 50KG', bin: 'QA-BIN', mode: 'bags', bagCount: 100, quantityMt: 5, bagWeightKgSnapshot: 50, inventoryItemId: item.itemId, productionPurpose: 'mts', remarks: '' } });
    const jobId = planned.state.jobs[0].id;


    browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : !existsSync(chromium.executablePath()) ? { channel: 'chrome' } : {}) });
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, timezoneId: 'UTC', reducedMotion: 'reduce' });
    page = await context.newPage(); page.setDefaultTimeout(15_000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/#/overview');
    const line = page.getByRole('article', {name:'PM1 live'});
    const button = (name,root=page) => root.getByRole('button',{name, exact:true});
    await button('Quick entry').click();
    assert.equal(await page.locator('.quick-line').count(),4);
    assert.equal(await page.locator('.metrics-grid').count(),0);
    await button('Start 9701',line).click();
    await line.getByText('Insufficient data',{exact:true}).waitFor();
    await button('Record quantity',line).click();
    await page.getByLabel('New quantity (Bags)',{exact:true}).fill('40');
    await button('Record production quantity').click();
    await line.getByText('40 / 100 Bags').waitFor();
    await button('Pause',line).click();
    await page.getByLabel('Reason for pause').fill('Fictional inspection');
    await button('Confirm pause').click();
    await line.getByText('Paused · Fictional inspection').waitFor();
    await page.screenshot({path:path.join(output,'quick-entry.png')});
    await button('Resume',line).click();
    await button('Pause',line).waitFor();
    await button('Full overview').click();
    await page.locator('.metrics-grid').waitFor();
    await button('Planning board').click();
    await page.locator('.hplan-card .batch-purpose.stock').getByText('Stock replenishment').waitFor();
    await page.locator('.hplan-card .hplan-receipt-label').filter({ hasText: '40 / 100 Bags' }).waitFor();
    assert.equal(await page.locator('[data-now-marker]').count(), 5);
    assert.equal(await page.locator('.hplan-receipt-meter').count(), 1);
    await page.locator(`[data-job-id="${jobId}"] .hplan-card-open`).click();
    const drawer = page.getByRole('dialog', { name: '9701', exact: true });
    await drawer.locator('.live-production-total').filter({ hasText: '40 / 100 Bags' }).waitFor();
    assert.equal(await drawer.locator('.live-production-estimate').count(), 0);
    assert.match(await drawer.locator('.live-production-note').innerText(), /More current-time output records/);
    await drawer.getByLabel('New quantity (Bags)', { exact: true }).fill('10');
    await drawer.getByRole('button', { name: 'Record production quantity', exact: true }).click();
    await drawer.locator('.live-production-total').filter({ hasText: '50 / 100 Bags' }).waitFor();
    await drawer.locator('.live-production').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(output, 'progress-drawer-desktop.png') });
    await drawer.getByRole('button', { name: 'Close production details', exact: true }).click();
    await page.screenshot({ path: path.join(output, 'progress-board-desktop.png') });
    pass('Now marker spans four lines; authoritative bag receipts update board and drawer without inventing an ETA');

    let mode = 'estimate';
    await page.route('**/api/inventory/production-progress?*', async route => {
      if (mode === 'error') return route.abort();
      const response = await route.fetch(); const data = await response.json();
      if (mode === 'estimate') {
        const now = Date.parse(data.serverNow);
        data.jobs = data.jobs.map(job => ({ ...job, samples: [10, 30, 50].map((quantity, n) => ({ id: `fictional-sample-${n}`, cumulativeTotal: quantity, sampledAt: new Date(now - (2 - n) * 15 * 60_000).toISOString(), trustworthy: true })), estimate: { label: 'estimate', estimatedCompletionAt: new Date(now + 60 * 60_000).toISOString(), ratePerHour: 50, sampleCount: 3, windowStartedAt: new Date(now - 30 * 60_000).toISOString(), deltaMinutes: 30, status: 'late' }, estimateUnavailableReason: null }));
      }
      return route.fulfill({ response, json: data });
    });
    await page.reload(); await page.locator(`[data-job-id="${jobId}"] .hplan-card-open`).click();
    await drawer.locator('.live-production-estimate').waitFor();
    assert.match(await drawer.locator('.live-production-estimate').innerText(), /Estimated finish[\s\S]*later than plan/);
    mode = 'error';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await drawer.locator('.live-production.is-stale').waitFor();
    assert.equal(await drawer.locator('.live-production-estimate').count(), 0);
    assert.match(await drawer.locator('.live-production-total').innerText(), /50 \/ 100 Bags[\s\S]*last known/);
    mode = 'real';
    await drawer.getByRole('button', { name: 'Retry progress', exact: true }).click();
    await wait(async () => await drawer.locator('.live-production.is-stale').count() === 0);
    await drawer.getByRole('button', { name: 'Close production details', exact: true }).click();
    await page.unroute('**/api/inventory/production-progress?*');
    pass('Estimated finish is labelled; failed refresh retains marked last-known quantity and hides the estimate until retry');

    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.locator('.production-list-live').filter({ hasText: '50 / 100 Bags' }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(output, `progress-list-${width}.png`) });
      await page.locator(`[data-job-id="${jobId}"] .production-list-open`).click();
      await drawer.getByRole('progressbar', { name: 'Production received', exact: true }).waitFor();
      await drawer.locator('.live-production').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(output, `progress-mobile-${width}.png`) });
      await drawer.getByRole('button', { name: 'Close production details', exact: true }).click();
    }
    await page.goto(base + '/#/overview');
    await line.getByText('50 / 100 Bags').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({path:path.join(output,'quick-mobile.png')});
    await button('Done',line).click();
    await page.getByText('To add to stock: 50 Bags').waitFor();
    await button('Confirm done').click();
    await line.getByText('Idle').waitFor();
    assert.equal((await json('/api/inventory/jobs/'+jobId+'/production')).total,100);
    pass('Quick entry starts, receives, pauses, resumes and finishes on mobile without duplicating output');
    const dayStart=Date.parse(today+'T00:00:00+08:00');
    if(Date.now()-dayStart>12*60000 && Date.now()-dayStart<86300000) {
      const make=(lineId)=>command({type:'job.create',input:{date:today,lineId,orderNo:'LATE-'+lineId,productCode:'TEST',description:'FS 7800 QA',bin:'QA',mode:'bulk',bagCount:null,quantityMt:1,remarks:''}});
      await make('PM2');await make('PM3');
      await page.setViewportSize({width:1366,height:850});
      await page.reload();
      const lateStart=async pm=>page.getByRole('article',{name:pm+' live'}).getByRole('button',{name:/Start overdue/}).click();
      await lateStart('PM2');
      await button('Already started').click();
      await page.getByLabel('Actual start (MYT)').fill(today+'T00:03');
      await page.getByLabel('Reason',{exact:true}).fill('Late entry by fictional supervisor');
      await button('Record earlier start').click();
      await page.getByRole('dialog',{name:'Review overdue start'}).waitFor({state:'hidden'});
      const start=(await json('/api/workspace')).state.jobs.find(j=>j.orderNo==='LATE-PM2');
      assert.equal(Date.parse(start.actualStart),dayStart+180000);
      await lateStart('PM3');
      await button('Record downtime').click();
      await page.getByLabel('Stop ended (MYT)').fill(today+'T00:08');
      await page.getByLabel('Reason',{exact:true}).fill('Fictional start-up checks');
      await button('Save downtime').click();
      await page.getByRole('dialog',{name:'Review overdue start'}).waitFor({state:'hidden'});
      const result=(await json('/api/workspace')).state;
      assert.equal(result.jobs.find(j=>j.orderNo==='LATE-PM3').status,'pending');
      assert.ok(result.settings.downtime.some(d=>d.lineId==='PM3'&&d.end==='00:08'));
      await page.screenshot({path:path.join(output,'late-start.png')});
      pass('Overdue actions save actual start or downtime separately');
    }
    assert.deepEqual(errors, []);
    pass('Native-unit progress, accessible meters and drawer actions fit 320/390px without page overflow');
  } catch (error) { console.error('Live progress assertion failed:', error); if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw error; }
  finally { if (browser) await browser.close(); await command({ type: 'workspace.restore', backup }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
