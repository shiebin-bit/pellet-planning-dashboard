// Authenticated fictional workflow in an explicitly disposable workspace only.
const {chromium}=require('playwright');
const fs=require('node:fs/promises');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const base=process.env.BROWSER_BASE_URL;
if(!base||process.env.BROWSER_ALLOW_REPLACE!=='1'||!process.env.TEST_DATABASE_URL||!['localhost','127.0.0.1'].includes(new URL(base).hostname)||['','80','8080'].includes(new URL(base).port)||new URL(process.env.TEST_DATABASE_URL).port==='5434')throw Error('Use the isolated browser test server and database.');
const output='output/playwright/handover-wallboard';
const json=async route=>{const response=await fetch(base+route);const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
const command=async command=>{const {revision}=await json('/api/workspace');const response=await fetch(base+'/api/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:revision,commandId:randomUUID(),command})});const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;};
const wait=async check=>{for(let i=0;i<120;i++){if(await check())return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out waiting for handover/wallboard');};
(async()=>{
 await fs.mkdir(output,{recursive:true});const original=await json('/api/backup');let browser,page,viewerId;
 try{
  const clean={...original,planning:{...original.planning,jobs:[],events:[]},handoverNotes:{notes:[]}};
  for(const key of ['sourceData','inventory','productionProgress','baselineHistory','dailyPlanning'])clean[key]=Object.fromEntries(Object.keys(original[key]).map(name=>[name,[]]));
  await command({type:'workspace.restore',backup:clean});
  const {asOfDate:today}=await json('/api/data/import-context');const yesterday=new Date(Date.parse(today+'T12:00:00Z')-86400000).toISOString().slice(0,10);
  const jobInput={date:today,lineId:'PM1',orderNo:'FICTIONAL-RUN-1',productCode:'7.9999999522000',description:'FS 5220 FICTIONAL BULK',bin:'',mode:'bulk',bagCount:null,quantityMt:10,remarks:''};
  await command({type:'job.create',input:jobInput});
  const job=(await json('/api/workspace')).state.jobs[0];
  await command({type:'job.create',input:{...jobInput,orderNo:'FICTIONAL-RUN-2',quantityMt:5}});
  await command({type:'job.start',jobId:job.id});
  await command({type:'handover.create',shiftDate:yesterday,category:'machine',note:'Fictional earlier shift: check the PM1 feeder.',lineId:'PM1',jobId:job.id});
  browser=await chromium.launch(process.env.BROWSER_CHANNEL ? {channel:process.env.BROWSER_CHANNEL} : {});page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base+'/#/handover');await page.getByText('Fictional earlier shift: check the PM1 feeder.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Add handover note',exact:true}).click();
  let dialog=page.getByRole('dialog',{name:'Add handover note',exact:true});
  await dialog.getByLabel('Handover note',{exact:true}).fill('Fictional reminder: keep this text on a conflict.');
  const beforeConcurrent=(await json('/api/workspace')).revision;
  // A real concurrent change makes the next command stale; the UI must preserve the note.
  await command({type:'handover.create',shiftDate:today,category:'reminder',note:'Fictional parallel planner note.'});
  await page.route('**/api/commands',async route=>{const body=route.request().postDataJSON();body.expectedRevision=beforeConcurrent;await route.continue({postData:JSON.stringify(body)});},{times:1});
  await dialog.getByRole('button',{name:'Save handover note',exact:true}).click();await dialog.getByText('The note was not confirmed. Your text is kept. Review the message above before retrying.',{exact:true}).waitFor();
  assert.equal(await dialog.getByLabel('Handover note',{exact:true}).inputValue(),'Fictional reminder: keep this text on a conflict.');
  await dialog.getByRole('button',{name:'Reload latest workspace',exact:true}).click();
  await dialog.getByRole('button',{name:'Save handover note',exact:true}).click();await dialog.waitFor({state:'hidden'});
  await page.getByText('Fictional reminder: keep this text on a conflict.',{exact:true}).waitFor();
  const oldNote=page.locator('.handover-entry').filter({hasText:'Fictional earlier shift:'});
  await oldNote.getByRole('button',{name:/5220/}).click();await page.getByRole('heading',{name:'5220',exact:true}).waitFor();await page.getByRole('dialog',{name:'5220',exact:true}).getByRole('button',{name:'Close production details',exact:true}).click();
  await oldNote.getByRole('button',{name:'Mark handled',exact:true}).click();await page.getByRole('dialog',{name:'Mark handover handled',exact:true}).getByRole('button',{name:'Confirm handled',exact:true}).click();await oldNote.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'By date',exact:true}).click();await page.getByLabel('Handover date',{exact:true}).fill(yesterday);await page.getByLabel('Status',{exact:true}).selectOption('resolved');await page.getByText('Fictional earlier shift: check the PM1 feeder.',{exact:true}).waitFor();assert.match(await page.locator('.handover-entry').innerText(),/Handled by integration-admin/);
  await page.screenshot({path:output+'/handover-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});await wait(()=>page.locator('.sidebar').evaluate(element=>element.getBoundingClientRect().right<=1));await page.screenshot({path:output+'/handover-mobile.png',fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.getByRole('button',{name:'Add handover note',exact:true}).click();dialog=page.getByRole('dialog',{name:'Add handover note',exact:true});await dialog.getByLabel('Handover note',{exact:true}).fill('Unsaved fictional note');
  page.once('dialog',message=>message.dismiss());await dialog.getByRole('button',{name:'Cancel',exact:true}).click();assert.equal(await dialog.isVisible(),true);assert.equal(await dialog.getByLabel('Handover note',{exact:true}).inputValue(),'Unsaved fictional note');
  page.once('dialog',message=>message.accept());await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await dialog.waitFor({state:'hidden'});
  await page.setViewportSize({width:1920,height:1080});await page.goto(base+'/#/planning');await page.getByRole('button',{name:'Plant display',exact:true}).click();await page.getByRole('main',{name:'Plant wallboard',exact:true}).waitFor();
  assert.equal(await page.locator('.sidebar').count(),0);assert.equal(await page.getByRole('button',{name:/Add production|Start production|Mark as done|Save/}).count(),0);
  assert.equal(await page.locator('.wallboard-lines>section').count(),4);await page.getByRole('region',{name:'PM1 production',exact:true}).getByText('Running',{exact:true}).waitFor();assert.match(await page.locator('.wallboard-next').first().innerText(),/5220/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:output+'/wallboard-desktop.png',fullPage:true});
  await page.getByRole('button',{name:'Full screen',exact:true}).click();await wait(()=>page.evaluate(()=>!!document.fullscreenElement));await page.getByRole('button',{name:'Exit full screen',exact:true}).click();await wait(()=>page.evaluate(()=>!document.fullscreenElement));
  await page.route('**/api/workspace',route=>route.abort());await page.evaluate(()=>dispatchEvent(new Event('focus')));await page.getByText('Connection needs attention · last known data',{exact:true}).waitFor();assert.equal(await page.locator('.wallboard-lines>section').count(),4);await page.unroute('**/api/workspace');await page.getByRole('button',{name:'Retry connection',exact:true}).click();await page.getByText('Connected · refreshes every 15 seconds',{exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:output+'/wallboard-mobile.png',fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  // Read-only role sees the same notes/display but no management controls.
  const username='handover.viewer.'+randomUUID().slice(0,8),password='Fictional-viewer-41',newPassword='Fictional-viewer-42';
  const call=(path,body,cookie)=>fetch(base+path,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});
  let response=await call('/api/admin/users',{username,password,role:'viewer'});assert.equal(response.status,201);viewerId=(await response.json()).user.id;
  response=await call('/api/auth/login',{username,password});assert.equal(response.status,200);let cookie=response.headers.get('set-cookie').split(';')[0];
  response=await call('/api/auth/change-password',{currentPassword:password,newPassword},cookie);assert.equal(response.status,200);
  response=await call('/api/auth/login',{username,password:newPassword});assert.equal(response.status,200);cookie=response.headers.get('set-cookie').split(';')[0];
  const viewer=await browser.newContext({storageState:{cookies:[{name:'millplan_session',value:cookie.slice(cookie.indexOf('=')+1),domain:new URL(base).hostname,path:'/',expires:-1,httpOnly:true,secure:false,sameSite:'Strict'}],origins:[]}});const view=await viewer.newPage();await view.goto(base+'/#/handover');await view.getByText('Fictional parallel planner note.',{exact:true}).waitFor();assert.equal(await view.getByRole('button',{name:/Add handover note|Mark handled/}).count(),0);await view.goto(base+'/#/wallboard');await view.getByRole('main',{name:'Plant wallboard',exact:true}).waitFor();await viewer.close();
  assert.deepEqual(errors,[]);const after=await json('/api/backup');assert.equal(after.schemaVersion,10);assert.equal(after.handoverNotes.notes.length,3);assert.deepEqual(after.inventory,clean.inventory);assert.deepEqual(after.sourceData,clean.sourceData);
  console.log('PASS Handover create, conflict draft preservation, prior-day open items, linked production, handled history, unsaved guard, Viewer, read-only wallboard, fullscreen, connection recovery and desktop/mobile bounds');
 }catch(error){if(page)await page.screenshot({path:output+'/failure.png',fullPage:true}).catch(()=>{});throw error;}
 finally{if(browser)await browser.close();if(viewerId)await fetch(base+'/api/admin/users/'+viewerId,{method:'PATCH',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({active:false})});await command({type:'workspace.restore',backup:original});}
})().catch(error=>{console.error(error);process.exitCode=1;});
