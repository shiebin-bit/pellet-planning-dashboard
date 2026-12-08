import { createTestAuth } from "./api-auth-fixture";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { createApp } from "../server/app";
import { runMigrations } from "../server/migrate";
import { WorkspaceStore } from "../server/store";
import { createDefaultSettings } from "../src/domain/defaults";
import type { Command, WorkspaceEnvelope } from "../src/domain/commands";
import type { JobInput } from "../src/domain/types";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const date = "2026-12-08";

integration("clear selected-day pending planning", () => {
  let pool: pg.Pool, server: Server, baseUrl: string, store: WorkspaceStore, revision = 0;
  const jobs = new Map<string, string>();

  before(async () => {
    assertDedicatedTestDatabase(databaseUrl!, process.env.DATABASE_URL);
    pool = new pg.Pool({ connectionString: databaseUrl, max: 6, connectionTimeoutMillis: 5_000 });
    await runMigrations(pool);
    await pool.query("TRUNCATE auth_sessions,security_audit,auth_users,command_receipts,history_events,jobs,workspace CASCADE");
    store = new WorkspaceStore(pool);
    await store.initialize(createDefaultSettings());
    await pool.query(`INSERT INTO inventory_items(id,workspace_id,material_code,description,unit,needs_review,created_at,updated_at)
      VALUES('clear-test-item',1,'CLEAR-STOCK','Protected stock job','MT',false,now(),now())`);
    server = createServer();
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not expose a port.");
    baseUrl = `http://127.0.0.1:${address.port}`;
    server.removeAllListeners("request");
    server.on("request", createApp({ store, auth: createTestAuth(pool), hostPorts: new Set([address.port]), distDir: "Z:/missing", allowedOrigins: new Set([baseUrl]) }));

    await create("clearable", input("CLEARABLE", date, { notBefore: "2026-12-08T08:00:00.000Z" }));
    await create("ledger", input("CLEAR-STOCK", date, { inventoryItemId: "clear-test-item", medication: "", fmrOmed: "", productionPurpose: "mts" }));
    await create("sample", input("SAMPLE", date, { notBefore: "2026-12-08T08:00:00.000Z" }));
    await create("reset", input("RESET", date, { notBefore: "2026-12-08T09:00:00.000Z" }));
    await create("adjacent", input("ADJACENT", "2026-12-09", { notBefore: "2026-12-09T08:00:00.000Z" }));
    await create("already-cancelled", input("CANCELLED", date));
    assert.equal((await command(revision, "cancel-existing", { type: "job.cancel", jobId: jobs.get("already-cancelled")! })).status, 200);
    revision++;

    await pool.query("UPDATE jobs SET payload=jsonb_set(payload,'{calendarManagedRelease}','true'::jsonb) WHERE id=$1", [jobs.get("sample")]);
    await pool.query(`INSERT INTO inventory_ledger(id,workspace_id,item_id,movement_type,quantity_delta_scaled,occurred_on,recorded_at,posting_key,job_id,metadata)
      VALUES('clear-production',1,'clear-test-item','production',1000,$1,now(),'clear-production',$2,'{}'),
            ('clear-reversal',1,'clear-test-item','reversal',-1000,$1,now(),'clear-reversal',$2,jsonb_build_object('netZero',true))`, [date, jobs.get("ledger")]);
    await pool.query("UPDATE inventory_ledger SET reverses_movement_id='clear-production' WHERE id='clear-reversal'");
    await pool.query(`INSERT INTO production_progress_samples(id,workspace_id,job_id,command_id,cumulative_scaled,sampled_at,recorded_at,source,trustworthy)
      VALUES('clear-sample',1,$1,'clear-sample-command',0,now(),now(),'operator-live',true)`, [jobs.get("sample")]);
    await pool.query(`INSERT INTO production_progress_resets(id,workspace_id,job_id,command_id,reset_at,reason)
      VALUES('clear-reset',1,$1,'clear-reset-command',now(),'Test reset evidence')`, [jobs.get("reset")]);
    await pool.query(`INSERT INTO job_continuation_reservations(job_id,workspace_id,remaining_quantity_scaled,unit,planning_date,line_id,not_before,segments,planned_at)
      VALUES($1,1,0,'MT',$2,'PM1',$3,'[]'::jsonb,now())`, [jobs.get("clearable"), date, "2026-12-08T08:00:00.000Z"]);
  });

  after(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (pool) await pool.end();
  });

  it("atomically clears only evidence-free pending cards and preserves protected and adjacent data", async () => {
    const before = await businessFingerprint();
    const protectedBefore = (await store.getWorkspace()).state.jobs.filter(job => [jobs.get("ledger"), jobs.get("sample"), jobs.get("reset")].includes(job.id));
    const stale = await command(revision - 1, "clear-stale", { type: "job.clearPendingDay", date });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error.code, "STALE_REVISION");
    assert.equal(await continuationCount(), 1);

    const request: Command = { type: "job.clearPendingDay", date };
    const response = await command(revision, "clear-selected-day", request);
    assert.equal(response.status, 200, await response.clone().text());
    const cleared = await response.json() as WorkspaceEnvelope;
    revision++;
    assert.equal(cleared.revision, revision);
    assert.equal(cleared.state.jobs.find(job => job.id === jobs.get("clearable"))?.status, "cancelled");
    assert.deepEqual(cleared.state.jobs.filter(job => protectedBefore.some(beforeJob => beforeJob.id === job.id)), protectedBefore, "all evidence-protected cards stay byte-for-byte unchanged");
    assert.equal(cleared.state.jobs.find(job => job.id === jobs.get("adjacent"))?.status, "pending");
    assert.equal(cleared.state.jobs.find(job => job.id === jobs.get("adjacent"))?.notBefore, "2026-12-09T08:00:00.000Z");
    assert.equal(cleared.state.jobs.find(job => job.id === jobs.get("already-cancelled"))?.status, "cancelled");
    assert.equal(await continuationCount(), 0, "cancelled continuation projection is reconciled");
    assert.deepEqual(await businessFingerprint(), before, "stock, order, and evidence tables are not rewritten");
    assert.equal(cleared.state.events.filter(event => event.type === "job.cancelled" && event.jobId === jobs.get("clearable")).length, 1);

    const audit = await pool.query<{ details: any }>("SELECT details FROM security_audit WHERE details->>'commandId'='clear-selected-day'");
    assert.deepEqual({ date: audit.rows[0].details.date, cancelledCount: audit.rows[0].details.cancelledCount, protectedCount: audit.rows[0].details.protectedCount }, { date, cancelledCount: 1, protectedCount: 3 });
    const retry = await command(revision - 1, "clear-selected-day", request);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json() as WorkspaceEnvelope).revision, revision);
    assert.equal(Number((await pool.query("SELECT count(*) count FROM security_audit WHERE details->>'commandId'='clear-selected-day'")).rows[0].count), 1);

    const empty = await command(revision, "clear-none-left", request);
    assert.equal(empty.status, 409);
    assert.equal((await empty.json()).error.code, "NO_CLEARABLE_PENDING_JOBS");
    assert.equal((await workspace()).revision, revision);
  });

  async function create(name: string, jobInput: JobInput) {
    const response = await command(revision, `create-${name}`, { type: "job.create", input: jobInput });
    assert.equal(response.status, 200, await response.clone().text());
    const state = await response.json() as WorkspaceEnvelope;
    revision++;
    jobs.set(name, state.state.jobs.at(-1)!.id);
  }
  function command(expectedRevision: number, commandId: string, commandValue: Command) {
    return fetch(`${baseUrl}/api/commands`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl }, body: JSON.stringify({ expectedRevision, commandId, command: commandValue }) });
  }
  async function workspace() { return await (await fetch(`${baseUrl}/api/workspace`)).json() as WorkspaceEnvelope; }
  async function continuationCount() { return Number((await pool.query("SELECT count(*) count FROM job_continuation_reservations WHERE job_id=$1", [jobs.get("clearable")])).rows[0].count); }
  async function businessFingerprint() {
    return (await pool.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY id)::text FROM inventory_items t) inventory_items,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY source_order_id)::text FROM inventory_orders t) inventory_orders,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY source_order_id)::text FROM inventory_reservations t) inventory_reservations,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY id)::text FROM inventory_ledger t) inventory_ledger,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY id)::text FROM production_progress_samples t) samples,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY id)::text FROM production_progress_resets t) resets`)).rows[0];
  }
});

function input(productCode: string, planningDate: string, overrides: Partial<JobInput> = {}): JobInput {
  return { date: planningDate, lineId: "PM1", orderNo: `ORDER-${productCode}`, productCode, description: productCode, bin: "", mode: "bulk", bagCount: null, quantityMt: 1, remarks: "", ...overrides };
}
function assertDedicatedTestDatabase(testUrl: string, productionUrl: string | undefined) {
  const parsed = new URL(testUrl);
  assert.ok(["localhost", "127.0.0.1"].includes(parsed.hostname));
  assert.notEqual(testUrl, productionUrl);
  assert.match(parsed.pathname, /test/i);
}
