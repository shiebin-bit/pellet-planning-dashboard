import { createTestAuth, cookieFor } from './api-auth-fixture';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { before, beforeEach, after, describe, it } from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { createApp } from '../server/app';
import { runMigrations } from '../server/migrate';
import { WorkspaceStore } from '../server/store';
import { createDefaultSettings } from '../src/domain/defaults';
import { validateCurrentBackup } from '../server/sourceBackup';

const url=process.env.TEST_DATABASE_URL;
(url?describe:describe.skip)('business operations controls',()=>{
 let pool:pg.Pool,server:Server,base:string;
 before(async()=>{
  const target=new URL(url!);assert.ok(['127.0.0.1','localhost'].includes(target.hostname));assert.match(target.pathname,/test/i);assert.notEqual(target.port,'5434');assert.notEqual(url,process.env.DATABASE_URL);
  pool=new pg.Pool({connectionString:url,max:5});await runMigrations(pool);
  await pool.query('TRUNCATE auth_sessions,security_audit,auth_users,command_receipts,history_events,jobs,workspace CASCADE');
  server=createServer();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address!=='string');base=`http://127.0.0.1:${address.port}`;
  server.on('request',createApp({store:new WorkspaceStore(pool),auth:createTestAuth(pool),hostPorts:new Set([address.port]),allowedOrigins:new Set([base]),distDir:'Z:/missing'}));
 });
 beforeEach(async()=>{await pool.query('TRUNCATE command_receipts,history_events,jobs,workspace CASCADE');await new WorkspaceStore(pool).initialize(createDefaultSettings());});
 after(async()=>{if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));await pool?.end();});
 const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
 async function raw(route:string,value?:unknown,cookie?:string){const response=await fetch(base+route,{method:value===undefined?'GET':'POST',headers:{...(value===undefined?{}:{Origin:base,'Content-Type':'application/json'}),...(cookie?{Cookie:cookie}:{})},...(value===undefined?{}:{body:JSON.stringify(value)})});return{status:response.status,body:await response.json()};}
 async function get(route:string){const response=await raw(route);assert.equal(response.status,200,JSON.stringify(response.body));return response.body;}
 async function command(value:unknown,expectedRevision?:number,id=randomUUID()){return raw('/api/commands',{expectedRevision:expectedRevision??(await get('/api/workspace')).revision,commandId:id,command:value});}
 async function ok(value:unknown){const result=await command(value);assert.equal(result.status,200,JSON.stringify(result.body));return result.body;}
 async function baseline(){const context=await get('/api/data/import-context');await ok({type:'inventory.importStockReports',reports:[{fileName:'fictional-controls.xlsm',sheetName:'daily',digest:hash('controls'),asOfDate:context.asOfDate,stockRows:[{materialCode:'7.9999999522000',description:'FS 5220 FICTIONAL BULK',unit:'MT',bagWeightKg:null,strategy:'mto',targetQuantity:0,needsReview:false,opening:30,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:30,medication:'',fmrOmed:''}]}],reconcile:false,reason:''});return context;}
 function input(context:any,doNo:string,quantity:number,useExistingStock:boolean){return{fileName:'fictional-sap.xlsx',sheetName:'bulk order',digest:hash(doNo),asOfDate:context.asOfDate,useExistingStock,rows:[{doNo,materialCode:'7.9999999522000',description:'FS 5220 FICTIONAL BULK',deliveryDate:context.targetIssueDate,soldToParty:'Fictional buyer',shipToParty:'Fictional farm',quantity,unit:'MT',deliveryLeadDays:1,remark:'',daysOutstanding:null,medication:'',fmrOmed:''}]};}

 async function editInput(id:string,actualMt:number|null){
   const order=await get('/api/data/'+id);
   return {type:'data.editOrder',sourceOrderId:id,version:order.version,revision:(await get('/api/workspace')).revision,
     sold:order.soldToParty,ship:order.shipToParty,notes:order.manualNotes,issueDate:order.deliveryDate,actualMt,confirmed:true,reason:'Sales confirmed trial quantity'};
 }
 // Legacy operations cases assume demand was already confirmed at the maximum.
 async function importConfirmed(value:unknown){
   await ok(value);
   for(const p of (await get('/api/inventory/orders')).orders){
     const row=await get('/api/data/'+p.sourceOrderId);
     if(row.orderContext?.actualMt===null)await ok(await editInput(row.id,row.quantity));
   }
 }
 it('keeps SAP Bags separate from edited demand, re-reserves stock and invalidates stale drafts',async()=>{
  const ctx=await get('/api/data/import-context');
  const item={materialCode:'7.9999999522050',description:'FS 5220 FICTIONAL FEED 50KG',unit:'Bags'};
  await ok({type:'inventory.importStockReports',reports:[{fileName:'bags.xlsx',sheetName:'daily',digest:hash('bags'),asOfDate:ctx.asOfDate,
    stockRows:[{...item,bagWeightKg:50,strategy:'mto',targetQuantity:0,needsReview:false,opening:30,production:0,received:0,salesReturn:0,rework:0,issue:0,closing:30,medication:'',fmrOmed:''}]}],reconcile:false,reason:''});
  const sap=input(ctx,'BAG-EDIT',100,true);
  const batch={type:'data.importBatch',inputs:[{...sap,sheetName:'bag order',rows:[{...sap.rows[0],...item}]}]};
  await ok(batch);
  const progress=async()=> (await get('/api/inventory/orders')).orders[0];
  const id=(await progress()).sourceOrderId;
  const draft=async()=>{
    const result=await raw('/api/inventory/draft',{fromDate:ctx.targetIssueDate,toDate:ctx.targetIssueDate,demandThrough:ctx.targetIssueDate});
    assert.equal(result.status,200,JSON.stringify(result.body));
    return result.body;
  };
  const commit=(d:any)=>({type:'planning.commitDraft',previewRevision:d.revision,jobs:d.jobs,carryovers:d.carryovers});
  const original=await draft();
  assert.equal(original.jobs.reduce((n:number,j:any)=>n+j.quantity,0),70);
  const update=async(quantity:number)=>({...await editInput(id,null),quantity});
  for(const q of [0,-1,3.25])assert.equal((await command(await update(q))).status,400);
  await ok(await update(20));
  assert.equal((await progress()).reserved,20);
  assert.equal((await progress()).netToPlan,0);
  assert.equal((await command(commit(original))).status,409);
  await ok(await update(145));
  await ok(batch);
  const detail=await get('/api/data/'+id);
  assert.equal(detail.quantity,100);assert.equal(detail.effectivePlanningQuantity,145);
  assert.equal(detail.orderContext.actualBags,145);
  assert.equal((await progress()).netToPlan,115);
  const revised=await draft();
  assert.equal(revised.jobs.reduce((n:number,j:any)=>n+j.quantity,0),115);
  const saved=await ok(commit(revised));
  assert.equal(saved.state.jobs.reduce((n:number,j:any)=>n+j.bagCount,0),115);
  assert.equal((await command(await update(120))).status,409);
  const backup=await get('/api/backup');
  await ok({type:'workspace.restore',backup});
  assert.equal((await get('/api/data/'+id)).orderContext.actualBags,145);
  assert.equal((await progress()).netToPlan,0);
  assert.equal((await progress()).scheduledUnreceived,115);
 });
 it('versions manual Bulk demand directly and restores its updated quantity',async()=>{
  const ctx=await baseline();
  const itemId=(await get('/api/inventory')).items[0].itemId;
  await ok({type:'data.createManualOrder',origin:'WhatsApp',customer:'Fictional farm',doNo:'WA-EDIT',issueDate:ctx.targetIssueDate,quantity:6,itemId,notes:'',medication:'',fmrOmed:'',useExistingStock:false});
  const id=(await get('/api/inventory/orders')).orders[0].sourceOrderId;
  const update=await editInput(id,null);
  assert.equal((await command({...update,quantity:7.1234})).status,400);
  await ok({...update,quantity:7.123});
  await ok({type:'workspace.restore',backup:await get('/api/backup')});
  const detail=await get('/api/data/'+id);
  assert.equal(detail.quantity,7.123);
  assert.equal(detail.versions.find((v:any)=>v.version===1).fields.quantity,6);
  assert.equal(detail.orderContext.actualMt,undefined);
  assert.equal((await get('/api/inventory/orders')).orders[0].netToPlan,7.123);
 });
 it('keeps SAP maximum separate from actual demand, reservations, auditing and repeated mixed imports',async()=>{
  const ctx=await baseline(),first=input(ctx,'LIMIT',25,true);
  await ok({type:'data.importBatch',inputs:[first]});
  const progress=async()=> (await get('/api/inventory/orders')).orders.find((o:any)=>o.doNo==='LIMIT');
  const initial=await progress(),id=initial.sourceOrderId;
  assert.deepEqual([initial.ordered,initial.reserved,initial.planningEligible],[0,0,false]);
  const edit=await editInput(id,18.6);
  for(const actualMt of [0,-1,18.6001,'NaN'])assert.equal((await command({...edit,actualMt})).status,400);
  assert.equal((await command({...edit,confirmed:false})).status,409);
  assert.equal((await command({...edit,doNo:'DIFFERENT'})).status,400);
  const plan=(version:number,plannedQuantity:number)=>({type:'job.createFromSources',input:{orders:[{sourceOrderId:id,sourceOrderVersion:version,plannedQuantity}],date:ctx.targetIssueDate,lineId:'PM1',bin:'',remarks:''}});
  assert.equal((await command(plan(1,1))).status,409);
  await ok({...edit,ship:'Fictional destination',notes:'WhatsApp trial'});
  assert.equal((await command(edit)).status,409);
  const row=await get('/api/data/'+id),current=await progress();
  assert.deepEqual([row.quantity,row.orderContext.actualMt,current.ordered,current.reserved,current.netToPlan],[25,18.6,18.6,18.6,0]);
  assert.equal(row.versions.find((v:any)=>v.version===1).fields.shipToParty,'Fictional farm');
  const audit=row.orderContext.edits[0];assert.ok(audit.at&&audit.by&&audit.reason);
  assert.equal(JSON.parse(audit.before).actualMt,null);assert.equal(JSON.parse(audit.after).actualMt,18.6);
  await ok({type:'data.importBatch',inputs:[first]});
  await ok({type:'data.importBatch',inputs:[{...first,digest:hash('mixed'),rows:[...first.rows,...input(ctx,'NEXT',30,true).rows]}]});
  assert.equal((await get('/api/inventory/orders')).orders.length,2);
  const retained=await get('/api/data/'+id);
  assert.equal(retained.orderContext.actualMt,18.6);assert.equal(retained.shipToParty,'Fictional destination');assert.equal(retained.manualNotes,'WhatsApp trial');
  const backup=await get('/api/backup');assert.ok(backup.sourceData.discrepancies.length);
  await ok({type:'workspace.restore',backup});assert.equal((await get('/api/data/'+id)).orderContext.actualMt,18.6);
 });
 it('routes excess to review without applying fields or accepting a forged maximum',async()=>{
  const ctx=await baseline();await ok({type:'data.importBatch',inputs:[input(ctx,'ABOVE',25,true)]});
  const id=(await get('/api/inventory/orders')).orders[0].sourceOrderId;
  await ok({...await editInput(id,25.001),sold:'Should not save'});
  const row=await get('/api/data/'+id);assert.equal(row.orderContext.actualMt,null);assert.equal(row.soldToParty,'Fictional buyer');
  const backup=await get('/api/backup');const review=backup.sourceData.discrepancies[0];
  assert.match(review.id,/^actual-/);assert.equal(review.candidateFields.quantity,25.001);
  assert.equal((await command({type:'data.applySourceCorrection',reviewId:review.id,expectedSourceVersion:1,selectedFields:['quantity'],reason:'Denied'})).status,409);
  await ok({type:'workspace.restore',backup});
  await ok({type:'data.dismissSourceCorrection',reviewId:review.id,expectedSourceVersion:1,reason:'Confirmed corrected amount'});
  assert.equal((await command(await editInput(id,25.001))).status,409);
  await ok(await editInput(id,18.625));assert.equal((await get('/api/inventory/orders')).orders[0].reserved,18.625);
 });
 it('protects linked cards, completed output and collection from order edits',async()=>{
  const ctx=await baseline();await ok({type:'data.importBatch',inputs:[input(ctx,'POSTED',25,false)]});
  const id=(await get('/api/inventory/orders')).orders[0].sourceOrderId;
  await ok(await editInput(id,18.6));
  const plan=(plannedQuantity:number)=>({type:'job.createFromSources',input:{orders:[{sourceOrderId:id,sourceOrderVersion:2,plannedQuantity}],date:ctx.asOfDate,lineId:'PM2',bin:'',remarks:''}});
  assert.ok((await command(plan(19))).status>=400);
  const planned=await ok(plan(18.6)),jobId=planned.state.jobs[0].id;
  assert.equal((await command(await editInput(id,19))).status,409);
  await ok({type:'job.start',jobId});await ok({type:'job.complete',jobId,actualQuantityMt:19});
  assert.equal((await command({...await editInput(id,18.6),ship:'No'})).status,409);
  const [p]=(await get('/api/inventory/orders')).orders;assert.equal(p.reserved,18.6);assert.equal(p.ordered,18.6);
  await ok({type:'delivery.collectBatch',rows:[{sourceOrderId:id,quantity:18.6}],occurredOn:ctx.asOfDate,postingKey:randomUUID(),vehicle:'QA-01',remarks:'Trial'});
  assert.equal((await command(await editInput(id,19))).status,409);
 });
 it('applies the Malaysia future-only gate across year end',async()=>{
   const {validateNextDayInputs}=await import('../server/nextDayImport');
   const today={asOfDate:'2026-12-30',targetIssueDate:'2026-12-31'};
   const tomorrow={asOfDate:'2026-12-31',targetIssueDate:'2027-01-01'};
   const file=input(today,'YEAR-END',25,false);
   validateNextDayInputs([file],today);
   assert.throws(()=>validateNextDayInputs([file],tomorrow),/Malaysia import date changed/);
   assert.throws(()=>validateNextDayInputs([{...file,asOfDate:tomorrow.asOfDate}],tomorrow),/earlier orders/);
   validateNextDayInputs([input(tomorrow,'NEW-YEAR',25,false)],tomorrow);
 });
 it('loads pre-confirmation V10 without inventing demand confirmation or admitting new planning',async()=>{
   const ctx=await baseline();await importConfirmed({type:'data.importBatch',inputs:[input(ctx,'OLD',25,false)]});
   const backup=await get('/api/backup');
   backup.schemaVersion=10;
   for(const row of backup.sourceData.orders)delete row.orderContext;
   await ok({type:'workspace.restore',backup});
   const [p]=(await get('/api/inventory/orders')).orders;
   assert.equal(p.ordered,25);assert.equal(p.planningEligible,false);
   assert.equal((await get('/api/data/'+p.sourceOrderId)).orderContext?.actualMt,undefined);
   await ok(await editInput(p.sourceOrderId,19));
   const [updated]=(await get('/api/inventory/orders')).orders;
   assert.equal(updated.ordered,19);assert.equal(updated.planningEligible,true);
 });
 it('updates one physical batch, guards execution and never changes unrelated orders',async()=>{
  const ctx=await baseline();
  await importConfirmed({type:'data.importBatch',inputs:['A','B','C'].map((doNo,i)=>input(ctx,doNo,[10,20,30][i],false))});
  const ids=(await get('/api/data/selection?view=needs-production')).ids;
  assert.equal(ids.length,3);
  const orders=(await get('/api/inventory/orders')).orders.sort((a:any,b:any)=>a.doNo.localeCompare(b.doNo));
  const [a,b,c]=orders.map((o:any)=>o.sourceOrderId);
  const planned=await ok({type:'job.createFromSources',input:{orders:orders.map((o:any)=>({sourceOrderId:o.sourceOrderId,sourceOrderVersion:2,plannedQuantity:o.ordered})),date:ctx.asOfDate,lineId:'PM1',bin:'',remarks:''}});
  const jobId=planned.state.jobs[0].id;
  await ok({type:'data.batchOrderAction',sourceOrderIds:ids,action:'verify',reason:'Telephone confirmation'});
  const cancelled=await ok({type:'data.setPlanningControl',sourceOrderId:b,action:'cancel',reason:'Withdrawn',batchAction:'remove'});
  assert.equal(cancelled.state.jobs[0].quantityMt,40);
  assert.deepEqual(cancelled.state.jobs[0].sourceAllocations.map((r:any)=>r.sourceOrderId),[a,c]);
  const hold={type:'data.batchOrderAction',sourceOrderIds:[a,b],action:'hold',reason:'Confirm pickup',batchAction:'stock'};
  assert.equal((await command(hold)).status,409);
  const held=await ok({...hold,sourceOrderIds:[a]});
  assert.equal(held.state.jobs[0].quantityMt,40);
  assert.deepEqual(held.state.jobs[0].sourceAllocations.map((r:any)=>r.sourceOrderId),[c]);
  const started=await ok({type:'job.start',jobId});
  const stop={type:'data.setPlanningControl',sourceOrderId:c,action:'hold',reason:'Customer hold',batchAction:'remove'};
  assert.equal((await command(stop)).status,400);
  const protectedJob=(await ok({...stop,acknowledgeProtected:true})).state.jobs[0];
  assert.deepEqual(protectedJob,started.state.jobs[0]);
  assert.equal((await get('/api/data/selection')).ids.length,0);
 });
 it('removes empty cards, converts whole cards and distinguishes ready pickup from production delays',async()=>{
  const ctx=await baseline();
  await importConfirmed({type:'data.importBatch',inputs:[input(ctx,'READY',10,true),input(ctx,'SHORT',10,false),input(ctx,'MORE',10,false)]});
  const orders=(await get('/api/inventory/orders')).orders;
  const yesterday=new Date(Date.parse(ctx.asOfDate+'T12:00Z')-86400000).toISOString().slice(0,10);
  for(const row of orders)await ok({type:'data.verifyOrder',sourceOrderId:row.sourceOrderId,issueDate:ctx.asOfDate,reason:'Due today'});
  assert.equal((await get('/api/data')).stats.overdue,0);
  for(const row of orders)await ok({type:'data.verifyOrder',sourceOrderId:row.sourceOrderId,issueDate:yesterday,reason:'Original Issue Date'});
  assert.equal((await get('/api/data')).stats.overdue,1);
  assert.deepEqual((await get('/api/data?overdue=pickup')).items.map((row:any)=>row.doNo),['READY']);
  assert.equal((await get('/api/data?overdue=production')).total,2);
  for(const row of orders.filter((o:any)=>o.doNo!=='READY')){
    const sourceOrderId=row.sourceOrderId;
    const sourceOrderVersion=(await get('/api/data/'+sourceOrderId)).version;
    const card=(await ok({type:'job.createFromSources',input:{orders:[{sourceOrderId,sourceOrderVersion,plannedQuantity:10}],date:ctx.asOfDate,lineId:'PM1',bin:'',remarks:''}})).state.jobs.find((job:any)=>job.sourceOrderId===sourceOrderId||job.sourceAllocations?.some((r:any)=>r.sourceOrderId===sourceOrderId));
    const stock=row.doNo==='SHORT';
    const result=await ok({type:'data.setPlanningControl',sourceOrderId,action:'cancel',batchAction:stock?'stock':'remove',reason:'Withdrawn'});
    const updated=result.state.jobs.find((j:any)=>j.id===card.id);
    if(stock){assert.equal(updated.productionPurpose,'mts');assert.equal(updated.sourceOrderId,undefined);assert.equal(updated.quantityMt,10);}
    else assert.equal(updated.status,'cancelled');
  }
 });
 it('rejects malformed materials atomically and retains manual decisions when SAP changes',async()=>{
  const ctx=await baseline();
  const first=input(ctx,'QA-A',18,false),bad=input(ctx,'QA-B',2,true);
  const before=await get('/api/backup');
  for(const code of ['#N/A','-23','   ']){
    bad.rows[0].materialCode=code;
    assert.equal((await command({type:'data.importBatch',inputs:[first,bad]})).status,400);
  }
  const rejected=await get('/api/backup');
  assert.deepEqual(rejected.sourceData,before.sourceData);
  assert.deepEqual(rejected.inventory,before.inventory);
  await importConfirmed({type:'data.importBatch',inputs:[first]});
  const [order]=(await get('/api/inventory/orders')).orders;
  const tomorrowPlus=(n:number)=>new Date(Date.parse(ctx.targetIssueDate+'T12:00Z')+n*86400000).toISOString().slice(0,10);
  await ok({type:'data.quickEdit',revision:(await get('/api/workspace')).revision,reason:'Customer confirmation',
    changes:[{sourceOrderId:order.sourceOrderId,notes:'Dispatch note',issueDate:tomorrowPlus(1),medication:'M1',fmrOmed:'F1'}]});
  const saved=await get('/api/backup');
  const update=input(ctx,'QA-A',88,true);
  update.digest=hash('changed-observation');
  Object.assign(update.rows[0],{deliveryDate:tomorrowPlus(2),remark:'OUT',shipToParty:'Changed farm'});
  await importConfirmed({type:'data.importBatch',inputs:[update]});
  const after=await get('/api/backup');
  const {sapPresence:previous,...old}=saved.sourceData.orders[0];
  const {sapPresence,...retained}=after.sourceData.orders[0];
  assert.deepEqual(retained,old);
  assert.equal(previous.issueDate,ctx.targetIssueDate);
  assert.equal(sapPresence.issueDate,tomorrowPlus(2));
  assert.equal(sapPresence.fileKey,ctx.asOfDate+'|'+update.digest);
  assert.deepEqual(after.sourceData.versions,saved.sourceData.versions);
  assert.deepEqual(after.inventory.ledger,saved.inventory.ledger);
  assert.deepEqual(after.planning.jobs,saved.planning.jobs);
  const [current]=(await get('/api/inventory/orders')).orders;
  assert.deepEqual([current.manualNotes,current.dueDate,current.medication,current.fmrOmed,current.ordered,current.reserved],
    ['Dispatch note',tomorrowPlus(1),'M1','F1',18,0]);
 });

 it('compares SAP scope, preserves missing orders and excludes duplicate file retries',async()=>{
  const ctx=await baseline();
  const future=(n:number)=>new Date(Date.parse(ctx.targetIssueDate+'T12:00Z')+86400000*n).toISOString().slice(0,10);
  const file=(name:string,days:number[])=>({...input(ctx,name,5,true),rows:days.map(i=>({...input(ctx,'DO-'+i,5,true).rows[0],deliveryDate:future(i)}))});
  const apply=(name:string,days:number[])=>importConfirmed({type:'data.importBatch',inputs:[file(name,days)]});
  const rows=async()=> (await get('/api/inventory/orders')).orders.sort((a:any,b:any)=>a.doNo.localeCompare(b.doNo));
  await apply('initial',[0,1,2,3]);
  await apply('gap',[0,2]);await apply('gap',[0,2]);
  let data=await rows();
  assert.deepEqual(data.map((o:any)=>o.sapPresence.misses),[0,1,0,0]);
  assert.equal(data[1].planningControl,'active');assert.equal(data[1].reserved,5);
  await apply('next-gap',[0,2]);data=await rows();assert.equal(data[1].sapPresence.misses,2);
  await ok({type:'data.batchOrderAction',sourceOrderIds:[data[1].sourceOrderId],action:'verify',reason:'Customer confirmed'});
  const backup=await get('/api/backup');await ok({type:'workspace.restore',backup});
  data=await rows();assert.ok(data[1].sapPresence.verifiedAt);
  await apply('back',[1,2]);assert.equal((await rows())[1].sapPresence.misses,0);
 });

 it('collects several orders once, rejects wrong customers and overdraw, and reports corrections',async()=>{
  const ctx=await baseline();
  const inputA=input(ctx,'PICK-A',10,true),inputB=input(ctx,'PICK-B',10,true),other=input(ctx,'PICK-C',10,true);
  other.rows[0].soldToParty='Different buyer';
  await importConfirmed({type:'data.importBatch',inputs:[inputA,inputB,other]});
  const orders=async()=> (await get('/api/inventory/orders')).orders.sort((a:any,b:any)=>a.doNo.localeCompare(b.doNo));
  const [a,b,c]=(await orders()).map((o:any)=>o.sourceOrderId);
  const batch={type:'delivery.collectBatch',rows:[{sourceOrderId:a,quantity:10},{sourceOrderId:b,quantity:3.125}],occurredOn:ctx.asOfDate,postingKey:randomUUID(),vehicle:'QA-01',remarks:'Gate 2'};
  const before=await get('/api/backup');
  for(const row of [batch.rows[0],{sourceOrderId:b,quantity:0},{sourceOrderId:b,quantity:-1},{sourceOrderId:b,quantity:0.0001}]){
    assert.equal((await command({...batch,rows:[batch.rows[0],row]})).status,400);
  }
  assert.deepEqual((await get('/api/backup')).inventory,before.inventory);
  assert.equal((await command({...batch,rows:[batch.rows[0],{sourceOrderId:c,quantity:1}]})).status,409);
  assert.equal((await command({...batch,rows:[batch.rows[0],{sourceOrderId:b,quantity:11}]})).status,400);
  assert.equal((await orders())[0].delivered,0);
  await ok(batch);await ok(batch);
  assert.deepEqual((await orders()).map((o:any)=>o.delivered),[10,3.125,0]);
  const report=()=>get('/api/inventory/collections?from='+ctx.asOfDate+'&to='+ctx.asOfDate);
  const collected=await report();assert.equal(collected.length,2);assert.equal(collected[0].vehicle,'QA-01');
  await ok({type:'delivery.reverse',movementId:collected[0].id,quantity:1,reason:'Returned',postingKey:randomUUID()});
  await ok({type:'workspace.restore',backup:await get('/api/backup')});
  const restored=await report();assert.equal(restored[0].remarks,'Gate 2');assert.equal(restored[0].reversed,1);
 });

 it('quick edits roll back as a batch and preserve revisions, versions, notes and locked PMs',async()=>{
  const ctx=await baseline();
  await importConfirmed({type:'data.importBatch',inputs:[input(ctx,'FIRST',100,true),input(ctx,'LINKED',20,false)]});
  const rows=async()=> (await get('/api/inventory/orders')).orders as Array<{doNo:string;sourceOrderId:string;dueDate:string;manualNotes:string;medication:string}>;
  const [first,linked]=await Promise.all(['FIRST','LINKED'].map(async key=>(await rows()).find(r=>r.doNo===key)!.sourceOrderId));
  const created=await ok({type:'job.createFromSources',input:{orders:[{sourceOrderId:linked,sourceOrderVersion:2,plannedQuantity:20}],date:ctx.targetIssueDate,lineId:'PM1',bin:'',remarks:''}});
  const jobId=created.state.jobs[0].id;
  const revision=created.revision;
  const batch={type:'data.quickEdit',revision,reason:'Customer agreed',changes:[{sourceOrderId:first,notes:'private note',medication:'M1'},{sourceOrderId:linked,medication:'M2'}]};
  assert.equal((await command(batch)).status,409);
  assert.equal((await get('/api/workspace')).revision,revision);
  assert.equal((await rows()).find(r=>r.sourceOrderId===first)?.medication,'');
  assert.equal((await rows()).find(r=>r.sourceOrderId===first)?.manualNotes,'');
  const revised=new Date(Date.parse(ctx.targetIssueDate+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  const valid={...batch,changes:[batch.changes[0],{sourceOrderId:linked,issueDate:revised}]};
  assert.equal((await command({...valid,reason:''})).status,400);
  assert.equal((await command({...valid,changes:[{sourceOrderId:first,quantity:5}]})).status,400);
  const token=randomUUID();
  assert.equal((await command(valid,revision,token)).status,200);
  assert.equal((await command(valid,revision,token)).status,200);
  assert.equal((await command(valid)).status,409);
  assert.equal((await rows()).find(r=>r.sourceOrderId===linked)?.dueDate,revised);
  assert.equal((await get('/api/workspace')).revision,revision+1);
  const review={type:'data.reviewSchedule',revision:revision+1,jobId,lineId:'PM2',date:revised};
  await ok({type:'job.start',jobId});
  assert.equal((await command(review)).status,409);
  assert.notEqual((await command({...review,revision:revision+2})).status,200);
  const running=(await get('/api/workspace')).state.jobs[0];
  assert.equal(running.status,'running');assert.equal(running.lineId,'PM1');
  assert.equal(running.date,ctx.targetIssueDate);
 });

 it('prioritizes the linked order over earlier imports, shares only surplus and repairs old reservations',async()=>{
  const context=await baseline();
  await importConfirmed({type:'data.importBatch',inputs:[input(context,'FIRST',100,true),input(context,'LINKED',20,true)]});
  const orders=async()=> (await get('/api/inventory/orders')).orders as Array<{doNo:string;sourceOrderId:string;reserved:number;netToPlan:number;produced:number}>;
  const linked=(await orders()).find(row=>row.doNo==='LINKED')!;
  const sourceOrderId=linked.sourceOrderId;
  const plan=await ok({type:'job.createFromSources',input:{orders:[{sourceOrderId,sourceOrderVersion:2,plannedQuantity:20}],date:context.asOfDate,lineId:'PM1',bin:'',remarks:''}});
  const jobId=plan.state.jobs[0].id;
  await ok({type:'job.start',jobId});
  const check=async(own:number,shared:number)=>{
   const rows=await orders();
   assert.equal(rows.find(row=>row.doNo==='LINKED')!.reserved,own);
   assert.equal(rows.find(row=>row.doNo==='FIRST')!.reserved,shared);
  };
  await ok({type:'production.recordReceipt',jobId,totalActualQuantity:7.125});
  await check(7.125,30);
  await ok({type:'job.complete',jobId,actualQuantityMt:23});
  await check(20,33);
  const backup=await get('/api/backup');
  const stale=backup.inventory.reservations.map((row:any)=>({...row,quantityScaled:row.sourceOrderId===sourceOrderId?0:53000}));
  await ok({type:'workspace.restore',backup:{...backup,inventory:{...backup.inventory,reservations:stale}}});
  await check(20,33);
  await pool.query('UPDATE inventory_reservations SET quantity_scaled=CASE WHEN source_order_id=$1 THEN 0 ELSE 53000 END',[sourceOrderId]);
  const revision=(await get('/api/workspace')).revision;
  const store=new WorkspaceStore(pool);
  await store.initialize(createDefaultSettings());
  await check(20,33);
  await store.initialize(createDefaultSettings());
  assert.equal((await get('/api/workspace')).revision,revision+1);
  assert.deepEqual((await get('/api/backup')).inventory.ledger,backup.inventory.ledger);
  await ok({type:'delivery.record',sourceOrderId,quantity:8,postingKey:randomUUID()});
  await check(12,33);
  await ok({type:'production.correctJobTotal',jobId,correctedTotalQuantity:19,reason:'Scale correction',postingKey:randomUUID()});
  await check(11,30);
  assert.equal((await orders()).find(row=>row.doNo==='LINKED')!.netToPlan,1);
  await ok({type:'delivery.record',sourceOrderId,quantity:11,postingKey:randomUUID()});
  await check(0,30);
 });

 it('keeps new production after an opening stock pickup even when another order is released',async()=>{
  const context=await baseline();
  await importConfirmed({type:'data.importBatch',inputs:[input(context,'FIRST',100,true),input(context,'SECOND',50,true)]});
  const orders=async()=> (await get('/api/inventory/orders')).orders;
  const first=(await orders()).find((row:any)=>row.doNo==='FIRST').sourceOrderId;
  const sourceOrderId=(await orders()).find((row:any)=>row.doNo==='SECOND').sourceOrderId;
  await ok({type:'data.setPlanningControl',sourceOrderId:first,action:'cancel',reason:'Withdrawn'});
  await ok({type:'delivery.record',sourceOrderId,quantity:30,postingKey:randomUUID()});
  await ok({type:'data.setPlanningControl',sourceOrderId:first,action:'release',reason:'Reinstated'});
  const plan=await ok({type:'job.createFromSources',input:{orders:[{sourceOrderId,sourceOrderVersion:2,plannedQuantity:20}],date:context.asOfDate,lineId:'PM2',bin:'',remarks:''}});
  const jobId=plan.state.jobs[0].id;
  await ok({type:'job.start',jobId});
  await ok({type:'job.complete',jobId,actualQuantityMt:20});
  const second=(await orders()).find((row:any)=>row.sourceOrderId===sourceOrderId);
  assert.deepEqual([second.produced,second.delivered,second.reserved,second.netToPlan],[20,30,20,0]);
 });

 it('retains import stock choices, protects attributed output, corrects receipts and round-trips V10/legacy',async()=>{
  const context=await baseline(),own=input(context,'FICTION-OWN',100,false);await importConfirmed({type:'data.importBatch',inputs:[own,input(context,'FICTION-NORMAL',25,true)]});
  let orders=(await get('/api/inventory/orders')).orders,order=orders.find((row:any)=>row.doNo==='FICTION-OWN'),normal=orders.find((row:any)=>row.doNo==='FICTION-NORMAL');assert.equal(order.reserved,0);assert.equal(order.netToPlan,100);assert.equal(normal.reserved,25);
  const source=await get('/api/data/'+order.sourceOrderId);const plan=await ok({type:'job.createFromSources',input:{orders:[{sourceOrderId:source.id,sourceOrderVersion:source.version,plannedQuantity:100}],date:context.asOfDate,lineId:'PM1',bin:'',remarks:''}});const jobId=plan.state.jobs[0].id;
  await ok({type:'job.start',jobId});await ok({type:'production.recordReceipt',jobId,totalActualQuantity:20});
  orders=(await get('/api/inventory/orders')).orders;order=orders.find((row:any)=>row.sourceOrderId===order.sourceOrderId);assert.equal(order.reserved,20);assert.equal(orders.find((row:any)=>row.doNo==='FICTION-NORMAL').reserved,25);
  await ok({type:'delivery.record',sourceOrderId:order.sourceOrderId,quantity:10,occurredOn:context.asOfDate,postingKey:'fiction-pickup'});
  await ok({type:'production.correctJobTotal',jobId,correctedTotalQuantity:15,reason:'Fictional scale correction',postingKey:'fiction-correction'});
  order=(await get('/api/inventory/orders')).orders.find((row:any)=>row.sourceOrderId===order.sourceOrderId);assert.equal(order.reserved,5);assert.equal(order.orderNeed,85);assert.equal(order.delivered,10);
  await importConfirmed({type:'data.importBatch',inputs:[{...own,digest:hash('repeat'),useExistingStock:true}]});assert.equal((await get('/api/inventory/orders')).orders.find((row:any)=>row.sourceOrderId===order.sourceOrderId).useExistingStock,false);
  const backup=validateCurrentBackup(await get('/api/backup'));await ok({type:'workspace.restore',backup});assert.equal((await get('/api/inventory/orders')).orders.find((row:any)=>row.sourceOrderId===order.sourceOrderId).useExistingStock,false);
  const legacy={...backup,schemaVersion:9,sourceData:{...backup.sourceData,orders:backup.sourceData.orders.map(({orderContext:_ctx,...o})=>o)},inventory:{...backup.inventory,orders:backup.inventory.orders.map(({useExistingStock:_ignored,...row})=>row)}};await ok({type:'workspace.restore',backup:legacy});assert.ok((await get('/api/inventory/orders')).orders.every((row:any)=>row.useExistingStock===true));
 });

 it('clears atomically with recovery/config/accounts kept, rejects stale and redundant clears, and retries once',async()=>{
  const context=await baseline();await importConfirmed({type:'data.importBatch',inputs:[input(context,'FICTION-CLEAR',100,false)]});
  await ok({type:'catalog.create',input:{code:'FICTION-CATALOG',description:'Fictional product',defaultMode:'bulk'}});
  await ok({type:'job.create',input:{date:context.asOfDate,lineId:'PM2',orderNo:'FICTION-CLEAR-JOB',productCode:'5999',description:'FS 5999 FICTIONAL',mode:'bulk',bagCount:null,quantityMt:1,bin:'',remarks:''}});
  await ok({type:'handover.create',shiftDate:context.asOfDate,category:'reminder',note:'Fictional handover before reset'});
  const before=validateCurrentBackup(await get('/api/backup')),revision=(await get('/api/workspace')).revision,users=(await pool.query('SELECT id FROM auth_users ORDER BY id')).rows;
  const action={type:'workspace.clearBusinessData',reason:'Fictional isolated reset',confirmation:'DELETE'};
  assert.equal((await command(action,revision-1)).status,409);assert.equal((await command({...action,confirmation:'delete'})).status,400);
  await pool.query("CREATE FUNCTION controls_fail_clear() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.payload->>'type'='workspace.businessDataCleared' THEN RAISE EXCEPTION 'Fictional rollback'; END IF; RETURN NEW; END $$");
  await pool.query('CREATE TRIGGER controls_fail_clear BEFORE INSERT ON history_events FOR EACH ROW EXECUTE FUNCTION controls_fail_clear()');
  try{assert.equal((await command(action,revision)).status,500);}finally{await pool.query('DROP TRIGGER controls_fail_clear ON history_events');await pool.query('DROP FUNCTION controls_fail_clear()');}
  assert.deepEqual((await get('/api/backup')).inventory,before.inventory);assert.equal((await get('/api/workspace')).revision,revision);
  const id=randomUUID();assert.equal((await command(action,revision,id)).status,200);assert.equal((await command(action,revision,id)).status,200);
  const cleared=await get('/api/backup');assert.equal(cleared.planning.jobs.length,0);assert.equal(cleared.sourceData.orders.length,0);assert.equal(cleared.inventory.ledger.length,0);assert.equal(cleared.handoverNotes.notes.length,0);assert.deepEqual(cleared.inventory.items,before.inventory.items);assert.deepEqual(cleared.planning.settings,before.planning.settings);assert.deepEqual(cleared.planning.catalog,before.planning.catalog);assert.deepEqual((await pool.query('SELECT id FROM auth_users ORDER BY id')).rows,users);
  const previous=await get('/api/backup/previous');assert.deepEqual(previous.inventory,before.inventory);assert.deepEqual(previous.sourceData,before.sourceData);assert.deepEqual(previous.planning.jobs,before.planning.jobs);assert.deepEqual(previous.handoverNotes,before.handoverNotes);
  assert.equal((await command(action)).status,409);assert.deepEqual((await get('/api/backup/previous')).inventory,previous.inventory);await ok({type:'workspace.restore',backup:previous});assert.deepEqual((await get('/api/backup')).inventory,before.inventory);
 });

 it('corrects running/completed actual times without stock replay, rejects invalid times and Viewer writes',async()=>{
  const context=await baseline();await ok({type:'job.create',input:{date:context.asOfDate,lineId:'PM1',orderNo:'FICTION-TIMES',productCode:'5999',description:'FS 5999 FICTIONAL',mode:'bulk',bagCount:null,quantityMt:1,bin:'',remarks:''}});
  const jobId=(await get('/api/workspace')).state.jobs[0].id;await ok({type:'job.start',jobId});const locked=(await get('/api/workspace')).state.jobs[0].lockedSegments;
  const start=new Date(Date.now()-3600000).toISOString();await ok({type:'job.correctActualTimes',jobId,actualStart:start,reason:'Fictional delayed Start'});
  assert.equal((await command({type:'job.correctActualTimes',jobId,actualStart:new Date(Date.now()+3600000).toISOString(),reason:'Future rejected'})).status,400);
  await ok({type:'job.complete',jobId,actualQuantityMt:1});const before=await get('/api/backup'),end=new Date(Date.now()-1800000).toISOString();const correction={type:'job.correctActualTimes',jobId,actualStart:start,actualEnd:end,reason:'Fictional delayed Done'};const revision=(await get('/api/workspace')).revision,id=randomUUID();assert.equal((await command(correction,revision,id)).status,200);assert.equal((await command(correction,revision,id)).status,200);
  const after=await get('/api/backup'),job=after.planning.jobs[0];assert.equal(job.actualStart,start);assert.equal(job.actualEnd,end);assert.equal(job.actualQuantityMt,1);assert.deepEqual(job.lockedSegments,locked);assert.deepEqual(after.inventory,before.inventory);assert.equal(after.planning.events.filter((row:any)=>row.type==='job.actualTimesCorrected').length,2);
  assert.equal((await command({...correction,actualEnd:new Date(Date.parse(start)-1000).toISOString()})).status,400);
  assert.equal((await command({...correction,reason:''})).status,400);
  await cookieFor(base);assert.equal((await raw('/api/admin/users',{username:'controls.viewer',role:'viewer',password:'ViewerPass9'})).status,201);
  let response=await fetch(base+'/api/auth/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({username:'controls.viewer',password:'ViewerPass9'})});let cookie=response.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await raw('/api/auth/change-password',{currentPassword:'ViewerPass9',newPassword:'ViewerPass10'},cookie)).status,200);
  response=await fetch(base+'/api/auth/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({username:'controls.viewer',password:'ViewerPass10'})});cookie=response.headers.get('set-cookie')!.split(';')[0];
  for(const value of[correction,{type:'data.editOrder',version:1,revision:0,confirmed:true,sourceOrderId:'viewer',sold:'Demo',ship:'Trial',issueDate:context.targetIssueDate,notes:'',reason:'Denied',actualMt:19},{type:'workspace.clearBusinessData',reason:'Denied',confirmation:'DELETE'},{type:'data.importBatch',inputs:[input(context,'DENIED',1,false)]}])assert.equal((await raw('/api/commands',{expectedRevision:(await get('/api/workspace')).revision,commandId:randomUUID(),command:value},cookie)).status,403);
 });
});
