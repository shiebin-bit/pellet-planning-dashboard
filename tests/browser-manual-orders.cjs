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
const output = 'output/playwright/manual-ui';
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
    const blocked={...product,materialCode:'7.9999999521150',description:'FS 5211M FICTIONAL REVIEW FEED 50KG'};
    await command({type:'inventory.importStockReports',reports:[{fileName:'fictional-stock.xlsm',digest:hash('orders-first-stock'),sheetName:'daily',asOfDate:context.asOfDate,stockRows:[product,blocked].map((p,index)=>({...p,bagWeightKg:50,strategy:'mto',targetQuantity:0,needsReview:index===1,medication:'',fmrOmed:'',opening:0,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:0}))}],reconcile:false,reason:''});
    browser=await chromium.launch({headless:true,...(!existsSync(chromium.executablePath())?{channel:'chrome'}:{})});
    page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Kuala_Lumpur'});
    page.setDefaultTimeout(15000);page.on('dialog',dialog=>dialog.accept());
    const errors=[];page.on('pageerror',error=>errors.push(error.message));


    const btn=(name,root=page)=>root.getByRole('button',{name,exact:true});
    await page.goto(base+'/#/data');
    await btn('Add order').click();
    const d=page.getByRole('dialog',{name:'Add order',exact:true});
    await d.getByLabel('Customer').fill('Fictional buyer');
    await d.locator('datalist option').first().waitFor({state:'attached'});
    const label=await d.locator('option[value*="5220"]').first().getAttribute('value');
    await d.getByLabel('Stock product').fill(label);
    await d.getByLabel('Quantity (Bags)').fill('120');
    await d.getByLabel('Order notes').fill('First request');
    for(const width of [1366,390]){
      await page.setViewportSize({width,height:850});
      await d.screenshot({path:output+'/'+width+'.png'});
      assert.ok(await d.evaluate(x=>[x,...x.querySelectorAll('.detail-dialog-body, form')].every(e=>e.scrollWidth<=e.clientWidth+1)));
    }
    await page.setViewportSize({width:1366,height:900});
    await btn('Save order',d).click();
    await d.waitFor({state:'hidden'});
    await btn('Add order').click();
    await btn('Fictional buyer',d).click();
    await btn('5220 · 50kg Bags',d).click();
    assert.equal(await d.getByLabel('Customer',{exact:true}).inputValue(),'Fictional buyer');
    assert.equal(await d.getByLabel('Stock product').inputValue(),label);
    assert.equal(await d.getByLabel('Quantity (Bags)').inputValue(),'');
    await btn('Cancel',d).click();
    await btn('My account').click();
    await page.getByRole('radio',{name:'Compact',exact:true}).check();
    await btn('Close my account').click();
    await page.reload();
    await page.locator('.orders-table[data-density="compact"]').waitFor();
    await page.goto(base+'/#/handover');
    await btn('Generate handover summary').click();
    const summary=page.getByRole('dialog',{name:'Handover summary',exact:true});
    await summary.locator('.brief-preview').waitFor();
    assert.match(await summary.locator('.brief-preview').innerText(),/WA-.*120 Bags/);
    await summary.getByLabel('Additional notes for this copy').fill('Fictional handover');
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>window.__testBrief=text}}));
    await btn('Copy for WhatsApp',summary).click();
    await summary.getByText(/Copied. Paste/).waitFor();
    assert.match(await page.evaluate(()=>window.__testBrief),/Fictional handover/);
    await summary.screenshot({path:output+'/brief.png'});
    await page.emulateMedia({media:'print'});
    assert.equal(await page.locator('.brief-print').isVisible(),true);
    assert.equal(await page.locator('.print-report').isVisible(),false);
    await page.emulateMedia({media:'screen'});
    await btn('Close handover summary').click();
    await page.goto(base+'/#/data');
    const wa=page.getByRole('button',{name:/^WA-/}).first();
    await wa.click();
    await btn('Verify order').click();
    await page.getByLabel('Verification reason').fill('Confirmed by customer');
    await btn('Confirm verification').click();
    await page.getByText(/Last verified by/).first().waitFor();
    assert.equal(await page.locator('.order-verification').count(),1);
    await btn('Close order details').click();
    const book=new (require('exceljs').Workbook)();
    const sheet=book.addWorksheet('SAP list');
    sheet.addRow(['DO no','Delivery date','Sold to Party','Ship to Party','Material code','Description','Qty','Unit','Delivery lead days','Remark','Days of outstanding','Medication','FMR / OMED']);
    sheet.addRow(['TEST-NEW',dates[0],'Fictional buyer','Fictional buyer',product.materialCode,product.description,120,'Bags',1,'',0,'','']);
    await btn('Import Excel').click();
    const modal=page.getByRole('dialog',{name:'Import Excel',exact:true});
    await modal.getByRole('button',{name:/SAP orders/}).click();
    await modal.getByLabel('Excel order file').setInputFiles({name:'test.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(await book.xlsx.writeBuffer())});
    await btn('Review import').click();
    await modal.locator('.manual-matches select').selectOption({index:1});
    await modal.getByRole('checkbox',{name:/I reviewed/}).check();
    await btn('Confirm import').click();
    await modal.waitFor({state:'hidden'});
    await btn('TEST-NEW').waitFor();
    const saved=await json('/api/backup');
    assert.equal(saved.sourceData.orders.length,1);
    assert.equal(saved.sourceData.orders[0].manualNotes,'First request');
    const ref=saved.sourceData.orders[0];
    const plan=await command({type:'job.createFromSources',input:{orders:[{sourceOrderId:ref.id,sourceOrderVersion:ref.latestVersion,plannedQuantity:120}],date:context.asOfDate,lineId:'PM1',bin:'Q',remarks:''}});
    const jobId=plan.state.jobs[0].id;
    await command({type:'job.start',jobId});
    await command({type:'production.recordReceipt',jobId,totalActualQuantity:40});
    await page.reload();
    await btn('TEST-NEW').click();
    await btn('Open production card').first().click();
    await btn('Mark as done').click();
    const quantity=page.getByLabel('Actual quantity (Bags)',{exact:true});
    await quantity.fill('40.5');
    assert.ok(await btn('Confirm done').isDisabled());
    await quantity.fill('25');
    await page.getByText(/below recorded receipts/).waitFor();
    await quantity.fill('100');
    await page.getByText('To add to stock: 60 Bags').waitFor();
    await btn('Confirm done').click();
    await quantity.waitFor({state:'hidden'});
    const result=await json('/api/backup');
    assert.equal(result.planning.jobs[0].actualQuantityMt,5);
    assert.equal((await json('/api/inventory/jobs/'+jobId+'/production')).total,100);
    await page.goto(base+'/#/stock');
    await page.reload();
    await page.locator('.stock-records-table .reserved-link').first().click();
    const reserved=page.getByRole('dialog',{name:'Reserved stock',exact:true});
    await btn('TEST-NEW',reserved).waitFor();
    assert.match(await reserved.innerText(),/100 Bags reserved/);
    assert.match(await reserved.innerText(),/Fictional buyer/);
    await reserved.screenshot({path:output+'/reserved.png'});
    await btn('TEST-NEW',reserved).click();
    await btn('Back to reservations').click();
    await btn('Close reservations').click();
    await page.locator('.stock-records-table tbody tr').filter({has:page.locator('.reserved-link')}).first().getByRole('button',{name:'Manage stock'}).click();
    await page.locator('.stock-detail-balances .reserved-link').click();
    await btn('TEST-NEW',reserved).waitFor();
    await page.keyboard.press('Escape');
    await btn('Close stock details').click();
    await page.keyboard.press('Control+k');
    const finder=page.getByRole('dialog',{name:'Find production'});
    await finder.getByRole('searchbox').fill('Fictional buyer');
    await finder.locator('.finder-result').first().click();
    const hit=page.locator('[data-found="selected"]').first();
    await hit.waitFor();
    await hit.locator('[data-found="order"]').first().waitFor({state:'attached'});
    await hit.hover();
    const tip=page.getByRole('tooltip');
    await tip.waitFor();
    assert.match(await tip.innerText(),/Fictional buyer/);
    await page.screenshot({path:output+'/match.png'});
    await btn('Clear production search').click();
    assert.equal(await page.locator('[data-found]').count(),0);
    await command({type:'workspace.restore',backup:result});
    assert.deepEqual(errors,[]);
    console.log('PASS manual creation, responsive dialog, verification, SAP Excel link and cumulative bag receipts');
  } catch(error) {
    if(page)await page.screenshot({path:output+'/failure.png',fullPage:true}).catch(()=>{});
    throw error;
  } finally {
    if(browser)await browser.close();
    await command({type:'workspace.restore',backup:original});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
