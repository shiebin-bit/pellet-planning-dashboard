const {planningAction}=require('./planning-actions.cjs');
// Workbook fixtures are fictional; mutation tests require an explicitly isolated loopback database.
const {chromium}=require('playwright');
const {existsSync}=require('node:fs');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const ExcelJS=require('exceljs');
const base=process.env.BROWSER_BASE_URL;
if(!base||process.env.BROWSER_ALLOW_REPLACE!=='1'||!['127.0.0.1','localhost','[::1]'].includes(new URL(base).hostname)||new URL(base).port==='8080')throw Error('Use a disposable loopback BROWSER_BASE_URL, never production8080, with BROWSER_ALLOW_REPLACE=1.');
const output=path.resolve('output/playwright/data');
const json=async route=>{const response=await fetch(base+route);assert.equal(response.status,200);return response.json();};
const get=()=>json('/api/workspace');
const command=async command=>{const current=await get();const response=await fetch(base+'/api/commands',{method:'POST',headers:{'Content-Type':'application/json',Origin:base},body:JSON.stringify({expectedRevision:current.revision,commandId:randomUUID(),command})});const value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return value;};
const wait=async fn=>{for(let i=0;i<100;i++){if(await fn())return;await new Promise(resolve=>setTimeout(resolve,100));}assert.fail('Timed out waiting for saved data');};
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kuala_Lumpur'}).format(new Date());
const tomorrow=()=>new Date(Date.parse(today()+'T12:00:00Z')+86400000).toISOString().slice(0,10);
const headers=['DO no','Delivery date','Sold to Party','Ship to Party','Material code','Description','Qty','Unit','Delivery lead days','Remark','Days of outstanding','Medication','FMR / OMED'];
async function workbook(file,change=false){
 const book=new ExcelJS.Workbook();const sheet=book.addWorksheet('SAP list');sheet.addRow(['Fictional QA export']);sheet.addRow([]);sheet.addRow(headers);
 for(let i=0;i<52;i++)sheet.addRow([String(1000+i).padStart(8,'0'),tomorrow(),'Example customer '+i,'Example agricultural farm delivery destination '+i,'000070313008'+String(i).padStart(6,'0'),'Example poultry finisher feed for commercial farms in bulk '+i,change&&i===0?260:i===0?250:5,'MT',3,'Open',i===0?-2:4,'QA medication','QA FMR']);
 sheet.addRow(['BAGS-ORDER',tomorrow(),'Example bags customer','Example bags pickup','000070313008999901','Example bagged feed',400,'Bags',null,'Open',null,'','']);
 sheet.addRow(['DONE-ORDER',tomorrow(),'Example complete customer','Example complete pickup','000070313008999902','Example delivered feed',10,'MT',1,' Done ',-3,'','']);
 await book.xlsx.writeFile(file);
}
async function fits(locator,width,height){const box=await locator.boundingBox();assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width+1&&box.y+box.height<=height+1,JSON.stringify(box));}
(async()=>{
 await fs.mkdir(output,{recursive:true});const baseline=await json('/api/backup');let browser,page;
 try{
  const state=(await get()).state;
  await command({type:'workspace.restore',backup:{...state,jobs:[],events:[],settings:{...state.settings,workingHoursOverrides:undefined,calendarHistory:undefined,calendarCutover:undefined,dayStart:'07:00',availableHours:12,bagWeightKg:50,downtime:[]}}});
  const file=path.join(output,'fictional-sap.xlsx');await workbook(file);
  browser=await chromium.launch({headless:true,...(!existsSync(chromium.executablePath())?{channel:'chrome'}:{})});
  const context=await browser.newContext({viewport:{width:1366,height:768},acceptDownloads:true,timezoneId:'Asia/Kuala_Lumpur'});page=await context.newPage();page.setDefaultTimeout(15000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/#/data');await page.getByRole('heading',{name:'Orders',exact:true}).waitFor();await page.getByRole('button',{name:'Import Excel',exact:true}).click();
  const modal=page.getByRole('dialog',{name:'Import Excel',exact:true});await modal.getByRole('button',{name:/SAP orders/}).click();await modal.getByLabel('Excel order file').setInputFiles(file);await modal.getByRole('button',{name:'Review import',exact:true}).waitFor();await wait(()=>modal.getByRole('button',{name:'Review import',exact:true}).isEnabled());
  assert.equal(await modal.getByLabel('Header row', {exact:true}).inputValue(),'3');
  await modal.getByRole('button',{name:'Review import',exact:true}).click();await modal.getByLabel('Import preview summary').waitFor();assert.match(await modal.getByLabel('Import preview summary').innerText(),/54\s+New orders/);
  await modal.getByRole('checkbox',{name:/I reviewed/}).check();
  const ids=[];await page.route('**/api/commands',async route=>{const body=route.request().postDataJSON();if(body.command.type==='data.importBatch'){ids.push(body.commandId);const response=await route.fetch();assert.equal(response.status(),200);await route.abort();}else await route.continue();});
  await modal.getByRole('button',{name:'Confirm import',exact:true}).click();await modal.getByRole('button',{name:'Retry connection',exact:true}).waitFor();assert.equal(new Set(ids).size,1);assert.equal((await json('/api/data')).total,54);assert.equal((await get()).state.jobs.length,0);
  await page.unroute('**/api/commands');await modal.getByRole('button',{name:'Retry connection',exact:true}).click();await modal.waitFor({state:'hidden'});await page.locator('.source-table tbody tr').first().waitFor();
  console.log('PASS Excel upload detects headers, previews 54 orders, preserves codes, creates no cards and deduplicates lost-response retry');
  assert.equal(await page.locator('.source-table tbody tr').count(),50);await page.getByRole('button',{name:'Next',exact:true}).click();await wait(async()=>await page.locator('.source-table tbody tr').count()===4);await page.getByRole('button',{name:'Previous',exact:true}).click();
  await wait(async()=>await page.locator('.source-table tbody tr').count()===50);
  for(const viewport of [{width:1920,height:900},{width:1366,height:768},{width:1024,height:768},{width:390,height:844},{width:320,height:760}]){
    await page.setViewportSize(viewport);const table=page.getByRole('region',{name:'Order table — scroll for more columns',exact:true});
    if(viewport.width>=1366){assert.ok(await table.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'All order columns fit a normal desktop');}
    else{
      const right=page.getByRole('button',{name:'Scroll order table right',exact:true});await right.waitFor();await right.scrollIntoViewIfNeeded();await right.click();await wait(async()=>await table.evaluate(el=>el.scrollLeft>0));
      const left=page.getByRole('button',{name:'Scroll order table left',exact:true});await wait(()=>left.isEnabled());await left.click();await wait(async()=>await table.evaluate(el=>el.scrollLeft<2));
      await page.locator('.data-order-link').last().scrollIntoViewIfNeeded();await fits(page.getByLabel('Order table scrolling'),viewport.width,viewport.height);
    }
    const cells=await table.locator('tbody tr').first().locator('td').evaluateAll(cells=>cells.map(cell=>{const bounds=cell.getBoundingClientRect(),walker=document.createTreeWalker(cell,NodeFilter.SHOW_TEXT);let node;while(node=walker.nextNode()){if(!node.textContent.trim()||node.parentElement.closest('.sr-only'))continue;const style=getComputedStyle(node.parentElement);if(style.textOverflow==='ellipsis'&&['hidden','clip'].includes(style.overflowX)){const rect=node.parentElement.getBoundingClientRect();if(rect.left<bounds.left-1||rect.right>bounds.right+1)return false;continue;}const range=document.createRange();range.selectNodeContents(node);if([...range.getClientRects()].some(rect=>rect.left<bounds.left-1||rect.right>bounds.right+1))return false;}return true;}));assert.ok(cells.every(Boolean),'Order text stays in its own column');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(output,'order-list-'+viewport.width+'.png')});
  }
  await page.setViewportSize({width:1366,height:768});

  const lastOrder=page.locator('.data-order-link').last();await lastOrder.scrollIntoViewIfNeeded();const listScroll=await page.evaluate(()=>scrollY);await lastOrder.click();
  const details=page.getByRole('dialog',{name:'Order details',exact:true});await details.waitFor();await fits(details,1366,768);
  assert.equal(await page.locator('#root').evaluate(el=>el.inert),true);
  let orderSummaryReached=false;for(let i=0;i<16;i++){await page.keyboard.press('Tab');assert.ok(await details.evaluate(el=>el.contains(document.activeElement)));orderSummaryReached ||= await page.evaluate(()=>document.activeElement.tagName==='SUMMARY');}assert.ok(orderSummaryReached,'Order disclosures remain keyboard reachable');
  await page.screenshot({path:path.join(output,'order-details-dialog.png')});await page.keyboard.press('Escape');await details.waitFor({state:'hidden'});
  assert.equal(await lastOrder.evaluate(el=>el===document.activeElement),true);assert.ok(Math.abs((await page.evaluate(()=>scrollY))-listScroll)<3,'Closing details preserves the list scroll position');
  const search=page.getByLabel('Search order data');await search.fill('00001000');await wait(async()=>await page.locator('.source-table tbody tr').count()===1);assert.doesNotMatch(await page.locator('.source-table').innerText(),/uncollected|Pickup overdue/);
  await page.getByRole('button',{name:'00001000',exact:true}).click();await page.getByRole('dialog',{name:'Order details'}).waitFor();assert.match(await page.locator('.source-detail').innerText(),/QA medication/);assert.match(await page.locator('.source-detail').innerText(),/QA FMR/);
  assert.match(await details.innerText(), /Pending Confirmation/);
  await details.getByRole('button',{name:'Edit order',exact:true}).click();
  const confirmBulk=page.getByRole('dialog',{name:'Edit order',exact:true});
  await confirmBulk.getByLabel('Actual Quantity (MT)').fill('250');
  await confirmBulk.getByLabel('Reason for change').fill('Sales confirmed the maximum for this fictional order');
  await confirmBulk.getByRole('checkbox').check();
  await confirmBulk.getByRole('button',{name:'Save order',exact:true}).click();
  await confirmBulk.waitFor({state:'hidden'});
  await details.getByRole('button',{name:'Plan production',exact:true}).click();await details.waitFor({state:'hidden'});
  let plan=page.getByRole('dialog',{name:'Plan production from order',exact:true});await plan.getByLabel('Production line',{exact:true}).selectOption('PM1');await plan.getByLabel('Destination bin',{exact:true}).fill('QA-BULK');await plan.getByRole('button',{name:'Add to planning',exact:true}).click();await plan.waitFor({state:'hidden'});await page.locator('.hplan-board').waitFor();
  let current=await get();const bulk=current.state.jobs.find(job=>job.orderNo==='00001000');assert.equal(bulk.productCode,'000070313008000000');assert.equal(bulk.quantityMt,250);assert.ok(bulk.sourceOrderId || bulk.sourceAllocations?.length === 1);
  await page.locator(`[data-job-id="${bulk.id}"] .hplan-card-open`).click();assert.equal(await page.getByLabel('Actual start time',{exact:false}).count(),0);assert.match(await page.locator('.job-drawer').innerText(),/Carry-over/);await page.getByRole('button',{name:'Edit details',exact:true}).click();const editor=page.getByRole('dialog',{name:'Edit production',exact:true});assert.equal(await editor.getByLabel('Order reference',{exact:false}).isDisabled(),true);assert.equal(await editor.getByLabel('Product code',{exact:false}).isDisabled(),true);await page.keyboard.press('Escape');
  console.log('PASS Data filters/page totals and all source fields work; whole-order card retains full code, read-only source fields and 12-hour carryover');
  for(const viewport of [{width:1366,height:768},{width:390,height:844},{width:320,height:760}]){
    await page.setViewportSize(viewport);await planningAction(page, 'Plan from Orders');
    const picker=page.getByRole('dialog',{name:'Choose an order to plan',exact:true});await fits(picker,viewport.width,viewport.height);await picker.locator('.source-table tbody tr').first().waitFor();
    const scroll=picker.getByRole('region',{name:'Order table — scroll for more columns',exact:true});
    assert.ok(await scroll.evaluate(el=>el.clientHeight>80&&el.scrollHeight>el.clientHeight&&el.getBoundingClientRect().bottom<innerHeight),'Table scrollbar stays in viewport');
    if(await scroll.evaluate(el=>el.scrollWidth>el.clientWidth)){await scroll.focus();await page.keyboard.press('ArrowRight');await wait(async()=>await scroll.evaluate(el=>el.scrollLeft>0));}
    await picker.getByLabel('Search order data').fill('BAGS-ORDER');
    await wait(async()=>await picker.locator('.source-table tbody tr').count()===1);
    const action=picker.getByRole('button',{name:'Plan production',exact:true}).first();await action.scrollIntoViewIfNeeded();await fits(action,viewport.width,viewport.height);
    await scroll.evaluate(el=>{el.scrollLeft=el.scrollWidth;});await fits(action,viewport.width,viewport.height);
    await picker.getByRole('button',{name:'Filters',exact:true}).click();await picker.getByLabel('Issue date from',{exact:true}).waitFor();await picker.getByRole('button',{name:'Filters',exact:true}).click();
    await page.screenshot({path:path.join(output,'order-picker-'+viewport.width+'.png')});await page.keyboard.press('Escape');await picker.waitFor({state:'hidden'});
  }
  await page.setViewportSize({width:1366,height:768});
  await planningAction(page, 'Plan from Orders');plan=page.getByRole('dialog',{name:'Choose an order to plan',exact:true});await plan.getByLabel('Search order data').fill('BAGS-ORDER');await wait(async()=>await plan.locator('.source-table tbody tr').count()===1);await plan.getByRole('button',{name:'Plan production',exact:true}).click();plan=page.getByRole('dialog',{name:'Plan production from order',exact:true});await plan.getByLabel('Production line',{exact:true}).selectOption('PM2');await plan.getByRole('button',{name:'Add to planning',exact:true}).click();await plan.waitFor({state:'hidden'});
  current=await get();let bag=current.state.jobs.find(job=>job.orderNo==='BAGS-ORDER');assert.equal(bag.quantityMt,20);assert.equal(bag.bagWeightKgSnapshot,50);
  await command({type:'settings.update',settings:{...current.state.settings,bagWeightKg:60}});bag=(await get()).state.jobs.find(job=>job.id===bag.id);assert.equal(bag.quantityMt,20);assert.equal(bag.bagWeightKgSnapshot,50);
  const updated=path.join(output,'fictional-sap-updated.xlsx');await workbook(updated,true);await page.reload();await page.getByRole('navigation',{name:'Main navigation',exact:true}).getByRole('button',{name:'Orders',exact:true}).click();await page.getByRole('button',{name:'Import Excel',exact:true}).click();await modal.getByRole('button',{name:/SAP orders/}).click();await modal.getByLabel('Excel order file').setInputFiles(updated);await wait(()=>modal.getByRole('button',{name:'Review import',exact:true}).isEnabled());await modal.getByRole('button',{name:'Review import',exact:true}).click();await modal.getByLabel('Import preview summary').waitFor();assert.match(await modal.getByLabel('Import preview summary').innerText(),/1\s+Existing · Excel differs/);const changes=modal.getByLabel('Import changes').first();assert.match(await changes.innerText(),/Quantity[\s\S]*Saved · retained[\s\S]*250 MT[\s\S]*Excel · queued for review[\s\S]*260 MT/);await modal.getByRole('checkbox',{name:/I reviewed/}).check();await modal.getByRole('button',{name:'Confirm import',exact:true}).click();await modal.waitFor({state:'hidden'});
  assert.equal((await get()).state.jobs.find(job=>job.id===bulk.id).quantityMt,250);await search.fill('00001000');await page.getByRole('button',{name:'00001000',exact:true}).click();await page.getByRole('dialog',{name:'Order details',exact:true}).waitFor();assert.match(await page.locator('.source-detail').innerText(),/Status check required[\s\S]*SAP values differ/);const retained=(await json('/api/data?search=00001000')).items[0];assert.equal(retained.quantity,250);assert.equal(retained.medication,'QA medication');assert.equal(retained.fmrOmed,'QA FMR');assert.equal(await page.getByRole('button',{name:'Mark delivered',exact:true}).isDisabled(),true);
  console.log('PASS Board order picker and Bags snapshot work; changed import is queued for review while retaining the order and linked quantity; delivery is blocked before production completes');
  // A changed SAP quantity now requires an explicit planner release before Start.
  const control=page.locator('.order-planning-control');const changeStatus=control.getByRole('button',{name:'Change planning status',exact:true});if(await changeStatus.isVisible())await changeStatus.click();await control.getByRole('combobox').selectOption('release');await control.getByRole('textbox').fill('Planner verified the retained 250 MT order before production.');await page.getByRole('button',{name:'Confirm status change',exact:true}).click();await wait(async()=>(await json('/api/data?search=00001000')).items[0].planningControl==='active');
  await page.getByRole('button',{name:'Open production card',exact:true}).click();const before=Date.now();await page.getByRole('button',{name:'Start production',exact:true}).click();await wait(async()=>(await get()).state.jobs.find(job=>job.id===bulk.id).status==='running');assert.ok(Date.parse((await get()).state.jobs.find(job=>job.id===bulk.id).actualStart)>=before-1000);await page.getByRole('button',{name:'Mark as done',exact:true}).click();await page.getByLabel('Actual quantity (MT)',{exact:true}).fill('250');await page.getByRole('button',{name:'Confirm done',exact:true}).click();await wait(async()=>(await get()).state.jobs.find(job=>job.id===bulk.id).status==='completed');await page.getByRole('button',{name:'Confirm done',exact:true}).waitFor({state:'hidden'});await page.locator('.job-drawer').getByRole('button',{name:'Close production details',exact:true}).click();await page.locator('.job-drawer').waitFor({state:'hidden'});await page.getByRole('navigation',{name:'Main navigation',exact:true}).getByRole('button',{name:'Orders',exact:true}).click();await search.fill('00001000');await page.getByRole('button',{name:'00001000',exact:true}).click();await page.getByRole('button',{name:'Mark delivered',exact:true}).click();await page.getByRole('button',{name:'Confirm delivery',exact:true}).click();await wait(async()=>(await json('/api/data?search=00001000')).items[0].deliveryStatus==='delivered');
  await page.getByRole('button',{name:'Close order details',exact:true}).click();await search.fill('DONE-ORDER');await page.getByRole('button',{name:'DONE-ORDER',exact:true}).click();await wait(async()=>/Historically complete/.test(await page.locator('.source-detail').innerText()));assert.ok(!(await get()).state.jobs.some(job=>job.orderNo==='DONE-ORDER'));
  for(const viewport of [{width:390,height:844},{width:320,height:760}]){await page.setViewportSize(viewport);await fits(details,viewport.width,viewport.height);await fits(details.getByRole('button',{name:'Close order details',exact:true}),viewport.width,viewport.height);await page.screenshot({path:path.join(output,'order-details-'+viewport.width+'.png')});}
  await page.setViewportSize({width:1366,height:768});
  console.log('PASS Start uses current server time; Done completes production separately; delivery confirmation and imported Done retain distinct provenance without fake cards');
  await page.getByRole('button',{name:'Close order details',exact:true}).click();await page.getByRole('button',{name:'Settings',exact:true}).click();await page.getByRole('tab',{name:'Backup & recovery',exact:true}).click();const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Download backup',exact:true}).click();const download=await downloadPromise;const backupFile=path.join(output,'backup-v11.json');await download.saveAs(backupFile);const backup=JSON.parse(await fs.readFile(backupFile,'utf8'));assert.equal(backup.schemaVersion,11);assert.ok(backup.sourceData.orders.some(row=>row.orderContext?.verified?.action==='release'));assert.equal(backup.sourceData.orders.length,54);assert.equal(backup.planning.jobs.length,2);await page.getByRole('navigation',{name:'Main navigation',exact:true}).getByRole('button',{name:'Orders',exact:true}).click();
  await page.getByRole('button',{name:'Import Excel',exact:true}).click();await fits(modal,1366,768);for(let i=0;i<8;i++){await page.keyboard.press('Tab');assert.ok(await modal.evaluate(el=>el.contains(document.activeElement)));}await page.keyboard.press('Escape');await modal.waitFor({state:'hidden'});
  for(const viewport of [{width:390,height:844},{width:320,height:760}]){await page.setViewportSize(viewport);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.getByRole('button',{name:'Import Excel',exact:true}).click();await fits(modal,viewport.width,viewport.height);await page.screenshot({path:path.join(output,`import-${viewport.width}.png`),animations:'disabled'});await page.keyboard.press('Escape');}
  await page.setViewportSize({width:1366,height:768});await page.screenshot({path:path.join(output,'data-desktop.png'),fullPage:true});assert.deepEqual(errors,[]);
  console.log('PASS Backup v11 includes complete source history and links; Data/import dialogs fit desktop and mobile and contain keyboard focus; no browser errors');
 }catch(error){if(page)await page.screenshot({path:path.join(output,'data-failure.png'),fullPage:true}).catch(()=>{});throw error;}
 finally{if(browser)await browser.close();await command({type:'workspace.restore',backup:baseline});}
})().catch(error=>{console.error(error);process.exitCode=1;});
