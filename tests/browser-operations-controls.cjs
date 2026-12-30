// Fictional records only; all mutations require an explicitly disposable database.
const {chromium}=require('playwright');
const {existsSync}=require('node:fs');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const ExcelJS=require('exceljs');
const base=process.env.BROWSER_BASE_URL,db=process.env.TEST_DATABASE_URL;
if(!base||!db||process.env.BROWSER_ALLOW_REPLACE!=='1'||!['localhost','127.0.0.1'].includes(new URL(base).hostname)||!['localhost','127.0.0.1'].includes(new URL(db).hostname)||!new URL(base).port||['80','8080'].includes(new URL(base).port)||new URL(db).port==='5434'||!/test/i.test(new URL(db).pathname))throw Error('Use an isolated browser test server and database.');
const output=path.resolve('output/playwright/operations-controls');
const hash=value=>createHash('sha256').update(value).digest('hex');
const json=async route=>{const response=await fetch(base+route),data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
const command=async command=>{const ws=await json('/api/workspace');const response=await fetch(base+'/api/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:ws.revision,commandId:randomUUID(),command})});const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
const mytInput=date=>new Date(date.getTime()+8*3600000).toISOString().slice(0,16);
(async()=>{
 await fs.mkdir(output,{recursive:true});const original=await json('/api/backup');let browser;
 try{
  const clean={...original,planning:{...original.planning,jobs:[],events:[],settings:{...original.planning.settings,dayStart:'00:00',availableHours:24,calendarHistory:undefined,calendarCutover:undefined,workingHoursOverrides:undefined,downtime:[]}},handoverNotes:{notes:[]}};
  for(const key of ['sourceData','inventory','productionProgress','baselineHistory','dailyPlanning'])clean[key]=Object.fromEntries(Object.keys(original[key]).map(name=>[name,[]]));
  await command({type:'workspace.restore',backup:clean});
  const context=await json('/api/data/import-context'),material='7.9999999522000',description='FS 5220 FICTIONAL BULK';
  await command({type:'inventory.importStockReports',reports:[{fileName:'fictional-controls-stock.xlsm',digest:hash('controls-stock'),sheetName:'daily',asOfDate:context.asOfDate,stockRows:[{materialCode:material,description,unit:'MT',bagWeightKg:null,strategy:'mto',targetQuantity:0,needsReview:false,opening:100,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:100,medication:'',fmrOmed:''}]}],reconcile:false,reason:''});
  const file=path.join(output,'fictional-controls-orders.xlsx'),book=new ExcelJS.Workbook(),sheet=book.addWorksheet('bulk order');
  sheet.addRow(['Delivery','Goods movement stat.','Goods Issue Date','Name of sold-to party','Name of the ship-to party','Material','Description','Delivery quantity','Sales Unit']);
  sheet.addRow(['FICTION-OWN-PRODUCTION','A',new Date(context.targetIssueDate+'T00:00:00Z'),'Fictional buyer','Fictional farm',material,description,10,'MT']);await book.xlsx.writeFile(file);
  browser=await chromium.launch({headless:true,...(!existsSync(chromium.executablePath())?{channel:'chrome'}:{})});
  const page=await browser.newPage({viewport:{width:1366,height:900},timezoneId:'Asia/Kuala_Lumpur',reducedMotion:'reduce'});page.setDefaultTimeout(15000);page.on('dialog',dialog=>dialog.accept());const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base+'/#/data');await page.getByRole('button',{name:'Import Excel',exact:true}).click();
  let dialog=page.getByRole('dialog',{name:'Import Excel',exact:true});await dialog.getByRole('button',{name:/SAP orders/}).click();
  const stockChoice=dialog.getByRole('checkbox',{name:'Use existing stock to fulfil new orders',exact:true});assert.equal(await stockChoice.isChecked(),true);await stockChoice.uncheck();
  await dialog.getByLabel('Excel order file',{exact:true}).setInputFiles(file);await dialog.getByRole('button',{name:'Review import',exact:true}).click();await dialog.getByRole('checkbox',{name:/I reviewed the new orders/}).waitFor();
  await page.screenshot({path:path.join(output,'import-choice.png')});await dialog.getByRole('checkbox',{name:/I reviewed the new orders/}).check();await dialog.getByRole('button',{name:'Confirm import',exact:true}).click();await dialog.waitFor({state:'hidden'});
  const pending=(await json('/api/inventory/orders')).orders[0];
  assert.equal(pending.planningEligible,false);
  assert.equal(pending.reserved,0);
  await require('./confirm-bulk-fixture.cjs').confirmBulkFixture(json,command);
  let orders=(await json('/api/inventory/orders')).orders;assert.equal(orders.length,1);assert.equal(orders[0].useExistingStock,false);assert.equal(orders[0].reserved,0);assert.equal(orders[0].netToPlan,10);
  await command({type:'job.create',input:{date:context.asOfDate,lineId:'PM2',orderNo:'FICTION-TIME-CORRECTION',productCode:'5999',description:'FS 5999 FICTIONAL',bin:'QA',mode:'bulk',bagCount:null,quantityMt:1,remarks:''}});
  let ws=await json('/api/workspace'),job=ws.state.jobs.find(job=>job.orderNo==='FICTION-TIME-CORRECTION');await command({type:'job.start',jobId:job.id});await command({type:'job.complete',jobId:job.id,actualQuantityMt:1});
  await page.goto(base+'/#/planning');await page.reload();
  // Open via the real board; no implementation-only state injection.
  await page.locator(`[data-job-id="${job.id}"]`).first().waitFor();await page.locator(`[data-job-id="${job.id}"] :is(.hplan-card-open,.production-list-open)`).first().click();
  await page.getByRole('button',{name:'Correct actual times',exact:true}).click();dialog=page.getByRole('dialog',{name:'Correct actual production times',exact:true});
  const correctedStart=mytInput(new Date(Date.now()-3600000)),correctedEnd=mytInput(new Date(Date.now()-1800000));
  await dialog.getByLabel('Actual start (MYT)',{exact:true}).fill(correctedStart);await dialog.getByLabel('Actual end (MYT)',{exact:true}).fill(correctedEnd);await dialog.getByLabel('Reason for time correction',{exact:true}).fill('Fictional check: Start and Done were pressed late.');
  await page.screenshot({path:path.join(output,'time-correction.png')});await dialog.getByRole('button',{name:'Save corrected times',exact:true}).click();await dialog.waitFor({state:'hidden'});
  job=(await json('/api/workspace')).state.jobs.find(item=>item.id===job.id);assert.equal(mytInput(new Date(job.actualStart)),correctedStart);assert.equal(mytInput(new Date(job.actualEnd)),correctedEnd);assert.equal(job.actualQuantityMt,1);
  await page.locator('.job-drawer').getByRole('button',{name:'Close production details',exact:true}).click();await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('tab',{name:'Backup & recovery',exact:true}).click();await page.getByRole('button',{name:'Delete existing data',exact:true}).click();dialog=page.getByRole('dialog',{name:'Delete existing business data?',exact:true});
  assert.equal(await dialog.getByRole('button',{name:'Delete business data',exact:true}).isDisabled(),true);await dialog.getByLabel('Reason for deleting data',{exact:true}).fill('Fictional QA reset, preserve configuration.');await dialog.getByLabel('Type DELETE to confirm',{exact:true}).fill('DELETE');await dialog.getByRole('checkbox',{name:/I understand this deletes/}).check();
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(output,'delete-mobile.png')});const before=await json('/api/backup');
  await dialog.getByRole('button',{name:'Delete business data',exact:true}).click();await dialog.waitFor({state:'hidden'});const after=await json('/api/backup');
  assert.equal(after.schemaVersion,10);assert.equal(after.planning.jobs.length,0);assert.equal(after.sourceData.orders.length,0);assert.equal(after.inventory.ledger.length,0);assert.deepEqual(after.inventory.items,before.inventory.items);assert.deepEqual(after.planning.settings,before.planning.settings);assert.deepEqual(after.planning.catalog,before.planning.catalog);
  const previous=await json('/api/backup/previous');assert.equal(previous.planning.jobs.length,before.planning.jobs.length);assert.deepEqual(previous.inventory,before.inventory);assert.deepEqual(errors,[]);
  console.log('PASS optional SAP stock reservation, actual-time edit without output replay, protected configuration-preserving clear/recovery and 390px modal layout');
 }finally{await browser?.close();await command({type:'workspace.restore',backup:original});}
})().catch(error=>{console.error(error);process.exitCode=1;});
