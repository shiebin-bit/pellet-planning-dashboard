import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type pg from "pg";
import type { AuthRole, AuthSessionResponse, AuthUser } from "../src/domain/auth";
import { ApiError, badRequest } from "./errors";

const COOKIE = "millplan_session";
const SESSION_SECONDS = 12 * 60 * 60;
const BOOTSTRAP_SECONDS = 15 * 60;
const SCRYPT_N = 1 << 15;
const SCRYPT_R = 8;
const SCRYPT_P = 3;
const KEY_BYTES = 64;
const MAX_LOGIN_BUCKETS = 10_000;
const MAX_ACTIVE_KDFS = 4;
const MAX_QUEUED_KDFS = 32;
const GLOBAL_LOGIN_ATTEMPTS_PER_MINUTE = 100;
let activeKdfs = 0;
const kdfWaiters: Array<() => void> = [];

interface UserRow {
  id: string; username: string; username_key: string; display_name: string; role: AuthRole;
  active: boolean; must_change_password: boolean; password_hash: string;
  created_at: Date | string; updated_at: Date | string; last_login_at: Date | string | null;
}

export interface AuthenticatedRequest extends Request { authUser?: AuthUser }
export interface AuthService {
  setupRequired(): Promise<boolean>;
  session(rawToken: string | null): Promise<AuthUser | null>;
  login(username: string, password: string, remoteAddress: string): Promise<{ user: AuthUser; token: string }>;
  setup(token: string, input: NewUserInput): Promise<{ user: AuthUser; token: string }>;
  logout(rawToken: string | null, actorId?: string): Promise<void>;
  changePassword(userId: string, currentPassword: string, nextPassword: string): Promise<AuthUser>;
  listUsers(): Promise<AuthUser[]>;
  createUser(actorId: string, input: NewUserInput): Promise<AuthUser>;
  updateUser(actorId: string, targetId: string, patch: UserPatch): Promise<AuthUser>;
  resetPassword(actorId: string, targetId: string, password: string): Promise<AuthUser>;
}

export class AuthStore implements AuthService {
  private bootstrapToken: string | null;
  private readonly bootstrapExpiresAt: number | null;
  private readonly failures = new Map<string, { count: number; blockedUntil: number; touchedAt: number }>();
  private readonly loginAttempts: number[] = [];

  constructor(private readonly pool: pg.Pool, bootstrapToken?: string) {
    this.bootstrapToken = bootstrapToken ?? null;
    this.bootstrapExpiresAt = bootstrapToken ? Date.now() + BOOTSTRAP_SECONDS * 1_000 : null;
  }

  async setupRequired(): Promise<boolean> {
    const result = await this.pool.query<{ exists: boolean }>("SELECT EXISTS (SELECT 1 FROM auth_users) AS exists");
    return !result.rows[0]?.exists;
  }

  async session(rawToken: string | null): Promise<AuthUser | null> {
    if (!rawToken) return null;
    const result = await this.pool.query<UserRow>(`
      SELECT u.* FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active=true
    `, [tokenHash(rawToken)]);
    const row = result.rows[0];
    if (!row) return null;
    void this.pool.query("UPDATE auth_sessions SET last_seen_at=now() WHERE token_hash=$1", [tokenHash(rawToken)]).catch(() => undefined);
    return publicUser(row);
  }

  async login(username: string, password: string, remoteAddress: string): Promise<{ user: AuthUser; token: string }> {
    const key = usernameKey(username);
    const throttles = [`ip:${remoteAddress}`, `username:${key}`];
    for (const throttle of throttles) this.assertNotThrottled(throttle);
    this.recordGlobalLoginAttempt();
    const result = await this.pool.query<UserRow>("SELECT * FROM auth_users WHERE username_key=$1", [key]);
    const row = result.rows[0];
    const valid = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !row.active || !valid) {
      for (const throttle of throttles) this.recordFailure(throttle);
      throw new ApiError(401, "INVALID_CREDENTIALS", "Username or password is incorrect.");
    }
    await this.afterPasswordVerification();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const currentResult = await client.query<UserRow>("SELECT * FROM auth_users WHERE id=$1 FOR UPDATE", [row.id]);
      const current = currentResult.rows[0];
      if (!current || !current.active || current.password_hash !== row.password_hash) {
        for (const throttle of throttles) this.recordFailure(throttle);
        throw new ApiError(401, "INVALID_CREDENTIALS", "Username or password is incorrect.");
      }
      const token = await this.createSession(current.id, client);
      const updated = await client.query<UserRow>("UPDATE auth_users SET last_login_at=now() WHERE id=$1 RETURNING *", [current.id]);
      await insertAudit(client, current.id, "auth.login", current.id, {});
      await client.query("COMMIT");
      for (const throttle of throttles) this.failures.delete(throttle);
      return { user: publicUser(updated.rows[0]!), token };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async setup(token: string, input: NewUserInput): Promise<{ user: AuthUser; token: string }> {
    validateBootstrapToken(token, this.bootstrapToken, this.bootstrapExpiresAt);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("LOCK TABLE auth_users IN EXCLUSIVE MODE");
      const count = await client.query<{ count: string }>("SELECT count(*)::text AS count FROM auth_users");
      if (count.rows[0]?.count !== "0") throw new ApiError(409, "SETUP_COMPLETE", "The first administrator has already been created.");
      const row = await insertUser(client, { ...input, role: "admin" }, false);
      await insertAudit(client, row.id, "auth.setup", row.id, {});
      await client.query("COMMIT");
      this.bootstrapToken = null;
      return { user: publicUser(row), token: await this.createSession(row.id) };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }

  async logout(rawToken: string | null, actorId?: string): Promise<void> {
    if (rawToken) await this.pool.query("DELETE FROM auth_sessions WHERE token_hash=$1", [tokenHash(rawToken)]);
    if (actorId) await this.audit(actorId, "auth.logout", actorId, {});
  }

  async changePassword(userId: string, currentPassword: string, nextPassword: string): Promise<AuthUser> {
    const observedResult = await this.pool.query<UserRow>("SELECT * FROM auth_users WHERE id=$1 AND active=true", [userId]);
    const observed = observedResult.rows[0];
    if (!observed || !await verifyPassword(currentPassword, observed.password_hash)) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Current password is incorrect.");
    }
    const passwordHash = await hashPassword(nextPassword);
    await this.afterPasswordChangePreparation();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const currentResult = await client.query<UserRow>("SELECT * FROM auth_users WHERE id=$1 FOR UPDATE", [userId]);
      const current = currentResult.rows[0];
      if (!current || !current.active || current.password_hash !== observed.password_hash) {
        throw new ApiError(401, "INVALID_CREDENTIALS", "Current password is incorrect.");
      }
      const updated = await client.query<UserRow>("UPDATE auth_users SET password_hash=$2,must_change_password=false,updated_at=now() WHERE id=$1 RETURNING *", [userId, passwordHash]);
      await client.query("DELETE FROM auth_sessions WHERE user_id=$1", [userId]);
      await insertAudit(client, userId, "auth.password_changed", userId, {});
      await client.query("COMMIT");
      return publicUser(updated.rows[0]!);
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async listUsers(): Promise<AuthUser[]> {
    const result = await this.pool.query<UserRow>("SELECT * FROM auth_users ORDER BY username_key");
    return result.rows.map(publicUser);
  }

  async createUser(actorId: string, input: NewUserInput): Promise<AuthUser> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const row = await insertUser(client, input, true);
      await insertAudit(client, actorId, "auth.user_created", row.id, { role: row.role });
      await client.query("COMMIT");
      return publicUser(row);
    } catch (error) { await client.query("ROLLBACK"); throw translateConstraint(error); }
    finally { client.release(); }
  }

  async updateUser(actorId: string, targetId: string, patch: UserPatch): Promise<AuthUser> {
    if (!Object.keys(patch).length) throw badRequest("At least one account field is required.");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("LOCK TABLE auth_users IN SHARE ROW EXCLUSIVE MODE");
      const result = await client.query<UserRow>("SELECT * FROM auth_users WHERE id=$1 FOR UPDATE", [targetId]);
      const old = result.rows[0];
      if (!old) throw new ApiError(404, "USER_NOT_FOUND", "User account not found.");
      const role = patch.role ?? old.role;
      const active = patch.active ?? old.active;
      if (old.role === "admin" && old.active && (role !== "admin" || !active)) await assertAnotherAdmin(client, targetId);
      const displayName = patch.displayName === undefined ? old.display_name : validDisplayName(patch.displayName);
      const updated = await client.query<UserRow>("UPDATE auth_users SET display_name=$2,role=$3,active=$4,updated_at=now() WHERE id=$1 RETURNING *", [targetId, displayName, role, active]);
      if (!active || role !== old.role) await client.query("DELETE FROM auth_sessions WHERE user_id=$1", [targetId]);
      await insertAudit(client, actorId, "auth.user_updated", targetId, { role, active });
      await client.query("COMMIT");
      return publicUser(updated.rows[0]!);
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  async resetPassword(actorId: string, targetId: string, password: string): Promise<AuthUser> {
    const passwordHash = await hashPassword(password);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const updated = await client.query<UserRow>("UPDATE auth_users SET password_hash=$2,must_change_password=true,updated_at=now() WHERE id=$1 RETURNING *", [targetId, passwordHash]);
      if (!updated.rows[0]) throw new ApiError(404, "USER_NOT_FOUND", "User account not found.");
      await client.query("DELETE FROM auth_sessions WHERE user_id=$1", [targetId]);
      await insertAudit(client, actorId, "auth.password_reset", targetId, {});
      await client.query("COMMIT");
      return publicUser(updated.rows[0]);
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  }

  private async createSession(userId: string, queryable: pg.Pool | pg.PoolClient = this.pool): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await queryable.query("DELETE FROM auth_sessions WHERE expires_at<=now()");
    await queryable.query("INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+make_interval(secs=>$3))", [tokenHash(token), userId, SESSION_SECONDS]);
    return token;
  }
  private async audit(actor: string | null, action: string, target: string | null, details: object) { await this.pool.query("INSERT INTO security_audit(id,actor_user_id,action,target_user_id,details) VALUES($1,$2,$3,$4,$5)", [randomUUID(), actor, action, target, details]); }
  private assertNotThrottled(key: string) { const row=this.failures.get(key); if (row?.blockedUntil && row.blockedUntil>Date.now()) throw new ApiError(429,"LOGIN_THROTTLED","Too many sign-in attempts. Try again later."); }
  private recordFailure(key: string) { if(this.failures.size>=MAX_LOGIN_BUCKETS){const oldest=[...this.failures].sort((a,b)=>a[1].touchedAt-b[1].touchedAt)[0]?.[0];if(oldest)this.failures.delete(oldest);} const old=this.failures.get(key);const count=(old?.count??0)+1;this.failures.set(key,{count,blockedUntil:count>=5?Date.now()+15*60_000:0,touchedAt:Date.now()}); }
  private recordGlobalLoginAttempt() {
    const cutoff=Date.now()-60_000;
    while(this.loginAttempts[0]!==undefined&&this.loginAttempts[0]<cutoff)this.loginAttempts.shift();
    if(this.loginAttempts.length>=GLOBAL_LOGIN_ATTEMPTS_PER_MINUTE)throw new ApiError(429,"LOGIN_THROTTLED","Too many sign-in attempts. Try again later.");
    this.loginAttempts.push(Date.now());
  }
  /** Test seam for deterministic reset/login linearization; production does no work here. */
  protected async afterPasswordVerification():Promise<void>{}
  /** Test seam for deterministic password-change/reset linearization; production does no work here. */
  protected async afterPasswordChangePreparation():Promise<void>{}
}

export interface NewUserInput { username: string; displayName: string; role: AuthRole; password: string }
export interface UserPatch { displayName?: string; role?: AuthRole; active?: boolean }

export function sessionCookie(request: Request, token: string): string { return `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}${request.secure ? "; Secure" : ""}`; }
export function clearSessionCookie(request: Request): string { return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${request.secure ? "; Secure" : ""}`; }
export function readSessionCookie(request: Request): string | null { const raw=request.get("Cookie")??"";for(const item of raw.split(";")){const [name,...value]=item.trim().split("=");if(name===COOKIE){try{return decodeURIComponent(value.join("="));}catch{return null;}}}return null; }

export function requireSession(auth: Pick<AuthService,"session">) { return async (request: AuthenticatedRequest,_response:Response,next:NextFunction) => { try { const user=await auth.session(readSessionCookie(request)); if(!user) throw new ApiError(401,"AUTH_REQUIRED","Sign in to continue."); request.authUser=user; next(); } catch(error){next(error);} }; }
export function requirePasswordChanged(request: AuthenticatedRequest,_response:Response,next:NextFunction) { if(request.authUser?.mustChangePassword) next(new ApiError(403,"PASSWORD_CHANGE_REQUIRED","Change your temporary password before continuing.")); else next(); }
export function requireAdmin(request: AuthenticatedRequest,_response:Response,next:NextFunction) { if(request.authUser?.role!=="admin" || request.authUser.mustChangePassword) next(new ApiError(403,"ADMIN_REQUIRED",request.authUser?.mustChangePassword?"Change your temporary password before continuing.":"Administrator access is required.")); else next(); }

export function sessionResponse(user: AuthUser | null, setupRequired: boolean): AuthSessionResponse { return {user,setupRequired}; }
export function parseNewUser(value: unknown, forcedRole?: AuthRole): NewUserInput { const body=object(value); exact(body,["username","displayName","password",...(forcedRole?[]:["role"])]);return{username:validUsername(body.username),displayName:validDisplayName(body.displayName),password:validPassword(body.password),role:forcedRole??validRole(body.role)}; }
export function parsePatch(value: unknown): UserPatch { const body=object(value);for(const key of Object.keys(body))if(!["displayName","role","active"].includes(key))throw badRequest(`Request field ${key} is not supported.`);const patch:UserPatch={};if("displayName" in body)patch.displayName=validDisplayName(body.displayName);if("role" in body)patch.role=validRole(body.role);if("active" in body){if(typeof body.active!=="boolean")throw badRequest("active must be true or false.");patch.active=body.active;}return patch; }
export function parsePassword(value: unknown, name="password"): string { const body=object(value);exact(body,[name]);return validPassword(body[name]); }
export function parseChangePassword(value:unknown){const body=object(value);exact(body,["currentPassword","newPassword"]);if(typeof body.currentPassword!=="string"||body.currentPassword.length>128)throw badRequest("Current password is invalid.");return{currentPassword:body.currentPassword,newPassword:validPassword(body.newPassword)};}
export function parseLogin(value:unknown){const body=object(value);exact(body,["username","password"]);if(typeof body.username!=="string"||typeof body.password!=="string"||body.username.length>80||body.password.length>128)throw new ApiError(401,"INVALID_CREDENTIALS","Username or password is incorrect.");return{username:body.username,password:body.password};}
export function parseSetup(value:unknown){const body=object(value);exact(body,["token","username","displayName","password"]);if(typeof body.token!=="string"||body.token.length>256)throw new ApiError(403,"INVALID_SETUP_TOKEN","Setup token is invalid or expired.");return{token:body.token,input:parseNewUser({username:body.username,displayName:body.displayName,password:body.password},"admin")};}

async function insertUser(client:pg.PoolClient,input:NewUserInput,mustChange:boolean):Promise<UserRow>{const username=validUsername(input.username),displayName=validDisplayName(input.displayName),passwordHash=await hashPassword(input.password);const result=await client.query<UserRow>("INSERT INTO auth_users(id,username,username_key,display_name,role,active,must_change_password,password_hash) VALUES($1,$2,$3,$4,$5,true,$6,$7) RETURNING *",[randomUUID(),username,usernameKey(username),displayName,input.role,mustChange,passwordHash]);return result.rows[0]!;}
async function assertAnotherAdmin(client:pg.PoolClient,excluded:string){const result=await client.query<{exists:boolean}>("SELECT EXISTS(SELECT 1 FROM auth_users WHERE id<>$1 AND role='admin' AND active=true) AS exists",[excluded]);if(!result.rows[0]?.exists)throw new ApiError(409,"LAST_ADMIN","The last active administrator cannot be disabled or changed to Viewer.");}
async function insertAudit(client:pg.PoolClient,actor:string|null,action:string,target:string|null,details:object){await client.query("INSERT INTO security_audit(id,actor_user_id,action,target_user_id,details) VALUES($1,$2,$3,$4,$5)",[randomUUID(),actor,action,target,details]);}
function translateConstraint(error:unknown){if(error&&typeof error==="object"&&"code" in error&&error.code==="23505")return new ApiError(409,"USERNAME_EXISTS","Username already exists.");return error;}
function publicUser(row:UserRow):AuthUser{return{id:row.id,username:row.username,displayName:row.display_name,role:row.role,active:row.active,mustChangePassword:row.must_change_password,createdAt:new Date(row.created_at).toISOString(),updatedAt:new Date(row.updated_at).toISOString(),lastLoginAt:row.last_login_at?new Date(row.last_login_at).toISOString():null};}
function usernameKey(value:string){return value.trim().toLocaleLowerCase("en-US");}
function validUsername(value:unknown){if(typeof value!=="string"||!value.trim()||value.trim().length>80||!/^[A-Za-z0-9._-]+$/.test(value.trim()))throw badRequest("Username must use 1-80 letters, numbers, dots, underscores or hyphens.");return value.trim();}
function validDisplayName(value:unknown){if(typeof value!=="string"||!value.trim()||value.trim().length>120)throw badRequest("Display name must contain 1-120 characters.");return value.trim();}
function validRole(value:unknown):AuthRole{if(value!=="admin"&&value!=="viewer")throw badRequest("Role must be admin or viewer.");return value;}
function validPassword(value:unknown){if(typeof value!=="string"||value.length<12||value.length>128)throw badRequest("Password must contain 12-128 characters.");return value;}
function object(value:unknown):Record<string,unknown>{if(value===null||typeof value!=="object"||Array.isArray(value))throw badRequest("Request body must be a JSON object.");return value as Record<string,unknown>;}
function exact(body:Record<string,unknown>,keys:string[]){const set=new Set(keys);for(const key of Object.keys(body))if(!set.has(key))throw badRequest(`Request field ${key} is not supported.`);for(const key of keys)if(!(key in body))throw badRequest(`Request field ${key} is required.`);}
function tokenHash(token:string){return createHash("sha256").update(token).digest("hex");}
function validateBootstrapToken(given:string,expected:string|null,expiresAt:number|null){if(!expected||!expiresAt||expiresAt<=Date.now())throw new ApiError(409,"SETUP_UNAVAILABLE","Administrator setup is not available. Restart the local application to receive a new setup link.");const a=Buffer.from(given),b=Buffer.from(expected);if(a.length!==b.length||!timingSafeEqual(a,b))throw new ApiError(403,"INVALID_SETUP_TOKEN","Setup token is invalid or expired.");}
function derive(password:string,salt:Buffer,length:number,options:{N:number;r:number;p:number}):Promise<Buffer>{return new Promise((resolve,reject)=>scryptCallback(password,salt,length,{...options,maxmem:256*1024*1024},(error,key)=>error?reject(error):resolve(key as Buffer)));}
export async function hashPassword(password:string):Promise<string>{validPassword(password);const salt=randomBytes(16);const key=await withKdf(()=>derive(password,salt,KEY_BYTES,{N:SCRYPT_N,r:SCRYPT_R,p:SCRYPT_P}));return`scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${key.toString("base64")}`;}
async function verifyPassword(password:string,encoded:string):Promise<boolean>{try{const [,n,r,p,salt,key]=encoded.split("$");const expected=Buffer.from(key!,"base64");const actual=await withKdf(()=>derive(password,Buffer.from(salt!,"base64"),expected.length,{N:+n!,r:+r!,p:+p!}));return actual.length===expected.length&&timingSafeEqual(actual,expected);}catch(error){if(error instanceof ApiError)throw error;return false;}}
async function withKdf<T>(work:()=>Promise<T>):Promise<T>{
  if(activeKdfs<MAX_ACTIVE_KDFS)activeKdfs++;
  else{
    if(kdfWaiters.length>=MAX_QUEUED_KDFS)throw new ApiError(429,"LOGIN_THROTTLED","Too many authentication attempts. Try again later.");
    await new Promise<void>(resolve=>kdfWaiters.push(resolve));
  }
  try{return await work();}
  finally{
    const next=kdfWaiters.shift();
    if(next)next();
    else activeKdfs--;
  }
}
const DUMMY_HASH="scrypt$32768$8$3$MDAwMDAwMDAwMDAwMDAwMA==$h2Pqg2gT9znV32VvlMZgx43tDgZMncvVj+ecGoXfBJ0JxMEYfJKUc8WxAulxjJAKx2FfRmPrf/uB1/VuFyaoNA==";

/** Host-local recovery helpers. They are intentionally not exposed through HTTP. */
export async function provisionFirstAdmin(pool: pg.Pool, input: Omit<NewUserInput,"role">): Promise<AuthUser> {
  const client=await pool.connect();
  try { await client.query("BEGIN");await client.query("LOCK TABLE auth_users IN EXCLUSIVE MODE");const count=await client.query<{count:string}>("SELECT count(*)::text AS count FROM auth_users");if(count.rows[0]?.count!=="0")throw new ApiError(409,"SETUP_COMPLETE","User accounts already exist.");const row=await insertUser(client,{...input,role:"admin"},false);await insertAudit(client,null,"auth.local_setup",row.id,{});await client.query("COMMIT");return publicUser(row); }
  catch(error){await client.query("ROLLBACK");throw translateConstraint(error);} finally{client.release();}
}
export async function recoverAdminPassword(pool: pg.Pool, username: string, password: string): Promise<AuthUser> {
  const passwordHash=await hashPassword(password);const client=await pool.connect();
  try { await client.query("BEGIN");const result=await client.query<UserRow>("SELECT * FROM auth_users WHERE username_key=$1 AND role='admin' FOR UPDATE",[usernameKey(validUsername(username))]);const row=result.rows[0];if(!row)throw new ApiError(404,"USER_NOT_FOUND","Administrator account not found.");const updated=await client.query<UserRow>("UPDATE auth_users SET password_hash=$2,active=true,must_change_password=false,updated_at=now() WHERE id=$1 RETURNING *",[row.id,passwordHash]);await client.query("DELETE FROM auth_sessions WHERE user_id=$1",[row.id]);await insertAudit(client,null,"auth.local_recovery",row.id,{});await client.query("COMMIT");return publicUser(updated.rows[0]!); }
  catch(error){await client.query("ROLLBACK");throw error;} finally{client.release();}
}
