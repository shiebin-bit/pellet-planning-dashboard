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
const output = 'output/playwright/daily-tools';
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

    const bulk={materialCode:'7.9999999522000',description:'FS 5220 FICTIONAL BULK',unit:'MT'};
    await command({type:'inventory.importStockReports',reports:[{fileName:'fictional-stock.xlsm',digest:hash('orders-first-stock'),sheetName:'daily',asOfDate:context.asOfDate,stockRows:[product,bulk].map((p,index)=>({...p,bagWeightKg:index?null:50,strategy:'mts',targetQuantity:index?0:20,needsReview:false,medication:'',fmrOmed:'',opening:index?10:30,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:index?10:30}))}],reconcile:false,reason:''});
    browser=await chromium.launch({headless:true,...(!existsSync(chromium.executablePath())?{channel:'chrome'}:{})});
    page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Kuala_Lumpur'});
    page.setDefaultTimeout(15000);page.on('dialog',dialog=>dialog.accept());
    const errors=[];page.on('pageerror',error=>errors.push(error.message));


    const btn=(name,root=page)=>root.getByRole('button',{name,exact:true});
    const row=(i,product,quantity)=>({...product,quantity,deliveryDate:dates[i],doNo:'TEST-'+i,soldToParty:'Test buyer',shipToParty:'Test farm',deliveryLeadDays:null,remark:'',daysOutstanding:null,medication:'',fmrOmed:''});
    const sap=(name,rows)=>command({type:'data.importBatch',inputs:[{fileName:name+'.xlsx',sheetName:'Orders',asOfDate:context.asOfDate,digest:hash(name),rows}]});
    const rows=[row(0,product,100),row(1,product,10),row(2,product,10),{...row(2,bulk,4.5),doNo:'BULK'}];
    await sap('initial',rows);
    await require('./confirm-bulk-fixture.cjs').confirmBulkFixture(json, command);
    await sap('partial',[rows[0],rows[2]]);
    await page.goto(base+'/#/data');
    await btn('SAP follow-up').click();
    await page.getByText(/SAP follow-up · 1/).waitFor();
    await page.getByLabel('Verify TEST-1').check();
    await page.getByLabel('Verification reason').fill('Customer confirmed');
    await btn('Verify selected (1)').click();
    await page.getByText('No missing orders match.').waitFor();
    await btn('Stock').click();await page.getByRole('tab',{name:'Forecast'}).click();
    await btn('Plan replenishment').waitFor();
    await page.screenshot({path:output+'/forecast.png'});
    assert.match(await page.locator('.forecast-warning').innerText(),/110 Bags/);
    await btn('Plan replenishment').click();
    const editor=page.getByRole('dialog');await editor.waitFor();
    assert.ok(await editor.locator('input[type=number]').evaluateAll(els=>els.some(el=>el.value==='110')));
    assert.equal((await json('/api/workspace')).state.jobs.length,0);
    await btn('Add to planning',editor).click();await editor.waitFor({state:'hidden'});
    const saved=(await json('/api/workspace')).state.jobs[0];
    assert.equal(saved.productionPurpose,'mts');assert.equal(saved.bagCount,110);
    await page.getByText('At risk only (0)').waitFor();
    await btn('Orders',page.getByRole('navigation',{name:'Main navigation'})).click();
    await btn('Collection').click();
    await btn('Collect all available').click();
    await page.getByLabel('Collect TEST-0 Bags').fill('15');
    await page.getByLabel('Vehicle number').fill('QA-12');
    await page.getByLabel('Remarks',{exact:true}).fill('Fictional trip');
    await page.screenshot({path:output+'/collection.png'});
    await btn('Review collection').click();await btn('Confirm collection').click();
    await page.getByText(/2 collection records/).waitFor();
    assert.equal(await page.getByText('QA-12',{exact:true}).count(),2);
    const download=page.waitForEvent('download');await btn('Excel').click();
    const file=await download;
    const Excel=require('exceljs'),book=new Excel.Workbook();
    await book.xlsx.readFile(await file.path());assert.equal(book.worksheets[0].rowCount,3);
    assert.equal(book.worksheets[0].getCell('J2').value,'QA-12');
    await page.evaluate(()=>window.print=()=>{window.printed=document.querySelector('.collection-print')?.innerText;window.dispatchEvent(new Event('afterprint'));});
    await btn('Print / PDF').click();await page.waitForFunction(()=>window.printed?.includes('QA-12'));
    assert.deepEqual(errors,[]);
    console.log('PASS SAP absence verification, stock forecast, editable replenishment, multi-order collection and filtered Excel / print.');
  } catch(error) {
    if(page)await page.screenshot({path:output+'/failure.png',fullPage:true}).catch(()=>{});
    throw error;
  } finally {
    if(browser)await browser.close();
    await command({type:'workspace.restore',backup:original});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
