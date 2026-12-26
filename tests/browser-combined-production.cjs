const { selectIssueDatesThrough } = require('./issue-date-selection.cjs');
const { historicalFixtureCommand } = require('./historical-fixture.cjs');
const {planningAction}=require('./planning-actions.cjs');
// Fictional data only. This suite refuses production and restores its isolated workspace.
const { chromium } = require('playwright');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const ExcelJS = require('exceljs');
const base = process.env.BROWSER_BASE_URL;
if (!base || process.env.BROWSER_ALLOW_REPLACE !== '1' || !['127.0.0.1','localhost'].includes(new URL(base).hostname) || new URL(base).port === '8080') throw Error('An isolated loopback test server is required.');
const output = path.resolve('output/playwright/combined-production');
const json = async route => {const r = await fetch(base+route); const data=await r.json(); assert.equal(r.status,200,JSON.stringify(data)); return data;};
const command = async command => { const fixture = await historicalFixtureCommand(base, command); if (fixture) return fixture; const {revision}=await json('/api/workspace');const r=await fetch(base+'/api/commands',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({commandId:randomUUID(),expectedRevision:revision,command})});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
const wait = async fn => {for(let i=0;i<100;i++){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Saved state did not arrive');};
const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur'}).format(new Date());
const tomorrow = new Date(Date.parse(today+'T12:00:00Z')+86400000).toISOString().slice(0,10);
const later = new Date(Date.parse(today+'T12:00:00Z')+172800000).toISOString().slice(0,10);
const yesterday = new Date(Date.parse(today+'T12:00:00Z')-86400000).toISOString().slice(0,10);
const material='7.0000099522000';
const sourceRows = [10,20,5,6,7].map((quantity,i)=>({doNo:`QA-COMB-${i+1}`,deliveryDate:i<2?tomorrow:later,soldToParty:`Fictional customer ${i+1}`,shipToParty:`Fictional farm ${i+1}`,materialCode:material,description:'FS 5220 FICTIONAL FEED IN BULK',quantity,unit:'MT',deliveryLeadDays:1,remark:'',daysOutstanding:0,medication:'',fmrOmed:''}));
sourceRows.push({...sourceRows[0],doNo:'QA-OTHER-MATERIAL',materialCode:'7.0000000522000',quantity:4});
const sourceInput={fileName:'fictional-combined.xlsx',sheetName:'SAP',digest:'a'.repeat(64),asOfDate:yesterday,rows:sourceRows};
const sources = job => job.sourceAllocations || (job.sourceOrderId?[{sourceOrderId:job.sourceOrderId,sourceSnapshot:job.sourceSnapshot,plannedQuantity:job.quantityMt}]:[]);
(async()=>{
 await fs.mkdir(output,{recursive:true});const backup=await json('/api/backup');let browser,page;
 try {
  await command({type:'workspace.restore',backup:{...backup.planning,jobs:[],events:[],settings:{...backup.planning.settings,workingHoursOverrides:undefined,calendarHistory:undefined,calendarCutover:undefined,dayStart:'07:00',availableHours:12,linePreferences:{enabled:false,defaultPreferredLines:['PM3'],rules:[]},downtime:[]}}});
  await command({type:'inventory.importBaseline',input:{fileName:'fictional-stock.xlsm',digest:'b'.repeat(64),asOfDate:yesterday,includeBaseline:true,orders:[sourceInput],items:[{materialCode:material,description:sourceRows[0].description,unit:'MT',bagWeightKg:null,strategy:'mto',targetQuantity:0,needsReview:false,opening:0,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:0,medication:'',fmrOmed:''}],annotations:[],packingBinTotal:null}});
  browser=await chromium.launch({headless:true,...(!existsSync(chromium.executablePath())?{channel:'chrome'}:{})});
  page=await browser.newPage({viewport:{width:1366,height:900},acceptDownloads:true,timezoneId:'Asia/Kuala_Lumpur',reducedMotion:'reduce'});page.setDefaultTimeout(15000);page.on('dialog',dialog=>dialog.accept());
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/#/planning');await planningAction(page, 'Plan from Orders');
  await page.getByRole('button',{name:'QA-COMB-1',exact:true}).click();let dialog=page.getByRole('dialog',{name:/^Plan production from orders?$/});await dialog.waitFor();
  await dialog.getByLabel('Planning date',{exact:true}).fill(tomorrow);
  await dialog.getByRole('button',{name:'Add same-product order',exact:true}).click();
  await page.getByLabel('Search order data',{exact:true}).fill('');
  const other=page.locator('tr').filter({has:page.getByRole('button',{name:'QA-OTHER-MATERIAL',exact:true})});
  await other.waitFor();assert.equal(await other.getByRole('button',{name:'QA-OTHER-MATERIAL',exact:true}).isDisabled(),true);
  await page.getByRole('button',{name:'QA-COMB-2',exact:true}).click();await dialog.waitFor();
  assert.equal(await dialog.getByLabel('Production quantity QA-COMB-1',{exact:true}).inputValue(),'10');
  assert.equal(await dialog.getByLabel('Production quantity QA-COMB-2',{exact:true}).inputValue(),'20');
  for(const viewport of [{width:390,height:844},{width:320,height:760},{width:1366,height:900}]){
   await page.setViewportSize(viewport);assert.ok(await dialog.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight+1;}));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.screenshot({path:path.join(output,`multi-order-plan-${viewport.width}.png`)});
  }
  await dialog.getByRole('button',{name:'Add to planning',exact:true}).click();await dialog.waitFor({state:'hidden'});
  let state=(await json('/api/workspace')).state;const group=state.jobs.find(j=>sources(j).length===2&&j.status==='pending');assert.ok(group);assert.equal(group.quantityMt,30);
  const card=page.locator(`[data-job-id="${group.id}"]`);await card.waitFor();assert.equal(await card.locator('.hplan-code-full').innerText(),'5220');assert.doesNotMatch(await card.innerText(),/7\.0000/);
  await card.locator('.hplan-card-open').click();const drawer=page.getByRole('dialog',{name:'5220',exact:true});await drawer.waitFor();
  assert.equal(await drawer.locator('.drawer-material-code').innerText(),material);
  const allocations=drawer.getByLabel('Production order allocations');for(const [doNo,customer,quantity] of [['QA-COMB-1','Fictional farm 1','10.000 MT'],['QA-COMB-2','Fictional farm 2','20.000 MT']]){const row=allocations.locator('.production-order-row').filter({hasText:doNo});assert.ok((await row.innerText()).includes(customer));assert.ok((await row.innerText()).includes(quantity));}
  await allocations.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,'combined-card-details.png'),animations:'disabled'});
  assert.equal(await allocations.locator('thead th').count(),4);
  const columns=await allocations.locator('tbody tr').evaluateAll(rows=>rows.map(row=>[...row.cells].map(cell=>{const r=cell.getBoundingClientRect();return {left:r.left,right:r.right};})));
  assert.equal(columns.length,2);assert.equal(columns[0].length,4);assert.deepEqual(columns[0],columns[1],'Order identity, delivery and quantities align in shared columns');
  const actions=drawer.getByRole('group',{name:'Production actions',exact:true});
  for(const viewport of [{width:1366,height:650},{width:390,height:844},{width:320,height:760}]){
   await page.setViewportSize(viewport);
   assert.ok(await allocations.locator('table').evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1;}),'Allocation table fits without horizontal scrolling');
   for(const bottom of [false,true]){
    await drawer.locator('.drawer-body').evaluate((el,bottom)=>{el.scrollTop=bottom?el.scrollHeight:0;},bottom);
    assert.ok(await actions.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;}),'Production actions stay in view while body scrolls');
    assert.ok((await actions.getByRole('button',{name:'Start production',exact:true}).boundingBox()).height>=44);
    assert.ok(await actions.evaluate(el=>{const r=el.getBoundingClientRect();const toast=document.querySelector('.production-toast')?.getBoundingClientRect();return !toast||toast.bottom<=r.top||toast.top>=r.bottom;}),'Feedback does not cover execution actions');
   }
   await page.screenshot({path:path.join(output,`fixed-actions-${viewport.width}.png`)});
  }
  await page.setViewportSize({width:1366,height:650});
  await drawer.getByRole('button',{name:'Start production',exact:true}).click();await wait(async()=>(await json('/api/workspace')).state.jobs.find(j=>j.id===group.id).status==='running');
  const beforeShortcut=(await json('/api/backup')).inventory.ledger;
  await actions.getByRole('button',{name:'Record quantity',exact:true}).click();
  await wait(()=>drawer.getByLabel('New quantity (MT)',{exact:true}).evaluate(el=>el===document.activeElement));
  assert.deepEqual((await json('/api/backup')).inventory.ledger,beforeShortcut,'Quantity shortcut only focuses the receipt form');
  await drawer.getByLabel('New quantity (MT)',{exact:true}).fill('8');await drawer.getByRole('button',{name:'Record production quantity',exact:true}).click();await wait(async()=>(await json('/api/inventory')).items.find(i=>i.materialCode===material).totalOnHand===8);
  let progress=(await json('/api/inventory/orders')).orders;let o1=progress.find(o=>o.doNo==='QA-COMB-1'),o2=progress.find(o=>o.doNo==='QA-COMB-2');assert.equal(o1.produced,8);assert.equal(o2.produced,0);
  await actions.getByRole('button',{name:'Mark as done',exact:true}).click();
  const finalQuantity=drawer.getByLabel('Actual quantity (MT)',{exact:true}),confirm=actions.getByRole('button',{name:'Confirm done',exact:true});
  await wait(()=>finalQuantity.evaluate(el=>el===document.activeElement));
  await finalQuantity.fill('');await wait(()=>confirm.isDisabled());await finalQuantity.fill('-1');await wait(()=>confirm.isDisabled());
  await finalQuantity.fill('1.001');await wait(()=>confirm.isDisabled());await drawer.getByText(/below recorded receipts/).waitFor();
  await finalQuantity.fill('8.0001');await confirm.click();assert.equal(await finalQuantity.evaluate(el=>el.validity.stepMismatch),true);assert.equal((await json('/api/workspace')).state.jobs.find(j=>j.id===group.id).status,'running','External submit preserves native validation');
  await actions.getByRole('button',{name:'Cancel completion',exact:true}).click();await wait(()=>actions.getByRole('button',{name:'Mark as done',exact:true}).evaluate(el=>el===document.activeElement));
  await actions.getByRole('button',{name:'Mark as done',exact:true}).click();await finalQuantity.fill('25');
  for(const viewport of [{width:320,height:760},{width:390,height:844},{width:1366,height:650}]){await page.setViewportSize(viewport);assert.ok(await confirm.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&r.top>=0;}));await page.screenshot({path:path.join(output,`completion-actions-${viewport.width}.png`)});}
  await confirm.click();await wait(async()=>(await json('/api/workspace')).state.jobs.find(j=>j.id===group.id).status==='completed');
  progress=(await json('/api/inventory/orders')).orders;o1=progress.find(o=>o.doNo==='QA-COMB-1');o2=progress.find(o=>o.doNo==='QA-COMB-2');assert.equal(o1.produced,10);assert.equal(o2.produced,15);assert.equal((await json('/api/inventory')).items.find(i=>i.materialCode===material).totalOnHand,25);
  await drawer.getByRole('button',{name:'Close production details',exact:true}).click();
  console.log('PASS Multi-order selection, stable product isolation, short FS code, full details, responsive dialogs and single physical receipt attribution');
  const list=await json('/api/data');const three=list.items.find(o=>o.doNo==='QA-COMB-3'),four=list.items.find(o=>o.doNo==='QA-COMB-4'),five=list.items.find(o=>o.doNo==='QA-COMB-5');
  for(const order of [three,four,five])await command({type:'job.createFromSources',input:{orders:[{sourceOrderId:order.id,sourceOrderVersion:order.version,plannedQuantity:order.quantity}],date:tomorrow,lineId:'PM3',bin:'QA BIN',remarks:'Fictional run'}});
  const oldSnapshotBackup=await json('/api/backup');const legacyCards=oldSnapshotBackup.planning.jobs.filter(j=>[three,four,five].some(order=>sources(j).some(a=>a.sourceOrderId===order.id)));const legacyCard=legacyCards.find(j=>sources(j).some(a=>a.sourceOrderId===three.id));for(const card of legacyCards)for(const snapshot of [card.sourceSnapshot,...(card.sourceAllocations??[]).map(a=>a.sourceSnapshot)].filter(Boolean)){delete snapshot.deliveryDate;delete snapshot.soldToParty;delete snapshot.shipToParty;}await command({type:'workspace.restore',backup:oldSnapshotBackup});
  await page.reload();await page.getByRole('button',{name:/^Planning date:/}).click();await page.locator(`.calendar-day[data-date="${tomorrow}"]`).click();await page.locator(`[data-job-id="${legacyCard.id}"] .hplan-card-open`).click();let contextDrawer=page.getByRole('dialog',{name:'5220',exact:true});await contextDrawer.waitFor();
  let orderPanel=contextDrawer.getByLabel('Production order allocations');await orderPanel.getByText('Fictional farm 3',{exact:true}).waitFor();assert.ok((await orderPanel.boundingBox()).y<(await contextDrawer.getByRole('heading',{name:'Planned schedule',exact:true}).boundingBox()).y,'Order breakdown precedes schedule/actions');
  await contextDrawer.getByRole('button',{name:'Combine with other cards',exact:true}).click();let combine=page.getByRole('dialog',{name:'Combine production cards',exact:true});await combine.waitFor();assert.equal(await page.getByRole('dialog').count(),1);assert.equal(await combine.getByLabel('Combine QA-COMB-3',{exact:true}).isChecked(),true);assert.equal(await combine.getByLabel('Combine QA-COMB-3',{exact:true}).isDisabled(),true);assert.equal(await combine.locator('.combine-card-option').count(),3);
  for(const number of [3,4,5]){const option=combine.locator('.combine-card-option').filter({has:page.getByLabel(`Combine QA-COMB-${number}`,{exact:true})});await option.getByText(`Fictional farm ${number}`,{exact:true}).waitFor();assert.match(await option.innerText(),/Delivery \d/);}
  await page.keyboard.press('Escape');await contextDrawer.waitFor();assert.equal(await page.getByRole('dialog').count(),1);assert.equal(await contextDrawer.getByRole('button',{name:'Combine with other cards',exact:true}).evaluate(el=>el===document.activeElement),true);await contextDrawer.getByRole('button',{name:'Combine with other cards',exact:true}).click();await combine.waitFor();await combine.getByLabel('Combine QA-COMB-4',{exact:true}).check();
  await combine.getByRole('button',{name:'Combine selected cards',exact:true}).click();await combine.waitFor({state:'hidden'});await contextDrawer.waitFor();assert.equal(await contextDrawer.getByLabel('Production order allocations').locator('.production-orders-count').innerText(),'2 orders');
  await contextDrawer.getByRole('button',{name:'Combine with other cards',exact:true}).click();await combine.waitFor();await combine.getByLabel('Combine QA-COMB-5',{exact:true}).check();
  const mergeRequestIds=[];const loseMerge=async route=>{const request=route.request().postDataJSON();if(request.command.type==='job.combinePending'){mergeRequestIds.push(request.commandId);const response=await route.fetch();assert.equal(response.status(),200);await route.abort();return;}await route.continue();};await page.route('**/api/commands',loseMerge);
  await combine.getByRole('button',{name:'Combine selected cards',exact:true}).click();await combine.getByRole('button',{name:'Retry connection',exact:true}).waitFor();assert.equal(await combine.getByLabel('Combine QA-COMB-5',{exact:true}).isChecked(),true);await page.unroute('**/api/commands',loseMerge);const observeRetry=async route=>{const request=route.request().postDataJSON();if(request.command.type==='job.combinePending')mergeRequestIds.push(request.commandId);await route.continue();};await page.route('**/api/commands',observeRetry);await combine.getByRole('button',{name:'Retry connection',exact:true}).click();await combine.waitFor({state:'hidden'});await page.unroute('**/api/commands',observeRetry);assert.ok(mergeRequestIds.length>=3);assert.equal(new Set(mergeRequestIds).size,1);
  await page.locator(`[data-job-id="${legacyCard.id}"] .hplan-card-open`).click();await contextDrawer.waitFor();await contextDrawer.getByText('Fictional farm 3',{exact:true}).waitFor();
  state=(await json('/api/workspace')).state;const joined=state.jobs.find(j=>j.status==='pending'&&sources(j).some(a=>a.sourceOrderId===three.id));assert.equal(sources(joined).length,3);assert.equal(joined.quantityMt,18);assert.equal(state.jobs.filter(j=>j.status==='cancelled').length,2);orderPanel=contextDrawer.getByLabel('Production order allocations');assert.equal(await orderPanel.locator('.production-order-row').count(),3);assert.equal(await orderPanel.locator('.production-orders-count').innerText(),'3 orders');
  for(const viewport of [{width:1366,height:900},{width:390,height:844},{width:320,height:760}]){await page.setViewportSize(viewport);assert.ok(await contextDrawer.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth;}));await page.screenshot({path:path.join(output,`prominent-orders-${viewport.width}.png`),animations:'disabled'});}
  await contextDrawer.getByRole('button',{name:'Close production details',exact:true}).click();await page.setViewportSize({width:1366,height:900});
  await page.getByRole('button',{name:'Export',exact:true}).click();const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Excel report',exact:false}).click();const download=await downloadPromise;const exported=path.join(output,'combined-production.xlsx');await download.saveAs(exported);const book=new ExcelJS.Workbook();await book.xlsx.readFile(exported);const sheet=book.getWorksheet('Order allocations');assert.ok(sheet);assert.ok(sheet.rowCount>=5);assert.ok(sheet.getColumn('F').values.includes('QA-COMB-1'));assert.ok(sheet.getColumn('F').values.includes('QA-COMB-2'));
  assert.match(await page.locator('.print-report').innerText(),/QA-COMB-1/);assert.match(await page.locator('.print-report').innerText(),/QA-COMB-2/);
  console.log('PASS Existing-card combine retains cancelled originals and Excel/print lists all order shares without duplicating production totals');
  const saved=await json('/api/backup');await command({type:'workspace.restore',backup:saved});assert.deepEqual((await json('/api/workspace')).state.jobs.map(j=>sources(j)),saved.planning.jobs.map(j=>sources(j)));
  await page.reload();await page.getByRole('navigation',{name:'Main navigation',exact:true}).getByRole('button',{name:'Orders',exact:true}).click();await page.getByRole('button',{name:'Import Excel',exact:true}).click();
  const imported=path.join(output,'fictional-repeat.xlsx');const repeat=new ExcelJS.Workbook();const sap=repeat.addWorksheet('SAP');sap.addRow(['DO no','Delivery date','Sold to Party','Ship to Party','Material code','Description','Qty','Unit','Delivery lead days','Remark','Days of outstanding','Medication','FMR / OMED']);sap.addRow(['QA-COMB-1',tomorrow,'Changed customer','Changed farm',material,'FS 5101 CHANGED IN SAP',99,'MT',1,'OUT',1,'','']);sap.addRow(['QA-COMB-NEW',tomorrow,'Fictional new customer','Fictional new farm',material,'FS 5220 FICTIONAL FEED IN BULK',3,'MT',1,'',1,'','']);await repeat.xlsx.writeFile(imported);
  const importer=page.getByRole('dialog',{name:'Import Excel',exact:true});await importer.getByRole('button',{name:/SAP orders/}).click();await importer.getByLabel('Excel order file').setInputFiles(imported);await wait(()=>importer.getByRole('button',{name:'Review import',exact:true}).isEnabled());await importer.getByRole('button',{name:'Review import',exact:true}).click();await importer.getByLabel('Import preview summary').waitFor();assert.match(await importer.getByLabel('Import preview summary').innerText(),/1\s+New orders[\s\S]*1\s+Existing · Excel differs/);assert.match(await importer.getByLabel('Import changes').innerText(),/Saved · retained[\s\S]*Excel · queued for review/);
  await page.screenshot({path:path.join(output,'insert-only-import.png')});await importer.getByRole('checkbox',{name:/I reviewed/}).check();await importer.getByRole('button',{name:'Confirm import',exact:true}).click();await importer.waitFor({state:'hidden'});
  const after=await json('/api/backup');const old=saved.sourceData.orders.find(o=>o.id===o1.sourceOrderId);
  const {sapPresence,...retained}=after.sourceData.orders.find(o=>o.id===old.id);
  assert.deepEqual(retained,old);
  assert.deepEqual(sapPresence,{
    lastSeen:today,comparedOn:today,issueDate:tomorrow,unit:'MT',misses:0,
    fileKey:today+'|'+require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync(imported)).digest('hex')
  });
  assert.deepEqual(after.sourceData.versions.filter(v=>v.sourceOrderId===old.id),saved.sourceData.versions.filter(v=>v.sourceOrderId===old.id));assert.deepEqual(after.inventory.ledger,saved.inventory.ledger);assert.equal(after.sourceData.orders.length,saved.sourceData.orders.length+1);
  assert.deepEqual(errors,[]);console.log('PASS Existing changed SAP order is queued without overwrite, only new order inserted; grouped backup round-trip and ledger remain intact; no browser errors');
  await command({type:'workspace.restore',backup:{...backup.planning,jobs:[],events:[],settings:{...backup.planning.settings,workingHoursOverrides:undefined,calendarHistory:undefined,calendarCutover:undefined,dayStart:'07:00',availableHours:12,linePreferences:{enabled:false,defaultPreferredLines:['PM3'],rules:[]},downtime:[]}}});
  await command({type:'inventory.importBaseline',input:{fileName:'fictional-extra.xlsm',digest:'c'.repeat(64),asOfDate:yesterday,includeBaseline:true,orders:[{...sourceInput,rows:[{...sourceRows[0],doNo:'QA-EXTRA',quantity:100}]}],items:[{materialCode:material,description:sourceRows[0].description,unit:'MT',bagWeightKg:null,strategy:'mto',targetQuantity:0,needsReview:false,opening:30,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:30,medication:'',fmrOmed:''}],annotations:[],packingBinTotal:null}});
  const item=(await json('/api/inventory')).items[0];await command({type:'inventory.configure',itemId:item.itemId,patch:{defaultExtra:{type:'fixed',quantity:20}}});
  await page.goto(base+'/#/planning');await page.reload();await page.getByRole('button',{name:'Generate planning',exact:true}).click();const draft=page.getByRole('dialog',{name:'Generate planning draft',exact:true});await draft.getByRole('radio',{name:/^Preference first/}).check();await draft.getByLabel('Plan from',{exact:true}).fill(tomorrow);await draft.getByLabel('Plan through',{exact:true}).fill(tomorrow);await draft.getByRole('button',{name:'Generate draft',exact:true}).click();await draft.locator('.draft-edit-table tbody tr').first().waitFor();
  assert.equal(await draft.getByLabel('Quantity draft-1',{exact:true}).inputValue(),'90');await draft.getByRole('button',{name:'Edit orders draft-1',exact:true}).click();assert.equal(await draft.getByLabel('Stock extra draft-1',{exact:true}).inputValue(),'20');assert.equal(await draft.locator('summary').filter({hasText:'Unscheduled demand'}).count(),0);
  await draft.getByLabel('Stock extra draft-1',{exact:true}).fill('0');await draft.getByRole('button',{name:'Back to draft',exact:true}).click();const unscheduled=draft.locator('details').filter({has:page.locator('summary').filter({hasText:'Unscheduled demand'})});await unscheduled.locator('summary').click();assert.match(await unscheduled.innerText(),/Extra for stock[\s\S]*20\.000 MT/);await draft.getByRole('button',{name:'Edit orders draft-1',exact:true}).click();await draft.getByLabel('Stock extra draft-1',{exact:true}).fill('20');await draft.getByRole('button',{name:'Back to draft',exact:true}).click();assert.equal(await draft.locator('summary').filter({hasText:'Unscheduled demand'}).count(),0);
  await page.screenshot({path:path.join(output,'draft-order-and-stock-extra.png'),animations:'disabled'});await draft.getByRole('button',{name:'Review planning',exact:true}).click();await draft.getByRole('button',{name:'Confirm 1 proposals',exact:true}).click();await draft.waitFor({state:'hidden'});const extraJob=(await json('/api/workspace')).state.jobs[0];assert.equal(extraJob.quantityMt,90);assert.equal(extraJob.sourceAllocations[0].plannedQuantity,70);assert.equal((await json('/api/inventory/orders')).orders[0].netToPlan,0);assert.deepEqual(errors,[]);
  console.log('PASS Automatic draft keeps 70 order quantity plus 20 extra stock separate; editing extra updates backlog and saves 90 physical production once');
  // Due-date batches are generated as physical runs before choosing a line.
  await command({type:'workspace.restore',backup:{...backup.planning,jobs:[],events:[],settings:{...backup.planning.settings,workingHoursOverrides:undefined,calendarHistory:undefined,calendarCutover:undefined,dayStart:'07:00',availableHours:12,linePreferences:{enabled:false,defaultPreferredLines:['PM3'],rules:[]},downtime:['PM2','PM3','PM4'].map(lineId=>({id:`qa-${lineId}`,date:tomorrow,lineId,start:'07:00',end:'07:00',reason:'Fictional single-line scenario'}))}}});
  const dueRows=[
   {...sourceRows[0],doNo:'QA-BATCH-A1',deliveryDate:tomorrow,quantity:14},
   {...sourceRows[0],doNo:'QA-BATCH-A2',deliveryDate:tomorrow,quantity:15},
   {...sourceRows[0],doNo:'QA-BATCH-B',materialCode:'7.0000099581100',description:'FS 5811 FICTIONAL FEED IN BULK',deliveryDate:later,quantity:20},
   {...sourceRows[0],doNo:'QA-BATCH-A3',deliveryDate:new Date(Date.parse(later+'T12:00:00Z')+86400000).toISOString().slice(0,10),quantity:20},
  ];
  await command({type:'inventory.importBaseline',input:{fileName:'fictional-batches.xlsm',digest:'d'.repeat(64),asOfDate:yesterday,includeBaseline:true,orders:[{...sourceInput,rows:dueRows}],items:[dueRows[0],dueRows[2]].map(row=>({materialCode:row.materialCode,description:row.description,unit:'MT',bagWeightKg:null,strategy:'mto',targetQuantity:0,needsReview:false,opening:0,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:0,medication:'',fmrOmed:''})),annotations:[],packingBinTotal:null}});
  await page.reload();await page.getByRole('button',{name:'Generate planning',exact:true}).click();
  const batchDialog=page.getByRole('dialog',{name:'Generate planning draft',exact:true});
  await batchDialog.getByLabel('Plan from',{exact:true}).fill(tomorrow);await batchDialog.getByLabel('Plan through',{exact:true}).fill(tomorrow);await selectIssueDatesThrough(batchDialog, dueRows[3].deliveryDate);
  const combineOption=batchDialog.getByRole('checkbox',{name:'Combine same-product orders with the same Goods Issue Date',exact:true});assert.equal(await combineOption.isChecked(),true);
  await batchDialog.getByRole('button',{name:'Generate draft',exact:true}).click();await batchDialog.locator('.draft-edit-table tbody tr').first().waitFor();
  assert.equal(await batchDialog.locator('.draft-edit-table tbody tr').count(),3);
  assert.deepEqual(await batchDialog.getByTestId('draft-new-card-table').locator('tbody tr td:nth-child(2) > strong').allTextContents(),['5220','5811','5220']);
  await batchDialog.getByRole('button',{name:'Edit orders draft-1',exact:true}).click();const previewText=await batchDialog.getByRole('region',{name:'Edit batch order allocations',exact:true}).innerText();for(const expected of ['QA-BATCH-A1','QA-BATCH-A2','GOODS ISSUE DATE'])assert.ok(previewText.includes(expected));await batchDialog.getByRole('button',{name:'Back to draft',exact:true}).click();assert.equal(await batchDialog.getByRole('button',{name:'Edit orders draft-1',exact:true}).evaluate(el=>el===document.activeElement),true);
  await page.screenshot({path:path.join(output,'due-date-batches.png'),animations:'disabled'});
  await batchDialog.getByRole('button',{name:'Back to orders',exact:true}).click();await combineOption.uncheck();assert.equal(await batchDialog.locator('.draft-edit-table').count(),0);await batchDialog.getByRole('button',{name:'Generate draft',exact:true}).click();await batchDialog.locator('.draft-edit-table tbody tr').first().waitFor();assert.equal(await batchDialog.locator('.draft-edit-table tbody tr').count(),4);
  await batchDialog.getByRole('button',{name:'Back to orders',exact:true}).click();await combineOption.check();await batchDialog.getByRole('button',{name:'Generate draft',exact:true}).click();await batchDialog.locator('.draft-edit-table tbody tr').first().waitFor();
  await batchDialog.getByRole('button',{name:'Review planning',exact:true}).click();await batchDialog.getByRole('button',{name:'Confirm 3 proposals',exact:true}).click();await batchDialog.waitFor({state:'hidden'});
  const batchJobs=(await json('/api/workspace')).state.jobs.filter(j=>j.status==='pending').sort((a,b)=>a.sequence-b.sequence);
  assert.deepEqual(batchJobs.map(j=>j.productCode),[material,dueRows[2].materialCode,material]);assert.deepEqual(batchJobs.map(j=>j.quantityMt),[29,20,20]);assert.equal(sources(batchJobs[0]).length,2);assert.equal(sources(batchJobs[2]).length,1);
  const batchCard=page.locator(`[data-job-id="${batchJobs[0].id}"]`);await batchCard.waitFor();
  assert.ok(await batchCard.locator('.hplan-card-content').evaluate(el=>el.scrollHeight<=el.clientHeight+1),'Combined batch status and product fit the available height');
  assert.equal(await batchCard.locator('.batch-purpose time').getAttribute('datetime'),dueRows[0].deliveryDate);
  assert.match(await batchCard.locator('.hplan-card-open').getAttribute('aria-description'),/Customer orders · 2 orders · Earliest Issue Date/);
  assert.equal(await batchCard.locator('.hplan-order-count').innerText(),'2 orders');assert.equal(await batchCard.locator('.hplan-order-count').isVisible(),true);await batchCard.locator('.hplan-card-open').click();
  const batchDrawer=page.getByRole('dialog',{name:'5220',exact:true});await batchDrawer.waitFor();const batchDetails=batchDrawer.getByLabel('Production order allocations');for(const [doNo,quantity] of [['QA-BATCH-A1','14.000 MT'],['QA-BATCH-A2','15.000 MT']])assert.ok((await batchDetails.locator('.production-order-row').filter({hasText:doNo}).innerText()).includes(quantity));await batchDrawer.getByRole('button',{name:'Close production details',exact:true}).click();
  await page.setViewportSize({width:1366,height:650});await page.screenshot({path:path.join(output,'due-date-board-short-window.png'),animations:'disabled'});assert.deepEqual(errors,[]);
  console.log('PASS Due-date batches produce 5220(A1+A2), then5811, then later5220(A3); optional separate cards, saved order details and quantities remain correct');
  await page.setViewportSize({width:320,height:760});await page.getByRole('region',{name:'Production by line',exact:true}).waitFor();
  assert.equal(await page.locator('.production-list-line').count(),4);assert.equal(await page.locator('.production-list-card').count(),3);
  const mobileGroup=page.locator(`.production-list-card[data-job-id="${batchJobs[0].id}"]`);
  assert.match(await mobileGroup.innerText(),/5220[\s\S]*Bulk[\s\S]*29 MT[\s\S]*2 orders/);
  await mobileGroup.getByRole('button').focus();await page.keyboard.press('Enter');await batchDrawer.waitFor();assert.equal(await batchDrawer.getByLabel('Production order allocations').locator('.production-orders-count').innerText(),'2 orders');
  await batchDrawer.getByRole('button',{name:'Move to another line or position',exact:true}).click();await batchDrawer.locator('.drawer-move-form').waitFor();
  await page.keyboard.press('Escape');await batchDrawer.waitFor({state:'hidden'});await wait(()=>mobileGroup.getByRole('button').evaluate(el=>el===document.activeElement));
  await page.screenshot({path:path.join(output,'mobile-production-list-320.png')});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.getByRole('group',{name:'Planning view',exact:true}).getByRole('button',{name:'Timeline',exact:true}).click();await page.locator('.hplan-board').waitFor();assert.equal(await page.locator('.hplan-track').count(),4);
  await page.setViewportSize({width:1366,height:768});assert.equal(await page.locator('.hplan-track').count(),4);assert.deepEqual(errors,[]);
  await page.getByRole('navigation',{name:'Main navigation',exact:true}).getByRole('button',{name:'Orders',exact:true}).click();
  await page.getByRole('button',{name:'QA-BATCH-A2',exact:true}).click();
  const control=page.locator('.order-planning-control');
  await control.getByText('Change planning status').click();
  await control.locator('select').selectOption('cancel');
  await control.getByLabel(/Remove from planning/).check();
  assert.match(await control.innerText(),/29 MT → 14 MT/);
  await control.locator('textarea').fill('Fictional order withdrawn');
  await control.getByText('Confirm status change').click();
  await control.getByText('Cancelled - not available for planning').waitFor();
  const revised=(await json('/api/workspace')).state.jobs.find(j=>j.id===batchJobs[0].id);
  assert.equal(revised.quantityMt,14);
  assert.equal(revised.sourceAllocations[0].sourceSnapshot.doNo,'QA-BATCH-A1');
  console.log('PASS Removing one order from a pending batch preserves the other order and revises the physical quantity');
  console.log('PASS Mobile list preserves sequence, native quantities and grouped order detail/move access; original timeline and desktop lanes remain available');
 }catch(error){if(page)await page.screenshot({path:path.join(output,'failure.png'),fullPage:true}).catch(()=>{});throw error;}
 finally{if(browser)await browser.close();await command({type:'workspace.restore',backup});}
})().catch(e=>{console.error(e);process.exitCode=1;});
