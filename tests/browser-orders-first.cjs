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
const output = 'output/playwright/orders-first';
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
    const row=(p,doNo,date,quantity)=>({...p,doNo,deliveryDate:date,soldToParty:'Fictional buyer',shipToParty:'Fictional buyer',quantity,deliveryLeadDays:null,remark:'',daysOutstanding:null,medication:'',fmrOmed:''});
    await command({type:'data.importBatch',inputs:[{fileName:'fictional-sap.xlsx',sheetName:'bag order',digest:hash('orders-first-ui'),asOfDate:context.asOfDate,rows:[row(product,'QA-ORDER',dates[0],2000),row(blocked,'QA-REVIEW',dates[1],250)]}]});
    browser=await chromium.launch({headless:true,...(!existsSync(chromium.executablePath())?{channel:'msedge'}:{})});
    page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Kuala_Lumpur'});
    page.setDefaultTimeout(15000);page.on('dialog',dialog=>dialog.accept());
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(base);await page.getByRole('button',{name:'Planning board',exact:true}).click();
    await page.getByRole('button',{name:'Generate planning',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Generate planning draft',exact:true});
    assert.equal(await dialog.getByRole('radio',{name:/^Orders first/}).isChecked(),true);
    assert.equal(await dialog.getByRole('radio',{name:/^Preference first/}).count(),1);
    assert.equal(await dialog.getByRole('radio',{name:/^Balance capacity/}).count(),1);
    await dialog.getByLabel(`Issue date ${dates[1]}`,{exact:true}).check();
    const warning=dialog.getByRole('status',{name:'Orders needing review'});
    await warning.waitFor();assert.match(await warning.innerText(),/250 Bags/);
    await warning.locator('summary').click();assert.match(await warning.innerText(),/QA-REVIEW/);
    await dialog.getByLabel('Plan from',{exact:true}).fill(dates[0]);
    await dialog.getByLabel('Plan through',{exact:true}).fill(dates[1]);
    await dialog.getByLabel(`Issue date ${dates[0]}`,{exact:true}).check();
    await dialog.getByLabel('Include stock replenishment',{exact:true}).uncheck();
    const pending=page.waitForResponse(r=>r.url().endsWith('/api/inventory/draft')&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'Generate draft',exact:true}).click();
    const response=await pending;assert.equal(response.status(),200);const preview=await response.json();
    assert.equal(preview.request.planningMode,'orders-first');assert.ok(preview.jobs.length>1);
    assert.ok(preview.jobs.every(j=>j.productionPurpose==='mto'));
    const summary=dialog.getByRole('region',{name:'New production summary'});await summary.waitFor();
    assert.match(await summary.innerText(),/100\.000/);
    const first=preview.jobs[0],quantity=dialog.getByLabel(`Quantity ${first.draftId}`,{exact:true});
    await quantity.fill(String(first.quantity-10));await quantity.blur();
    await page.waitForFunction(()=>document.querySelector('.draft-production-summary').textContent.includes('99.500'));
    assert.match(await summary.innerText(),/0\.500/);
    await dialog.locator('.editor-body').evaluate(el=>el.scrollTop=0);
    await page.screenshot({path:output+'/desktop.png',fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await dialog.locator('.editor-body').evaluate(el=>el.scrollTop=0);
    await page.screenshot({path:output+'/mobile.png',fullPage:true});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.setViewportSize({width:1366,height:900});
    await dialog.getByRole('button',{name:'Open Orders to review',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    const draft=await page.evaluate(()=>Object.entries(localStorage).find(([key])=>key.includes('planning-draft')));
    assert.ok(draft);assert.match(draft[1],/orders-first/);
    assert.equal((await json('/api/workspace')).state.jobs.length,0,'Opening review does not save production');
    assert.deepEqual(errors,[]);
    console.log('PASS default orders-first, legacy choices, review-only date, excluded quantity, editable totals, responsive layout and saved review navigation.');
  } catch(error) {
    if(page)await page.screenshot({path:output+'/failure.png',fullPage:true}).catch(()=>{});
    throw error;
  } finally {
    if(browser)await browser.close();
    await command({type:'workspace.restore',backup:original});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
