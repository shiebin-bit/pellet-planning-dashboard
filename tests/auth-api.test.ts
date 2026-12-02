import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createApp } from "../server/app";
import { AuthStore } from "../server/auth";
import { runMigrations } from "../server/migrate";
import { WorkspaceStore } from "../server/store";
import { createDefaultSettings } from "../src/domain/defaults";

const databaseUrl=process.env.TEST_DATABASE_URL;
const integration=databaseUrl?describe:describe.skip;
const BOOTSTRAP="auth-api-bootstrap-token";
const ADMIN_PASSWORD="Adm1n123";
const VIEWER_PASSWORD="Correct Horse Battery 2";

integration("authentication and authorization API",()=>{
  let pool:pg.Pool,server:Server,base:string,auth:RaceAuthStore,adminCookie:string,adminId:string,viewerId:string;
  before(async()=>{
    assertDedicatedTestDatabase(databaseUrl!,process.env.DATABASE_URL);
    pool=new pg.Pool({connectionString:databaseUrl,max:6});await runMigrations(pool);
    await pool.query("TRUNCATE auth_sessions,security_audit,auth_users,command_receipts,history_events,jobs,workspace CASCADE");
    const workspace=new WorkspaceStore(pool);await workspace.initialize(createDefaultSettings());
    server=createServer();await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
    const address=server.address();if(!address||typeof address==="string")throw new Error("Test server has no port.");
    base=`http://127.0.0.1:${address.port}`;
    auth=new RaceAuthStore(pool,BOOTSTRAP);
    server.removeAllListeners("request");server.on("request",createApp({store:workspace,auth,hostPorts:new Set([address.port]),distDir:"Z:/missing",allowedOrigins:new Set([base])}));
  });
  after(async()=>{
    if(server)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    if(pool){await pool.query("TRUNCATE auth_sessions,security_audit,auth_users CASCADE");await pool.end();}
  });

  it("requires login, consumes local setup once and enforces viewer read-only access",async()=>{
    assert.equal((await call("/api/workspace")).status,401);
    assert.deepEqual(await body(await call("/api/auth/session")),{user:null,setupRequired:true});
    const tooShortSetup=await call("/api/auth/setup",{token:BOOTSTRAP,username:"planner.admin",password:"1234567"});
    assert.equal(tooShortSetup.status,400);assert.match((await body(tooShortSetup)).error.message,/8-128/);
    const setup=await call("/api/auth/setup",{token:BOOTSTRAP,username:"planner.admin",password:ADMIN_PASSWORD});
    assert.equal(setup.status,200);adminCookie=cookie(setup);const setupBody=await body(setup);adminId=setupBody.user.id;assert.equal(setupBody.user.role,"admin");
    assert.equal("displayName" in setupBody.user,false);
    assert.equal((await call("/api/auth/setup",{token:BOOTSTRAP,username:"second",password:ADMIN_PASSWORD})).status,409);

    assert.equal((await call("/api/admin/users",{username:"short.viewer",role:"viewer",password:"1234567"},adminCookie)).status,400);
    assert.equal((await call("/api/admin/users",{username:"legacy.viewer",displayName:"Legacy",role:"viewer",password:VIEWER_PASSWORD},adminCookie)).status,400);
    const created=await call("/api/admin/users",{username:"readonly.viewer",role:"viewer",password:VIEWER_PASSWORD},adminCookie);
    assert.equal(created.status,201);viewerId=(await body(created)).user.id;
    const viewerLogin=await call("/api/auth/login",{username:"READONLY.VIEWER",password:VIEWER_PASSWORD});assert.equal(viewerLogin.status,200);const temporaryViewerCookie=cookie(viewerLogin);
    assert.equal((await call("/api/workspace",undefined,temporaryViewerCookie)).status,403,"temporary passwords cannot read business data");
    assert.equal((await call("/api/auth/change-password",{currentPassword:VIEWER_PASSWORD,newPassword:"1234567"},temporaryViewerCookie)).status,400);
    const changed=await call("/api/auth/change-password",{currentPassword:VIEWER_PASSWORD,newPassword:"Correct Horse Battery 3"},temporaryViewerCookie);assert.equal(changed.status,200);
    assert.match(changed.headers.get("set-cookie")??"",/Max-Age=0/);
    const viewerCookie=cookie(await call("/api/auth/login",{username:"readonly.viewer",password:"Correct Horse Battery 3"}));
    const initial=await body(await call("/api/workspace",undefined,adminCookie));
    const adminWrite=await call("/api/commands",{expectedRevision:initial.revision,commandId:"admin-write",command:{type:"workspace.resetDemo",date:"2026-11-30"}},adminCookie);
    assert.equal(adminWrite.status,200);
    assert.equal((await call("/api/commands",{expectedRevision:initial.revision,commandId:"admin-write",command:{type:"workspace.resetDemo",date:"2026-11-30"}},adminCookie)).status,200,"retry returns the receipt without a second write");
    const viewerWorkspace=await body(await call("/api/workspace",undefined,viewerCookie));
    assert.equal(viewerWorkspace.previousBackup,null,"Viewer workspace reads do not expose the recovery copy");
    assert.equal(viewerWorkspace.canUndo,false,"Viewer workspace reads do not expose undo state");
    assert.equal((await call("/api/operations-summary",undefined,viewerCookie)).status,200);
    for(const path of ["/api/backup","/api/backup/status","/api/backup/previous","/api/admin/users"]){
      assert.equal((await call(path,undefined,viewerCookie)).status,403,`${path} is administrator-only`);
    }
    const command={expectedRevision:0,commandId:"viewer-write",command:{type:"workspace.resetDemo",date:"2026-11-30"}};
    assert.equal((await call("/api/commands",command,viewerCookie)).status,403);
    const notesCommand={expectedRevision:1,commandId:"viewer-notes",command:{type:"data.setOrderNotes",sourceOrderId:"fictional-order",notes:"Not allowed"}};
    assert.equal((await call("/api/commands",notesCommand,viewerCookie)).status,403);
    assert.equal((await call("/api/inventory/draft",{fromDate:"2026-12-01",toDate:"2026-12-01"},viewerCookie)).status,403);
    assert.equal((await call("/api/data/preview",{},viewerCookie)).status,403);
    assert.equal((await call("/api/inventory/daily-import/preview",{},viewerCookie)).status,403);
    assert.equal((await call("/api/admin/users",{username:"blocked",role:"viewer",password:"Correct Horse Battery 9"},viewerCookie)).status,403);
    assert.equal((await call(`/api/admin/users/${viewerId}`,{active:true},viewerCookie,"PATCH")).status,403);
    assert.equal((await call(`/api/admin/users/${viewerId}/reset-password`,{password:"Correct Horse Battery 9"},viewerCookie)).status,403);

    const audits=await pool.query<{count:string}>("SELECT count(*)::text AS count FROM security_audit WHERE action='business.command' AND details->>'commandId'='admin-write'");
    assert.equal(audits.rows[0]?.count,"1","idempotent command retry does not duplicate its audit entry");

    const race=auth.pauseNextLogin();
    const oldPasswordLogin=call("/api/auth/login",{username:"readonly.viewer",password:"Correct Horse Battery 3"});
    await race.verified;
    assert.equal((await call(`/api/admin/users/${viewerId}/reset-password`,{password:"1234567"},adminCookie)).status,400);
    const reset=await call(`/api/admin/users/${viewerId}/reset-password`,{password:"Correct Horse Battery 4"},adminCookie);assert.equal(reset.status,200);
    race.release();
    assert.equal((await oldPasswordLogin).status,401,"a password reset cannot be bypassed by an already-verified old-password login");
    assert.equal((await call("/api/workspace",undefined,viewerCookie)).status,401,"password reset revokes existing sessions");
    const resetSession=cookie(await call("/api/auth/login",{username:"readonly.viewer",password:"Correct Horse Battery 4"}));
    const passwordRace=auth.pauseNextPasswordChange();
    const staleChange=call("/api/auth/change-password",{currentPassword:"Correct Horse Battery 4",newPassword:"Correct Horse Battery 5"},resetSession);
    await passwordRace.prepared;
    assert.equal((await call(`/api/admin/users/${viewerId}/reset-password`,{password:"Correct Horse Battery 6"},adminCookie)).status,200);
    passwordRace.release();
    assert.equal((await staleChange).status,401,"a concurrent reset wins over a prepared password change");
    assert.equal((await call("/api/auth/login",{username:"readonly.viewer",password:"Correct Horse Battery 5"})).status,401);
    assert.equal((await call("/api/auth/login",{username:"readonly.viewer",password:"Correct Horse Battery 6"})).status,200);
    const disabled=await call(`/api/admin/users/${viewerId}`,{active:false},adminCookie,"PATCH");assert.equal(disabled.status,200);
    assert.equal((await call("/api/auth/login",{username:"readonly.viewer",password:"Correct Horse Battery 6"})).status,401);
    const lastAdmin=await call(`/api/admin/users/${adminId}`,{active:false},adminCookie,"PATCH");assert.equal(lastAdmin.status,409);assert.equal((await body(lastAdmin)).error.code,"LAST_ADMIN");
  });

  it("rejects cross-site login and serializes concurrent last-administrator changes",async()=>{
    const cross=await fetch(base+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://attacker.example"},body:JSON.stringify({username:"planner.admin",password:ADMIN_PASSWORD})});assert.equal(cross.status,403);
    const created=await call("/api/admin/users",{username:"second.admin",role:"admin",password:"Correct Horse Battery 5"},adminCookie);
    assert.equal(created.status,201);const secondId=(await body(created)).user.id;
    const temporary=cookie(await call("/api/auth/login",{username:"second.admin",password:"Correct Horse Battery 5"}));
    assert.equal((await call("/api/admin/users",undefined,temporary)).status,403,"temporary administrators cannot use admin routes");
    assert.equal((await call("/api/auth/change-password",{currentPassword:"Correct Horse Battery 5",newPassword:"Correct Horse Battery 6"},temporary)).status,200);
    const secondCookie=cookie(await call("/api/auth/login",{username:"second.admin",password:"Correct Horse Battery 6"}));
    const results=await Promise.all([
      call(`/api/admin/users/${adminId}`,{active:false},adminCookie,"PATCH"),
      call(`/api/admin/users/${secondId}`,{active:false},secondCookie,"PATCH"),
    ]);
    assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
    const active=await pool.query<{count:string}>("SELECT count(*)::text AS count FROM auth_users WHERE active=true AND role='admin'");
    assert.equal(active.rows[0]?.count,"1");

    const statuses=[];
    for(let attempt=0;attempt<6;attempt++)statuses.push((await fetch(base+"/api/auth/login",{method:"POST",headers:{"Content-Type":"application/json",Origin:base,"X-Forwarded-For":"203.0.113.77"},body:JSON.stringify({username:`missing-${attempt}`,password:"Correct Horse Battery 7"})})).status);
    assert.deepEqual(statuses,[401,401,401,401,401,429],"repeated attempts from one client are throttled");
  });

  function call(path:string,payload?:unknown,cookieValue?:string,method="POST") { return fetch(base+path,{method:payload===undefined?"GET":method,headers:{...(payload===undefined?{Accept:"application/json"}:{"Content-Type":"application/json",Origin:base}),...(cookieValue?{Cookie:cookieValue}:{})},...(payload===undefined?{}:{body:JSON.stringify(payload)})}); }
});

function cookie(response:Response):string{const value=response.headers.get("set-cookie");assert.ok(value);return value.split(";",1)[0]!;}
async function body(response:Response){return response.json() as Promise<any>;}
function assertDedicatedTestDatabase(testUrl:string,productionUrl:string|undefined){const test=new URL(testUrl);assert.ok(["localhost","127.0.0.1"].includes(test.hostname));assert.notEqual(testUrl,productionUrl);assert.match(test.pathname,/test/i);}

class RaceAuthStore extends AuthStore {
  private barrier: { verified: Promise<void>; markVerified: () => void; released: Promise<void>; release: () => void } | null = null;
  private passwordBarrier: { prepared: Promise<void>; markPrepared: () => void; released: Promise<void>; release: () => void } | null = null;
  pauseNextLogin() {
    let markVerified!:()=>void,release!:()=>void;
    const verified=new Promise<void>(resolve=>{markVerified=resolve;});
    const released=new Promise<void>(resolve=>{release=resolve;});
    this.barrier={verified,markVerified,released,release};
    return {verified,release};
  }
  protected override async afterPasswordVerification(){
    const barrier=this.barrier;
    if(!barrier)return;
    barrier.markVerified();
    await barrier.released;
    if(this.barrier===barrier)this.barrier=null;
  }
  pauseNextPasswordChange(){
    let markPrepared!:()=>void,release!:()=>void;
    const prepared=new Promise<void>(resolve=>{markPrepared=resolve;});
    const released=new Promise<void>(resolve=>{release=resolve;});
    this.passwordBarrier={prepared,markPrepared,released,release};
    return {prepared,release};
  }
  protected override async afterPasswordChangePreparation(){
    const barrier=this.passwordBarrier;
    if(!barrier)return;
    barrier.markPrepared();
    await barrier.released;
    if(this.passwordBarrier===barrier)this.passwordBarrier=null;
  }
}
