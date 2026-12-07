import { createTestAuth, cookieFor } from './api-auth-fixture';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import pg from 'pg';
import { createApp } from '../server/app';
import { runMigrations } from '../server/migrate';
import { WorkspaceStore } from '../server/store';
import { createDefaultSettings } from '../src/domain/defaults';
import { validatePortableBackupV10 } from '../server/sourceBackup';

const databaseUrl=process.env.TEST_DATABASE_URL;
const integration=databaseUrl?describe:describe.skip;

integration('daily handover API',()=>{
  let pool:pg.Pool,store:WorkspaceStore,server:Server,base:string;
  before(async()=>{
    assertDedicatedTestDatabase(databaseUrl!,process.env.DATABASE_URL);
    pool=new pg.Pool({connectionString:databaseUrl,max:6});await runMigrations(pool);await pool.query('TRUNCATE auth_sessions,security_audit,auth_users,command_receipts,handover_notes,history_events,jobs,workspace CASCADE');store=new WorkspaceStore(pool);
    server=createServer();await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const address=server.address();if(!address||typeof address==='string')throw new Error('No test port.');
    base=`http://127.0.0.1:${address.port}`;server.removeAllListeners('request');server.on('request',createApp({store,auth:createTestAuth(pool),hostPorts:new Set([address.port]),distDir:'Z:/missing',allowedOrigins:new Set([base])}));
  });
  beforeEach(async()=>{await pool.query('TRUNCATE command_receipts,handover_notes,history_events,jobs,workspace CASCADE');await store.initialize(createDefaultSettings());});
  after(async()=>{if(server)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));if(pool)await pool.end();});

  it('creates, filters, resolves and retries notes with server actor metadata',async()=>{
    const job=await command(0,'handover-job',{type:'job.create',input:{date:'2026-12-04',lineId:'PM2',orderNo:'DO-HANDOVER',productCode:'7.0312008522000',description:'FS 5220 FICTIONAL',bin:'A',mode:'bulk',bagCount:null,quantityMt:10,remarks:''}});assert.equal(job.status,200);
    const jobId=job.body.state.jobs[0].id;
    const created=await command(1,'handover-create',{type:'handover.create',shiftDate:'2026-12-04',category:'machine',note:'Inspect PM2 bearing',jobId});assert.equal(created.status,200);
    const retry=await command(1,'handover-create',{type:'handover.create',shiftDate:'2026-12-04',category:'machine',note:'Inspect PM2 bearing',jobId});assert.equal(retry.status,200);assert.equal(retry.body.revision,2);
    const list=await get('/api/handover?status=open&page=1');assert.equal(list.status,200);assert.equal(list.body.total,1);assert.equal(list.body.notes[0].lineId,'PM2');assert.match(list.body.notes[0].jobLabelSnapshot,/^5220/);assert.equal(list.body.notes[0].createdByUsername,'integration-admin');assert.equal(list.body.notes[0].resolvedAt,null);
    assert.equal((await get('/api/handover?status=resolved')).status,400);
    assert.equal((await get('/api/handover?shiftDate=2026-12-04&status=open&lineId=PM1&page=1')).body.total,0);
    const stale=await command(1,'handover-stale',{type:'handover.resolve',handoverId:list.body.notes[0].id});assert.equal(stale.status,409);assert.equal(stale.body.error.code,'STALE_REVISION');
    const resolved=await command(2,'handover-resolve',{type:'handover.resolve',handoverId:list.body.notes[0].id});assert.equal(resolved.status,200);
    const resolvedList=await get('/api/handover?shiftDate=2026-12-04&status=resolved&page=1');assert.equal(resolvedList.body.total,1);assert.equal(resolvedList.body.notes[0].resolvedByUsername,'integration-admin');
    const again=await command(3,'handover-resolve-again',{type:'handover.resolve',handoverId:list.body.notes[0].id});assert.equal(again.status,409);assert.equal(again.body.error.code,'HANDOVER_ALREADY_RESOLVED');
    assert.equal((await command(3,'handover-search',{type:'handover.create',shiftDate:'2026-12-04',category:'reminder',note:'Literal % _ \\ marker'})).status,200);
    const searched=await get('/api/handover?status=open&page=1&search='+encodeURIComponent('% _ \\'));assert.equal(searched.status,200);assert.equal(searched.body.total,1);assert.match(searched.body.notes[0].note,/Literal/);
    assert.equal((await get('/api/handover?status=open&page=2000001')).status,400);
    const audits=await pool.query<{count:string}>("SELECT count(*)::text count FROM security_audit WHERE action='business.command' AND details->>'commandType' LIKE 'handover.%'");assert.equal(audits.rows[0]?.count,'3');
  });

  it('allows viewer reads, rejects writes, and restores V9 while clearing legacy V8',async()=>{
    await cookieFor(base);
    assert.equal((await raw('/api/admin/users',{username:'handover.viewer',role:'viewer',password:'ViewerPass9'})).status,201);
    let login=await raw('/api/auth/login',{username:'handover.viewer',password:'ViewerPass9'});let viewerCookie=cookie(login.response);
    assert.equal((await raw('/api/auth/change-password',{currentPassword:'ViewerPass9',newPassword:'ViewerPass10'},viewerCookie)).status,200);
    login=await raw('/api/auth/login',{username:'handover.viewer',password:'ViewerPass10'});viewerCookie=cookie(login.response);
    assert.equal((await command(0,'backup-handover',{type:'handover.create',shiftDate:'2026-12-04',category:'reminder',note:'Check handover backup'})).status,200);
    assert.equal((await raw('/api/handover?status=open&page=1',undefined,viewerCookie)).status,200);
    assert.equal((await raw('/api/commands',{expectedRevision:1,commandId:'viewer-handover',command:{type:'handover.resolve',handoverId:'missing'}},viewerCookie)).status,403);
    const backup=validatePortableBackupV10((await get('/api/backup')).body);assert.equal(backup.handoverNotes.notes.length,1);
    const {handoverNotes:_ignored,...legacyFields}=backup;const legacy={...legacyFields,schemaVersion:8};
    assert.equal((await command(1,'restore-v8',{type:'workspace.restore',backup:legacy})).status,200);assert.equal((await get('/api/handover?status=open&page=1')).body.total,0);
    const previous=validatePortableBackupV10((await get('/api/backup/previous')).body);assert.equal(previous.handoverNotes.notes.length,1);
    assert.equal((await command(2,'restore-v9',{type:'workspace.restore',backup:previous})).status,200);assert.equal((await get('/api/handover?status=open&page=1')).body.total,1);
  });

  it('paginates all historical open items, searches staff and rejects invalid links atomically',async()=>{
    await pool.query(`INSERT INTO handover_notes(id,workspace_id,shift_date,category,note,created_at,created_by_username)
      SELECT 'page-'||n,1,'2026-12-03'::date,'reminder','Fictional handover '||n,now(),'Fictional planner' FROM generate_series(1,51) n`);
    const first=await get('/api/handover?status=open&page=1');assert.equal(first.body.total,51);assert.equal(first.body.notes.length,50);
    const second=await get('/api/handover?status=open&page=2');assert.equal(second.body.total,51);assert.equal(second.body.notes.length,1);
    assert.equal((await get('/api/handover?status=open&search=Fictional%20planner')).body.total,51);
    assert.equal((await command(0,'missing-linked-order',{type:'handover.create',shiftDate:'2026-12-04',category:'reminder',note:'Must roll back',sourceOrderId:'missing-order'})).status,404);
    assert.equal((await command(0,'missing-linked-job',{type:'handover.create',shiftDate:'2026-12-04',category:'reminder',note:'Must roll back',jobId:'missing-job'})).status,404);
    assert.equal((await get('/api/workspace')).body.revision,0);assert.equal((await get('/api/handover?status=open')).body.total,51);
    const context=(await get('/api/data/import-context')).body;
    const imported=await command(0,'order-reference',{type:'data.importBatch',inputs:[{fileName:'fictional-handover.xlsx',sheetName:'bag order',digest:'a'.repeat(64),asOfDate:context.asOfDate,rows:[{doNo:'FICTIONAL-HANDOVER-DO',materialCode:'7.9999999522050',description:'FS 5220 FICTIONAL 50KG',deliveryDate:context.targetIssueDate,soldToParty:'Fictional customer',shipToParty:'Fictional farm',quantity:10,unit:'Bags',deliveryLeadDays:1,remark:'',daysOutstanding:null,medication:'',fmrOmed:''}]}]});assert.equal(imported.status,200);
    const source=(await get('/api/data')).body.items[0];
    assert.equal((await command(1,'valid-order-reference',{type:'handover.create',shiftDate:context.asOfDate,category:'unfinished',note:'Check collection instructions',sourceOrderId:source.id})).status,200);
    const linked=await get('/api/handover?status=open&search=5220');assert.equal(linked.body.total,1);assert.match(linked.body.notes[0].orderLabelSnapshot,/FICTIONAL-HANDOVER-DO.*5220/);
  });

  async function command(expectedRevision:number,commandId:string,value:unknown){return raw('/api/commands',{expectedRevision,commandId,command:value});}
  async function get(path:string){return raw(path);}
  async function raw(path:string,payload?:unknown,cookieValue?:string){const response=await fetch(base+path,{method:payload===undefined?'GET':'POST',headers:{...(payload===undefined?{Accept:'application/json'}:{Origin:base,'Content-Type':'application/json'}),...(cookieValue?{Cookie:cookieValue}:{})},...(payload===undefined?{}:{body:JSON.stringify(payload)})});return{status:response.status,body:await response.json(),response};}
});

function cookie(response:Response){const value=response.headers.get('set-cookie');assert.ok(value);return value.split(';',1)[0]!;}
function assertDedicatedTestDatabase(testUrl:string,productionUrl:string|undefined){const test=new URL(testUrl);assert.ok(['localhost','127.0.0.1'].includes(test.hostname));assert.notEqual(testUrl,productionUrl);assert.match(test.pathname,/test/i);assert.notEqual(test.port,'5434');}
