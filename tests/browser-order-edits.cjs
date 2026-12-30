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
const output = 'output/playwright/order-edits';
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
    await command({type:'inventory.importStockReports',reports:[{fileName:'fictional-stock.xlsm',digest:hash('orders-first-stock'),sheetName:'daily',asOfDate:context.asOfDate,stockRows:[product,bulk].map((p,index)=>({...p,bagWeightKg:index?null:50,strategy:'mto',targetQuantity:0,needsReview:false,medication:'',fmrOmed:'',opening:0,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:0}))}],reconcile:false,reason:''});
    browser=await chromium.launch({headless:true,...(!existsSync(chromium.executablePath())?{channel:'chrome'}:{})});
    page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Kuala_Lumpur'});
    page.setDefaultTimeout(15000);page.on('dialog',dialog=>dialog.accept());
    const errors=[];page.on('pageerror',error=>errors.push(error.message));


    const btn=(name,root=page)=>root.getByRole('button',{name,exact:true});
    await page.goto(base+'/#/data');

    async function file(item,doNo,name,qty,duplicate=false){
      const book=new (require('exceljs').Workbook)(), sheet=book.addWorksheet('Sheet1');
      sheet.addRow(['Delivery','Goods movement stat.','Goods Issue Date','Name of sold-to party','Name of the ship-to party','Material','Description','Delivery quantity','Sales Unit']);
      const line=(id,p,n,day)=>sheet.addRow([id,'A',new Date(day+'T00:00:00Z'),'Test buyer','Test farm',p.materialCode,p.description,n,p.unit]);
      line(doNo,item,qty,dates[2]);
      line(doNo+'-OLD',item,qty,context.asOfDate);
      if(duplicate)line('QA-BAGS',product,120,dates[2]);
      return {name,mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(await book.xlsx.writeBuffer())};
    }
    const pair=[await file(product,'QA-BAGS','bags.xlsx',120),await file(bulk,'QA-BULK','bulk.xlsx',6,true)];
    const review=async files=>{
      await btn('Import Excel').click();
      const modal=page.getByRole('dialog',{name:'Import Excel'});
      await modal.getByRole('button',{name:/SAP orders/}).click();
      await modal.getByLabel('Excel order file').setInputFiles(files);
      return modal;
    };
    const invalid=await file({...bulk,materialCode:true},'QA-BAD','bad.xlsx',5);
    const modal=await review([pair[0],invalid]);
    await modal.getByText(/F2: Material/).first().waitFor();
    assert.ok(await btn('Review import').isDisabled());
    assert.equal((await json('/api/backup')).sourceData.orders.length,0);
    await modal.getByLabel('Excel order file').setInputFiles([pair[0],await file(product,'QA-BAGS','conflict.xlsx',140)]);
    await modal.getByText(/Conflicting DO/).waitFor();
    assert.ok(await btn('Review import').isDisabled());
    const drop = await page.evaluateHandle(files=>{
      const transfer=new DataTransfer();
      for(const file of files)transfer.items.add(new File([Uint8Array.from(atob(file.data),c=>c.charCodeAt(0))],file.name,{type:file.mimeType}));
      return transfer;
    },pair.map(({name,mimeType,buffer})=>({name,mimeType,data:buffer.toString('base64')})));
    await modal.locator('.sap-drop').dispatchEvent('drop',{dataTransfer:drop});
    await drop.dispose();
    await btn('Review import').click();
    const summary=modal.getByRole('table',{name:'Combined SAP orders'});
    await summary.getByText('New',{exact:true}).waitFor();
    assert.deepEqual(await summary.locator('tbody tr').first().locator('td').allTextContents(),['3','1','1','1','0','0','0']);
    await modal.screenshot({path:output+'/pair.png'});
    await modal.getByRole('checkbox',{name:/I reviewed/}).check();
    await btn('Confirm import').click();
    await modal.waitFor({state:'hidden'});
    await btn('QA-BAGS').waitFor();
    await require('./confirm-bulk-fixture.cjs').confirmBulkFixture(json, command);
    const backup=await json('/api/backup');
    assert.equal(backup.sourceData.orders.length,2);
    const ref=backup.sourceData.orders.find(o=>o.doNo==='QA-BAGS');
    const plan=await command({type:'job.createFromSources',input:{orders:[{sourceOrderId:ref.id,sourceOrderVersion:ref.latestVersion,plannedQuantity:120}],date:dates[2],lineId:'PM1',bin:'Q',remarks:''}});
    const id=plan.state.jobs[0].id;
    await page.reload();
    await btn('Quick edit').click();
    const quick=page.getByRole('dialog',{name:'Quick edit'});
    assert.ok(await quick.getByLabel(/Medication for QA-BAGS/).isDisabled());
    const remarks=quick.locator('[data-field="notes"]');
    await remarks.first().focus();
    await page.keyboard.press('Enter');
    assert.ok(await remarks.nth(1).evaluate(el=>document.activeElement===el));
    const note=quick.getByLabel(/Remark for QA-BAGS/);
    const beforeEdit=await json('/api/backup');
    await note.fill('Do not save');
    await quick.getByLabel(/Goods Issue Date for QA-BAGS/).fill(dates[0]);
    await btn('Cancel',quick).click();
    await quick.waitFor({state:'hidden'});
    await btn('Quick edit').click();
    await note.waitFor();
    assert.equal(await note.inputValue(),'');
    assert.equal(await quick.getByLabel(/Goods Issue Date for QA-BAGS/).inputValue(),dates[2]);
    assert.ok(await btn('Save changes',quick).isDisabled());
    const cancelled=await json('/api/backup');
    assert.deepEqual(cancelled.sourceData,beforeEdit.sourceData);
    assert.deepEqual(cancelled.planning.jobs,beforeEdit.planning.jobs);
    assert.deepEqual(cancelled.inventory,beforeEdit.inventory);
    await note.fill('Temporary draft');
    await btn('Keep draft & close',quick).click();
    await btn('Quick edit').click();
    await btn('Discard draft',quick).click();
    await note.waitFor();
    assert.equal(await note.inputValue(),'');
    await note.fill('Keep this note');
    await note.press('Control+z');assert.equal(await note.inputValue(),'');
    await note.press('Control+y');assert.equal(await note.inputValue(),'Keep this note');
    await quick.getByLabel(/Goods Issue Date for QA-BAGS/).fill(dates[0]);
    await quick.getByLabel(/Medication for QA-BULK/).fill('M1');
    await quick.getByLabel(/FMR .* for QA-BULK/).fill('Special');
    assert.ok(await btn('Save changes').isDisabled());
    await quick.getByLabel(/Reason for Issue Date/).fill('Customer called');
    await page.reload();await btn('Quick edit').click();
    await btn('Restore draft').click();
    await quick.getByLabel(/Reason for Issue Date/).waitFor();
    assert.equal(await note.inputValue(),'Keep this note');
    await command({type:'data.setOrderNotes',sourceOrderId:ref.id,notes:'Concurrent update'});
    await btn('Check latest values').click();
    await btn('Keep mine').waitFor();
    assert.equal(await quick.locator('.field-conflict').count(),1);
    assert.equal(await quick.getByLabel(/Medication for QA-BULK/).inputValue(),'M1');
    await btn('Use latest').click();
    assert.equal(await note.inputValue(),'Concurrent update');
    assert.equal(await quick.getByLabel(/Medication for QA-BULK/).inputValue(),'M1');
    await quick.getByRole('button',{name:/Undo/}).click();
    await btn('Keep mine').click();
    await quick.screenshot({path:output+'/quick.png'});
    await page.setViewportSize({width:390,height:844});
    assert.ok(await quick.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await quick.locator('.edit-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await quick.screenshot({path:output+'/mobile.png'});
    await page.setViewportSize({width:1366,height:900});
    await btn('Save changes').click();
    await quick.waitFor({state:'hidden'});
    await btn('Quick edit').click();
    await note.waitFor();
    assert.equal(await note.inputValue(),'Keep this note');
    assert.ok(await btn('Save changes',quick).isDisabled());
    await btn('Cancel',quick).click();
    await quick.waitFor({state:'hidden'});
    const inventory=(await json('/api/inventory/orders')).orders;
    assert.equal(inventory.find(r=>r.doNo==='QA-BAGS').manualNotes,'Keep this note');
    assert.equal(inventory.find(r=>r.doNo==='QA-BULK').medication,'M1');
    assert.equal(inventory.find(r=>r.doNo==='QA-BULK').fmrOmed,'Special');
    await page.locator('.issue-review .issue-late').waitFor();
    await btn('Planning board').click();
    await btn('Review affected planning').click();
    const dialog=page.getByRole('dialog',{name:'Review affected planning'});
    await dialog.getByLabel('Planning date',{exact:true}).fill(dates[0]);
    await dialog.getByRole('combobox',{name:'PM',exact:true}).selectOption('PM2');
    await dialog.screenshot({path:output+'/review.png'});
    await btn('Confirm move').click();
    await dialog.waitFor({state:'hidden'});
    const result=await json('/api/backup');
    const job=result.planning.jobs.find(j=>j.id===id);
    assert.equal(job.date,dates[0]);assert.equal(job.lineId,'PM2');
    assert.equal((job.sourceAllocations?.[0]??job).sourceSnapshot.deliveryDate,dates[0]);
    await command({type:'workspace.restore',backup:result});
    await page.goto(base+'/#/data');
    await review(pair);
    await btn('Review import').click();
    await summary.getByText('New',{exact:true}).waitFor();
    assert.equal(await summary.locator('tbody tr').first().locator('td').nth(3).innerText(),'0');
    assert.deepEqual(errors,[]);
    console.log('PASS SAP pair conflict, duplicate, exclusions and repeat, quick edit, issue review, reschedule and backup restore');
  } catch(error) {
    if(page)await page.screenshot({path:output+'/failure.png',fullPage:true}).catch(()=>{});
    throw error;
  } finally {
    if(browser)await browser.close();
    await command({type:'workspace.restore',backup:original});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
