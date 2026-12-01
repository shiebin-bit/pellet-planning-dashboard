import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { chromium } from 'playwright';
import { createApp } from '../server/app';
import { AuthStore } from '../server/auth';
import { runMigrations } from '../server/migrate';
import { WorkspaceStore } from '../server/store';
import { createDefaultSettings } from '../src/domain/defaults';

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl || process.env.BROWSER_ALLOW_REPLACE !== '1' || !/test/i.test(new URL(testUrl).pathname) || !['127.0.0.1','localhost'].includes(new URL(testUrl).hostname) || new URL(testUrl).port === '5434') throw Error('Use a disposable loopback test database.');
const maintenance = new pg.Pool({connectionString:testUrl});
const name = 'millplan_auth_setup_test_' + randomBytes(6).toString('hex');
let pool: pg.Pool | undefined, server: ReturnType<typeof createServer> | undefined, browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let created = false;
try {
  await maintenance.query(`CREATE DATABASE ${name}`);created = true;
  const url = new URL(testUrl);url.pathname = '/' + name;
  pool = new pg.Pool({connectionString:url.toString()});
  await runMigrations(pool);
  const store = new WorkspaceStore(pool);await store.initialize(createDefaultSettings());
  // Existing business data must survive first account setup.
  await store.execute(0,'fixture-before-auth',{type:'job.create',input:{date:'2026-12-01',lineId:'PM1',orderNo:'FICTION-SETUP',productCode:'5999',description:'Fictional setup record',bin:'QA',mode:'bulk',bagCount:null,quantityMt:1,remarks:''}});
  server = createServer();await new Promise<void>(resolve=>server!.listen(0,'127.0.0.1',resolve));
  const address = server.address();assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`, ticket = randomBytes(32).toString('base64url');
  server.on('request',createApp({store,auth:new AuthStore(pool,ticket),hostPorts:new Set([address.port]),allowedOrigins:new Set([base]),distDir:path.resolve('dist')}));
  assert.deepEqual(await (await fetch(base+'/api/auth/session')).json(),{user:null,setupRequired:true});
  assert.equal((await fetch(base+'/api/workspace')).status,401);
  browser=await chromium.launch({headless:true,...(!existsSync(chromium.executablePath())?{channel:'chrome'}:{})});
  const remote=await browser.newPage();await remote.goto(base);
  await remote.getByRole('heading',{name:'Administrator setup needed',exact:true}).waitFor();
  assert.equal(await remote.locator('input[type=password]').count(),0);
  const host=await browser.newPage();await host.goto(base+'/#setup='+ticket);
  await host.getByRole('heading',{name:'Create the first administrator',exact:true}).waitFor();
  assert.equal(new URL(host.url()).hash,'#/overview');
  await host.getByLabel('Username',{exact:true}).fill('fictional-admin');
  await host.getByLabel('Display name',{exact:true}).fill('Fictional first Admin');
  await host.getByLabel('Password',{exact:true}).fill('Fictional-first-admin-password-42');
  await host.getByLabel('Confirm password',{exact:true}).fill('Fictional-first-admin-password-42');
  await host.getByRole('button',{name:'Create administrator',exact:true}).click();
  await host.getByRole('button',{name:'My account',exact:true}).waitFor();
  assert.equal((await store.getWorkspace()).state.jobs.length,1);
  await host.reload();await host.getByRole('button',{name:'My account',exact:true}).waitFor();
  await remote.reload();await remote.getByRole('heading',{name:'Sign in',exact:true}).waitFor();
  console.log('PASS private first Admin setup, fragment removal, remote setup denial, reload and existing business-data preservation');
} finally {
  await browser?.close();
  if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
  await pool?.end();
  if(created)await maintenance.query(`DROP DATABASE ${name}`);
  await maintenance.end();
}
