import { createTestAuth } from './api-auth-fixture';
import { historicalFixturePreview, historicalFixtureResponse, isHistoricalFixtureCommand } from './historical-fixture';
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";
import pg from "pg";
import { createApp } from "../server/app";
import { runMigrations } from "../server/migrate";
import { WorkspaceStore } from "../server/store";
import { createDefaultSettings } from "../src/domain/defaults";
import type { InventoryDraftJob, InventoryOrderProgressSnapshot, InventoryProductionSummary, InventorySnapshot, InventoryWorkbookInput } from "../src/domain/inventoryTypes";

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;

integration("inventory API", () => {
  let pool: pg.Pool;
  let server: Server;
  let baseUrl: string;

  before(async () => {
    assertDedicatedTestDatabase(databaseUrl!, process.env.DATABASE_URL);
    pool = new pg.Pool({ connectionString: databaseUrl, max: 8, connectionTimeoutMillis: 5_000 });
    await runMigrations(pool);
    const store = new WorkspaceStore(pool);
    server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not expose a TCP port.");
    server.removeAllListeners("request");
    server.on("request", createApp({ auth: createTestAuth(pool), store, hostPorts: new Set([address.port]), distDir: "Z:\\missing", allowedOrigins: new Set([`http://127.0.0.1:${address.port}`]) }));
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE command_receipts, history_events, jobs, workspace CASCADE");
    await new WorkspaceStore(pool).initialize(createDefaultSettings());
  });

  after(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (pool) await pool.end();
  });

  it("uses exact stock reservation arithmetic and counts an MTS target once", async () => {
    const first = await command(0, "baseline-one", { type: "inventory.importBaseline", input: baselineInput() });
    assert.equal(first.status, 200);

    let stock = await get<InventorySnapshot>("/api/inventory");
    assert.equal(stock.baselineDate, "2026-10-18");
    assert.equal(stock.items[0].totalOnHand, 30);
    assert.equal(stock.items[0].totalReserved, 30);
    assert.equal(stock.items[0].totalAvailable, 0);
    const orders = await get<InventoryOrderProgressSnapshot>("/api/inventory/orders");
    assert.equal(orders.orders[0].ordered, 100);
    assert.equal(orders.orders[0].reserved, 30);
    assert.equal(orders.orders[0].orderNeed, 70);
    const needsProduction = await get<any>("/api/data?view=needs-production");
    assert.equal(needsProduction.total, 1);
    assert.equal(needsProduction.stats.total, 1);
    assert.equal(needsProduction.items[0].netToPlan, 70);
    assert.equal(needsProduction.items[0].inventoryTracked, true);
    assert.equal((await get<any>("/api/data?view=ready-pickup")).total, 0);

    const draftResponse = await fetch(`${baseUrl}/api/inventory/draft`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ fromDate: malaysiaToday(), toDate: addDays(malaysiaToday(), 3), combineSameProduct: true }),
    });
    assert.equal(draftResponse.status, 200);
    const draft = await draftResponse.json();
    assert.equal(draft.request.combineSameProduct, true);
    assert.equal(draft.demand.filter((row: any) => row.purpose === "mto").reduce((n: number, row: any) => n + row.quantity, 0), 70);
    assert.equal(draft.demand.filter((row: any) => row.purpose === "mts").reduce((n: number, row: any) => n + row.quantity, 0), 20);
    assert.equal(draft.demand.reduce((n: number, row: any) => n + row.quantity, 0), 90);
    for (const emptySelection of [{ issueDates: [] }, { sourceOrderIds: [] }]) {
      for (const includeStockReplenishment of [true, false]) {
        const response = await fetch(`${baseUrl}/api/inventory/draft`, {
          method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
          body: JSON.stringify({ fromDate: malaysiaToday(), toDate: addDays(malaysiaToday(), 3), ...emptySelection, includeStockReplenishment }),
        });
        const emptyDraft = await json(response);
        assert.equal(emptyDraft.demand.filter((row: any) => row.purpose === "mto").length, 0);
        assert.equal(emptyDraft.demand.filter((row: any) => row.purpose === "mts").reduce((sum: number, row: any) => sum + row.quantity, 0), includeStockReplenishment ? 20 : 0);
      }
    }
    const invalidCombine = await fetch(`${baseUrl}/api/inventory/draft`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ fromDate: malaysiaToday(), toDate: addDays(malaysiaToday(), 3), combineSameProduct: "yes" }),
    });
    assert.equal(invalidCombine.status, 400);

    const retry = await command(0, "baseline-one", { type: "inventory.importBaseline", input: baselineInput() });
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).revision, 1);
    const semanticDuplicate = await command(1, "baseline-two", { type: "inventory.importBaseline", input: baselineInput() });
    assert.equal(semanticDuplicate.status, 200);
    stock = await get<InventorySnapshot>("/api/inventory");
    assert.equal(stock.items[0].totalOnHand, 30);
    assert.equal((await get<any[]>("/api/inventory/ledger")).filter(row => row.movementType === "baseline").length, 1);

    const backup = await get<any>("/api/backup");
    assert.equal(backup.schemaVersion, 11);
    assert.equal(backup.inventory.items.length, 1);
    assert.equal(backup.inventory.ledger.length, 1);
    await ok(await command(2, "reset-after-backup", { type: "workspace.resetDemo", date: malaysiaToday() }));
    assert.equal((await get<InventorySnapshot>("/api/inventory")).items.length, 0);
    const previous = await get<any>("/api/backup/previous");
    assert.equal(previous.schemaVersion, 11);
    assert.equal(previous.inventory.ledger.length, 1);
    await ok(await command(3, "restore-v4", { type: "workspace.restore", backup }));
    const restored = await get<InventorySnapshot>("/api/inventory");
    assert.equal(restored.items[0].totalOnHand, 30);
    assert.equal(restored.items[0].totalReserved, 30);
  });

  it("validates the production-summary query and excludes imported baseline production", async () => {
    for (const path of [
      "/api/inventory/production-summary",
      "/api/inventory/production-summary?date=2026-02-30",
      "/api/inventory/production-summary?date=2026-10-18&date=2026-10-19",
      "/api/inventory/production-summary?date=2026-10-18&extra=true",
    ]) {
      const response = await fetch(`${baseUrl}${path}`);
      assert.equal(response.status, 400, path);
    }
    const input = baselineInput();
    input.items[0].production = 5;
    input.items[0].rework = 5;
    await ok(await command(0, "summary-imported-baseline", { type: "inventory.importBaseline", input }));
    assert.deepEqual(await get<InventoryProductionSummary>("/api/inventory/production-summary?date=2026-10-18"), {
      revision: 1, date: "2026-10-18", netQuantityMt: 0, jobCount: 0, unconvertedCount: 0,
    });
  });

  it("filters nonconsecutive issue dates and rejects stale selected orders atomically", async () => {
    await ok(await command(0, "seed-issue-dates", { type: "inventory.importBaseline", input: multiDateBaselineInput() }));
    const progress = (await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders;
    assert.equal(progress.length, 3);
    assert.ok(progress.every(order => order.planningEligible === true));
    const firstDate = addDays(malaysiaToday(), 1), lastDate = addDays(malaysiaToday(), 3);
    let response = await fetch(`${baseUrl}/api/inventory/draft`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ fromDate: firstDate, toDate: lastDate, issueDates: [firstDate, lastDate], includeStockReplenishment: false }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    let draft = await response.json();
    assert.deepEqual(draft.demand.map((row: any) => row.dueDate), [firstDate, lastDate]);

    for (const emptySelection of [{ issueDates: [] }, { sourceOrderIds: [] }]) {
      response = await fetch(`${baseUrl}/api/inventory/draft`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
        body: JSON.stringify({ fromDate: firstDate, toDate: lastDate, ...emptySelection, includeStockReplenishment: true }),
      });
      draft = await json(response);
      assert.deepEqual(draft.demand, []);
      assert.deepEqual(draft.jobs, []);
    }
    for (const invalid of [
      { issueDates: [firstDate, firstDate] },
      { issueDates: ["2026-02-30"] },
      { issueDates: Array.from({ length: 367 }, (_, index) => addDays(firstDate, index)) },
      { planningMode: "fastest" },
      { includeStockReplenishment: "yes" },
    ]) {
      response = await fetch(`${baseUrl}/api/inventory/draft`, {
        method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
        body: JSON.stringify({ fromDate: firstDate, toDate: lastDate, ...invalid }),
      });
      assert.equal(response.status, 400);
    }

    const middle = progress.find(order => order.dueDate === addDays(malaysiaToday(), 2))!;
    response = await fetch(`${baseUrl}/api/inventory/draft`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ fromDate: firstDate, toDate: lastDate, issueDates: [firstDate], sourceOrderIds: [middle.sourceOrderId] }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, "STALE_ORDER_SELECTION");

    const first = progress.find(order => order.dueDate === firstDate)!;
    await ok(await command(1, "hold-selected-order", { type: "data.setPlanningControl", sourceOrderId: first.sourceOrderId, action: "hold", reason: "Planner review" }));
    response = await fetch(`${baseUrl}/api/inventory/draft`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
      body: JSON.stringify({ fromDate: firstDate, toDate: lastDate, issueDates: [firstDate], sourceOrderIds: [first.sourceOrderId] }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, "STALE_ORDER_SELECTION");
  });

  it("stores independent notes idempotently, preserves them across import, and restores them from V11", async () => {
    await ok(await command(0, "seed-order-notes", { type: "inventory.importBaseline", input: baselineInput() }));
    const initial = (await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    assert.equal(initial.manualNotes, "");
    const sourceBefore = await get<any>(`/api/data/${initial.sourceOrderId}`);
    const auditBefore = Number((await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM security_audit WHERE action='business.command' AND details->>'commandId'='set-order-notes'")).rows[0]?.count ?? 0);
    const tooLong = await command(1, "reject-long-order-notes", { type: "data.setOrderNotes", sourceOrderId: initial.sourceOrderId, notes: "x".repeat(2_001) });
    assert.equal(tooLong.status, 400);
    assert.equal((await tooLong.json()).error.code, "INVALID_COMMAND");
    const saved = await command(1, "set-order-notes", { type: "data.setOrderNotes", sourceOrderId: initial.sourceOrderId, notes: "Load after silo 3 clears." });
    assert.equal(saved.status, 200, await saved.clone().text());
    assert.equal((await saved.json()).revision, 2);
    const stale = await command(1, "stale-order-notes", { type: "data.setOrderNotes", sourceOrderId: initial.sourceOrderId, notes: "Stale change" });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).error.code, "STALE_REVISION");
    const retry = await command(1, "set-order-notes", { type: "data.setOrderNotes", sourceOrderId: initial.sourceOrderId, notes: "Load after silo 3 clears." });
    assert.equal((await retry.json()).revision, 2);
    const conflict = await command(2, "set-order-notes", { type: "data.setOrderNotes", sourceOrderId: initial.sourceOrderId, notes: "Different" });
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).error.code, "COMMAND_ID_CONFLICT");
    let source = await get<any>(`/api/data/${initial.sourceOrderId}`);
    assert.equal(source.manualNotes, "Load after silo 3 clears.");
    assert.equal((await get<any>("/api/data")).items[0].manualNotes, "Load after silo 3 clears.");
    assert.equal(source.version, sourceBefore.version);
    assert.equal((await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0].manualNotes, "Load after silo 3 clears.");

    await ok(await command(2, "reimport-with-notes", { type: "inventory.importBaseline", input: baselineInput() }));
    source = await get<any>(`/api/data/${initial.sourceOrderId}`);
    assert.equal(source.manualNotes, "Load after silo 3 clears.");
    assert.equal(source.version, sourceBefore.version);
    const backup = await get<any>("/api/backup");
    assert.equal(backup.schemaVersion, 11);
    assert.equal(backup.sourceData.orders[0].manualNotes, "Load after silo 3 clears.");
    await ok(await command(3, "clear-order-notes", { type: "data.setOrderNotes", sourceOrderId: initial.sourceOrderId, notes: "" }));
    assert.equal((await get<any>(`/api/data/${initial.sourceOrderId}`)).manualNotes, "");
    await ok(await command(4, "restore-notes-backup", { type: "workspace.restore", backup }));
    assert.equal((await get<any>(`/api/data/${initial.sourceOrderId}`)).manualNotes, "Load after silo 3 clears.");
    const legacy = structuredClone(backup);
    legacy.schemaVersion = 7;
    delete legacy.handoverNotes;
    for (const order of legacy.inventory.orders) delete order.useExistingStock;
    for (const order of legacy.sourceData.orders) {
      delete order.manualNotes;
      delete order.orderContext;
    }
    await ok(await command(5, "restore-legacy-notes-backup", { type: "workspace.restore", backup: legacy }));
    assert.equal((await get<any>(`/api/data/${initial.sourceOrderId}`)).manualNotes, "");
    const audits = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM security_audit WHERE action='business.command' AND details->>'commandId'='set-order-notes'");
    assert.equal(Number(audits.rows[0]?.count), auditBefore + 1);
  });

  it("summarizes partial bag receipts and production reversals with immutable weights and explicit unknown coverage", async () => {
    const input = baselineInput();
    input.orders[0].rows[0] = { ...input.orders[0].rows[0], unit: "Bags", quantity: 100 };
    input.items[0] = { ...input.items[0], unit: "Bags", bagWeightKg: 25, strategy: "mto", targetQuantity: 0, opening: 0, closing: 0 };
    await ok(await command(0, "summary-bag-baseline", { type: "inventory.importBaseline", input }));
    const order = (await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    const item = (await get<InventorySnapshot>("/api/inventory")).items[0];
    const date = addDays(malaysiaToday(), 1);
    const draft: InventoryDraftJob = {
      draftId: "summary-bag-draft", itemId: item.itemId, sourceOrderId: order.sourceOrderId,
      orderNo: order.doNo, materialCode: order.materialCode, description: order.description,
      unit: "Bags", bagWeightKg: 25, productionPurpose: "mto", date, lineId: "PM1", quantity: 100,
      notBefore: `${date}T00:00:00.000Z`, bin: "", remarks: "", medication: "", fmrOmed: "",
    };
    const committed = await json(await command(1, "summary-bag-commit", { type: "planning.commitDraft", previewRevision: 1, jobs: [draft] }));
    const jobId = committed.state.jobs[0].id;
    const receiptDate = addDays(malaysiaToday(), -1);
    await ok(await command(2, "summary-bag-receipt", { type: "production.recordReceipt", jobId, totalActualQuantity: 40, occurredOn: receiptDate }));
    let summary = await get<InventoryProductionSummary>(`/api/inventory/production-summary?date=${receiptDate}`);
    assert.deepEqual(summary, { revision: 3, date: receiptDate, netQuantityMt: 1, jobCount: 1, unconvertedCount: 0 });
    assert.deepEqual(await get<InventoryProductionSummary>(`/api/inventory/production-summary?date=${malaysiaToday()}`), { revision: 3, date: malaysiaToday(), netQuantityMt: 0, jobCount: 0, unconvertedCount: 0 });

    await ok(await command(3, "summary-change-current-policy", { type: "inventory.configure", itemId: item.itemId, patch: { bagWeightKg: 50 } }));
    await ok(await command(4, "summary-bag-correction", { type: "production.correctJobTotal", jobId, correctedTotalQuantity: 20, reason: "Scale correction", postingKey: "summary-bag-correction", occurredOn: malaysiaToday() }));
    summary = await get<InventoryProductionSummary>(`/api/inventory/production-summary?date=${malaysiaToday()}`);
    assert.deepEqual(summary, { revision: 5, date: malaysiaToday(), netQuantityMt: -0.5, jobCount: 1, unconvertedCount: 0 });

    await pool.query(
      `INSERT INTO inventory_ledger(id,workspace_id,item_id,medication,fmr_omed,movement_type,quantity_delta_scaled,occurred_on,recorded_at,posting_key,metadata)
       VALUES ('legacy-summary-unknown',1,$1,'','','production',10,$2::date,now(),'legacy-summary-unknown',$3::jsonb)`,
      [item.itemId, malaysiaToday(), JSON.stringify({ snapshot: { materialCode: order.materialCode, unit: "Bags" } })],
    );
    summary = await get<InventoryProductionSummary>(`/api/inventory/production-summary?date=${malaysiaToday()}`);
    assert.deepEqual(summary, { revision: 5, date: malaysiaToday(), netQuantityMt: -0.5, jobCount: 1, unconvertedCount: 1 });
  });

  it("regenerates capacity after calendar edits and rejects stale draft commits without duplicates", async () => {
    const input = baselineInput();
    input.orders[0].rows[0].quantity = 1000;
    input.items[0] = { ...input.items[0], strategy: "mto", targetQuantity: 0, opening: 0, closing: 0 };
    await ok(await command(0, "capacity-baseline", { type: "inventory.importBaseline", input }));
    let workspace = await get<any>("/api/workspace");
    const settings8 = { ...workspace.state.settings, dayStart: "08:00", availableHours: 8, rates: { PM1: 10, PM2: 10, PM3: 10, PM4: 10 }, slowProductPrefixes: [] };
    workspace = await json(await command(1, "capacity-eight-hours", { type: "settings.update", settings: settings8 }));
    const date = addDays(malaysiaToday(), 1);
    const draft8 = await json(await fetch(`${baseUrl}/api/inventory/draft`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl }, body: JSON.stringify({ fromDate: date, toDate: date }) }));
    assert.equal(draft8.revision, 2);
    assert.equal(draft8.jobs.reduce((sum: number, row: any) => sum + row.quantity, 0), 320);
    const committed8 = await command(2, "capacity-commit-eight", { type: "planning.commitDraft", previewRevision: draft8.revision, jobs: draft8.jobs });
    assert.equal(committed8.status, 200, await committed8.clone().text());
    const retry = await command(2, "capacity-commit-eight", { type: "planning.commitDraft", previewRevision: draft8.revision, jobs: draft8.jobs });
    assert.equal(retry.status, 200, await retry.clone().text());
    workspace = await retry.json();
    assert.equal(workspace.revision, 3);
    assert.equal(workspace.state.jobs.length, 4);
    assert.equal(workspace.state.jobs.every((job: any) => job.calendarManagedRelease === true), true);

    const settings12 = { ...workspace.state.settings, availableHours: 12 };
    workspace = await json(await command(3, "capacity-twelve-hours", { type: "settings.update", settings: settings12 }));
    const staleDraft = await json(await fetch(`${baseUrl}/api/inventory/draft`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl }, body: JSON.stringify({ fromDate: date, toDate: date }) }));
    assert.equal(staleDraft.revision, 4);
    assert.equal(staleDraft.jobs.reduce((sum: number, row: any) => sum + row.quantity, 0), 160);
    const item = (await get<InventorySnapshot>("/api/inventory")).items[0];
    await ok(await command(4, "capacity-unrelated-change", { type: "inventory.configure", itemId: item.itemId, patch: { needsReview: false } }));
    const staleCommit = await command(5, "capacity-stale-commit", { type: "planning.commitDraft", previewRevision: staleDraft.revision, jobs: staleDraft.jobs });
    assert.equal(staleCommit.status, 409);
    assert.equal((await staleCommit.json()).error.code, "STALE_DRAFT");
    assert.equal((await get<any>("/api/workspace")).state.jobs.length, 4);

    const freshDraft = await json(await fetch(`${baseUrl}/api/inventory/draft`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl }, body: JSON.stringify({ fromDate: date, toDate: date }) }));
    assert.equal(freshDraft.revision, 5);
    assert.equal(freshDraft.jobs.reduce((sum: number, row: any) => sum + row.quantity, 0), 160);
    workspace = await json(await command(5, "capacity-fresh-commit", { type: "planning.commitDraft", previewRevision: freshDraft.revision, jobs: freshDraft.jobs }));
    assert.equal(workspace.state.jobs.reduce((sum: number, row: any) => sum + row.quantityMt, 0), 480);
  });

  it("imports first stock without projecting lower-table annotations onto existing manual orders",async()=>{
    const pre=baselineInput();pre.includeBaseline=false;
    pre.orders[0].rows.push({...pre.orders[0].rows[0],doNo:"DO-200",soldToParty:"Second customer",shipToParty:"Second farm"});
    await ok(await command(0,"pre-baseline-orders",{type:"inventory.importWorkbook",input:pre}));
    const orders=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders;
    const manual=orders.find(row=>row.doNo==="DO-200")!;
    await ok(await command(1,"pre-baseline-manual",{type:"data.updateManualFields",sourceOrderId:manual.sourceOrderId,patch:{medication:"MANUAL-MED",fmrOmed:"MANUAL-REF"}}));
    const before=await get<any>("/api/backup");
    const baseline={...pre,includeBaseline:true,digest:"9".repeat(64),orders:[],annotations:[]};
    await ok(await command(2,"first-stock-after-orders",{type:"inventory.importBaseline",input:baseline}));
    const after=await get<any>("/api/backup");
    assert.deepEqual(after.sourceData,before.sourceData);
    assert.deepEqual(after.inventory.orders,before.inventory.orders);
    const updated=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders;
    assert.equal(updated.find(row=>row.doNo==="DO-100")!.medication,"");
    assert.equal(updated.find(row=>row.doNo==="DO-200")!.medication,"MANUAL-MED");
    assert.equal(updated.find(row=>row.doNo==="DO-200")!.fmrOmed,"MANUAL-REF");
    assert.equal((await get<InventorySnapshot>("/api/inventory")).items[0].totalOnHand,30);
  });

  it("supports multiple production receipts, partial dispatch, reversals, and free overproduction", async () => {
    await ok(await command(0, "seed-flow", { type: "inventory.importBaseline", input: baselineInput() }));
    const progress = await get<InventoryOrderProgressSnapshot>("/api/inventory/orders");
    const stock = await get<InventorySnapshot>("/api/inventory");
    const order = progress.orders[0];
    const draftJob = manualDraftJob(order.sourceOrderId, stock.items[0].itemId, 70);
    const committed = await json(await command(1, "commit-one", { type: "planning.commitDraft", previewRevision: 1, jobs: [draftJob] }));
    const jobId = committed.state.jobs[0].id;
    assert.equal((await get<any>("/api/data?view=needs-production")).total, 0);

    await ok(await command(2, "receipt-20", { type: "production.recordReceipt", jobId, totalActualQuantity: 20 }));
    await ok(await command(3, "receipt-30", { type: "production.recordReceipt", jobId, totalActualQuantity: 30 }));
    let orderState = (await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    assert.equal(orderState.produced, 30);
    assert.equal(orderState.scheduledUnreceived, 40);

    await ok(await command(4, "dispatch-30", { type: "delivery.record", sourceOrderId: order.sourceOrderId, quantity: 30, postingKey: "dispatch-30" }));
    const duplicate = await command(5, "dispatch-30-again", { type: "delivery.record", sourceOrderId: order.sourceOrderId, quantity: 30, postingKey: "dispatch-30" });
    assert.equal(duplicate.status, 200, await duplicate.clone().text());
    orderState = (await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    assert.equal(orderState.delivered, 30);
    assert.equal((await get<any[]>("/api/inventory/ledger")).filter(row => row.movementType === "dispatch").length, 1);

    const beforeInvalid = await get<any>("/api/workspace");
    const invalid = await command(beforeInvalid.revision, "dispatch-too-much", { type: "delivery.record", sourceOrderId: order.sourceOrderId, quantity: 40, postingKey: "too-much" });
    assert.equal(invalid.status, 409);
    assert.equal((await invalid.json()).error.code, "DELIVERY_NOT_RESERVED");
    assert.equal((await get<any>("/api/workspace")).revision, beforeInvalid.revision);

    await ok(await command(beforeInvalid.revision, "receipt-80", { type: "production.recordReceipt", jobId, totalActualQuantity: 80 }));
    let latest = await get<InventorySnapshot>("/api/inventory");
    assert.equal(latest.items[0].totalOnHand, 80);
    assert.equal(latest.items[0].totalReserved, 70);
    assert.equal(latest.items[0].totalAvailable, 10);
    const ready = await get<any>("/api/data?view=ready-pickup");
    assert.equal(ready.total, 1);
    assert.equal(ready.items[0].id, order.sourceOrderId);

    const dispatchMovement = (await get<any[]>("/api/inventory/ledger")).find(row => row.movementType === "dispatch");
    const revision = (await get<any>("/api/workspace")).revision;
    await ok(await command(revision, "reverse-ten", { type: "delivery.reverse", movementId: dispatchMovement.id, quantity: 10, reason: "Customer reduced pickup", postingKey: "reverse-ten" }));
    latest = await get<InventorySnapshot>("/api/inventory");
    assert.equal(latest.items[0].totalOnHand, 90);
    assert.equal(latest.items[0].totalReserved, 80);
    assert.equal(latest.items[0].totalAvailable, 10);
    assert.equal((await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0].delivered, 20);

    const backup = await get<any>("/api/backup");
    const currentRevision = (await get<any>("/api/workspace")).revision;
    await ok(await command(currentRevision, "reset-flow", { type: "workspace.resetDemo", date: malaysiaToday() }));
    await ok(await command(currentRevision + 1, "restore-flow", { type: "workspace.restore", backup }));
    const roundTrip = (await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    assert.equal(roundTrip.produced, 80);
    assert.equal(roundTrip.delivered, 20);
    assert.equal((await get<InventorySnapshot>("/api/inventory")).items[0].totalAvailable, 10);
  });

  it("serializes concurrent receipt totals, deduplicates retries, and rolls invalid stock back", async () => {
    await ok(await command(0, "seed-concurrency", { type: "inventory.importBaseline", input: baselineInput() }));
    const order = (await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    const item = (await get<InventorySnapshot>("/api/inventory")).items[0];
    const committed = await json(await command(1, "commit-concurrency", { type: "planning.commitDraft", previewRevision: 1, jobs: [manualDraftJob(order.sourceOrderId, item.itemId, 70)] }));
    const jobId = committed.state.jobs[0].id;
    const [a, b] = await Promise.all([
      command(2, "receipt-concurrent-a", { type: "production.recordReceipt", jobId, totalActualQuantity: 10 }),
      command(2, "receipt-concurrent-b", { type: "production.recordReceipt", jobId, totalActualQuantity: 20 }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const winnerId = a.status === 200 ? "receipt-concurrent-a" : "receipt-concurrent-b";
    const winnerTotal = a.status === 200 ? 10 : 20;
    const retry = await command(2, winnerId, { type: "production.recordReceipt", jobId, totalActualQuantity: winnerTotal });
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).revision, 3);
    assert.equal((await get<any[]>("/api/inventory/ledger")).filter(row => row.movementType === "production").length, 1);

    const invalid = await command(3, "negative-adjustment", { type: "inventory.adjust", itemId: item.itemId, medication: "", fmrOmed: "", quantityDelta: -1000, reason: "Impossible", postingKey: "negative" });
    assert.equal(invalid.status, 409);
    assert.equal((await invalid.json()).error.code, "NEGATIVE_PHYSICAL_STOCK");
    assert.equal((await get<any>("/api/workspace")).revision, 3);
    assert.equal((await get<any[]>("/api/inventory/ledger")).some(row => row.note === "Impossible"), false);
    const future=await command(3,"future-receipt",{type:"inventory.receive",itemId:item.itemId,medication:"",fmrOmed:"",quantity:1,occurredOn:addDays(malaysiaToday(),1),postingKey:"future-receipt"});
    assert.equal(future.status,400);assert.equal((await future.json()).error.code,"FUTURE_PHYSICAL_MOVEMENT");
    assert.equal((await get<any>("/api/workspace")).revision,3);
  });

  it("corrects cumulative output, releases completed shortages and can receive the same total after a correction",async()=>{
    await ok(await command(0,"seed-correction",{type:"inventory.importBaseline",input:baselineInput()}));
    const order=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0],item=(await get<InventorySnapshot>("/api/inventory")).items[0];
    const committed=await json(await command(1,"plan-correction",{type:"planning.commitDraft",previewRevision:1,jobs:[manualDraftJob(order.sourceOrderId,item.itemId,70)]}));
    const jobId=committed.state.jobs[0].id;
    await ok(await command(2,"receipt-c20",{type:"production.recordReceipt",jobId,totalActualQuantity:20}));
    await ok(await command(3,"receipt-c30",{type:"production.recordReceipt",jobId,totalActualQuantity:30}));
    const receipt=(await get<any[]>("/api/inventory/ledger")).find(row=>row.movementType==="production"&&row.quantityDelta===10);
    const correction={type:"production.correct",movementId:receipt.id,correctedTotalQuantity:25,reason:"Correct cumulative total",postingKey:"cumulative-correction"};
    await ok(await command(4,"correction25",correction));
    assert.equal((await get<any>(`/api/inventory/jobs/${jobId}/production`)).total,25);
    assert.equal((await get<InventorySnapshot>("/api/inventory")).items[0].totalOnHand,55);
    await ok(await command(5,"correction25-retry",correction));
    await ok(await command(6,"receive-30-again",{type:"production.recordReceipt",jobId,totalActualQuantity:30}));
    assert.equal((await get<InventorySnapshot>("/api/inventory")).items[0].totalOnHand,60);
    const backup=await get<any>("/api/backup");await ok(await command(7,"restore-corrections",{type:"workspace.restore",backup}));
    await ok(await command(8,"start-short",{type:"job.start",jobId}));
    await ok(await command(9,"complete-short",{type:"job.complete",jobId,actualQuantityMt:35}));
    const progress=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    assert.equal(progress.scheduledUnreceived,0);assert.equal(progress.netToPlan,35);assert.equal(progress.produced,35);
  });

  it("keeps historical DONE/OUT separate from postings and preserves manual policies on later imports",async()=>{
    const input=baselineInput();input.items[0].production=5;input.items[0].rework=5;
    input.items[0].medication="BASE-MED";input.items[0].fmrOmed="BASE-REF";
    input.annotations=[{doNo:"DO-100",materialCode:"7.100",remark:"DONE",medication:"BASE-MED",fmrOmed:"BASE-REF"}];
    await ok(await command(0,"seed-history",{type:"inventory.importBaseline",input}));
    let progress=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    assert.equal(progress.orderNeed,0);assert.equal(progress.needsReview,true);
    const review = await get<any>("/api/data?view=needs-review");
    assert.equal(review.total,1);assert.equal(review.items[0].id,progress.sourceOrderId);
    const nonManual={...input,includeBaseline:false,digest:"1".repeat(64),annotations:[],orders:input.orders.map(batch=>({...batch,digest:"2".repeat(64),rows:batch.rows.map(row=>({...row,medication:"SAP-B",fmrOmed:"SAP-REF-B"}))}))};
    const nonManualPreviewResponse=await historicalFixturePreview(pool, nonManual.orders[0]);assert.equal(nonManualPreviewResponse.status,200);
    const nonManualPreview=await nonManualPreviewResponse.json();assert.equal(nonManualPreview.changed,1);assert.equal(nonManualPreview.skipped,1);assert.equal(nonManualPreview.rows[0].importAction,"queue-review");assert.deepEqual(nonManualPreview.rows[0].changedFields,[]);assert.equal(nonManualPreview.rows[0].fields.medication,"BASE-MED");assert.equal(nonManualPreview.rows[0].fields.fmrOmed,"BASE-REF");
    await ok(await command(1,"nonmanual-bucket-workbook",{type:"inventory.importWorkbook",input:nonManual}));
    progress=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];assert.equal(progress.medication,"BASE-MED");assert.equal(progress.fmrOmed,"BASE-REF");
    const draft=await postDraft();assert.equal(draft.demand.filter((row:any)=>row.purpose==="mto").length,0);
    const daily=await get<any[]>("/api/inventory/daily?date=2026-10-18");const baselineDaily=daily.find(row=>row.medication==="BASE-MED"&&row.fmrOmed==="BASE-REF");assert.equal(baselineDaily.opening,30);assert.equal(baselineDaily.production,5);assert.equal(baselineDaily.rework,5);assert.equal(baselineDaily.closing,30);
    const item=(await get<InventorySnapshot>("/api/inventory")).items[0];
    await ok(await command(2,"configure-extra",{type:"inventory.configure",itemId:item.itemId,patch:{targetQuantity:45,defaultExtra:{type:"fixed",quantity:20}}}));
    const manualDueDate=addDays(malaysiaToday(),5);
    await ok(await command(3,"manual-med",{type:"data.updateManualFields",sourceOrderId:progress.sourceOrderId,patch:{medication:"MED-A",fmrOmed:"REF-1",dueDate:manualDueDate}}));
    const protectedRawDate=addDays(malaysiaToday(),12);
    const protectedOnly={...input,includeBaseline:false,digest:"c".repeat(64),annotations:[],orders:input.orders.map(batch=>({...batch,digest:"d".repeat(64),rows:batch.rows.map(row=>({...row,deliveryDate:protectedRawDate,medication:"SAP-MED",fmrOmed:"SAP-FMR"}))}))};
    const protectedPreviewResponse = await historicalFixturePreview(pool, protectedOnly.orders[0]);
    assert.equal(protectedPreviewResponse.status,200);
    const protectedPreview=await protectedPreviewResponse.json();
    assert.equal(protectedPreview.changed,1);assert.equal(protectedPreview.rows[0].disposition,"changed");assert.deepEqual(protectedPreview.rows[0].changedFields,[]);
    assert.equal(protectedPreview.rows[0].fields.deliveryDate,manualDueDate);assert.equal(protectedPreview.rows[0].fields.medication,"MED-A");assert.equal(protectedPreview.rows[0].fields.fmrOmed,"REF-1");
    await ok(await command(4,"protected-only-workbook",{type:"inventory.importWorkbook",input:protectedOnly}));
    const effectiveList=await get<any>(`/api/data?search=${encodeURIComponent("MED-A")}`);assert.equal(effectiveList.total,1);assert.equal(effectiveList.items[0].deliveryDate,manualDueDate);assert.equal(effectiveList.items[0].medication,"MED-A");assert.equal(effectiveList.items[0].fmrOmed,"REF-1");
    assert.equal((await get<any>(`/api/data?deliveryFrom=${manualDueDate}&deliveryTo=${manualDueDate}`)).total,1);
    assert.equal((await get<any>(`/api/data?deliveryFrom=${protectedRawDate}&deliveryTo=${protectedRawDate}`)).total,0);
    const effectiveDetail=await get<any>(`/api/data/${encodeURIComponent(progress.sourceOrderId)}`);assert.equal(effectiveDetail.deliveryDate,manualDueDate);assert.equal(effectiveDetail.medication,"MED-A");assert.equal(effectiveDetail.fmrOmed,"REF-1");
    assert.equal(effectiveDetail.versionTotal,1);assert.equal(effectiveDetail.versions[0].fields.deliveryDate,input.orders[0].rows[0].deliveryDate);assert.equal(effectiveDetail.versions[0].fields.medication,input.orders[0].rows[0].medication);assert.equal(effectiveDetail.versions[0].fields.fmrOmed,input.orders[0].rows[0].fmrOmed);
    const later={...input,includeBaseline:false,digest:"e".repeat(64),annotations:[],orders:input.orders.map(batch=>({...batch,digest:"f".repeat(64),rows:batch.rows.map(row=>({...row,remark:"OUT"}))}))};
    const previewResponse = await historicalFixturePreview(pool, later.orders[0]);
    assert.equal(previewResponse.status, 200);
    const preview = await previewResponse.json();
    assert.equal(preview.rows[0].fields.medication, "MED-A");
    assert.equal(preview.rows[0].fields.fmrOmed, "REF-1");
    assert.equal(preview.rows[0].previousFields.medication, "MED-A");
    assert.equal(preview.rows[0].previousFields.fmrOmed, "REF-1");
    assert.equal(preview.rows[0].changedFields.includes("medication"), false);
    assert.equal(preview.rows[0].changedFields.includes("fmrOmed"), false);
    await ok(await command(5,"later-workbook",{type:"inventory.importWorkbook",input:later}));
    const updated=(await get<InventorySnapshot>("/api/inventory")).items[0];assert.equal(updated.targetQuantity,45);assert.equal(updated.totalOnHand,30);
    progress=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];assert.equal(progress.medication,"MED-A");assert.equal(progress.fmrOmed,"REF-1");assert.equal(progress.delivered,0);
    assert.equal((await get<any[]>("/api/inventory/ledger")).length,1);
  });

  it("counts overproduction once per compatible bucket and confirms later physical count differences",async()=>{
    await ok(await command(0,"seed-extra",{type:"inventory.importBaseline",input:baselineInput()}));
    const item=(await get<InventorySnapshot>("/api/inventory")).items[0];
    await ok(await command(1,"extra-twenty",{type:"inventory.configure",itemId:item.itemId,patch:{defaultExtra:{type:"fixed",quantity:20}}}));
    const draft=await postDraft();assert.equal(draft.demand.reduce((sum:number,row:any)=>sum+row.quantity,0),90);assert.equal(draft.demand.filter((row:any)=>row.purpose==="mts").length,0);
    const count=baselineInput();count.includeBaseline=false;count.reconcileStock=true;count.asOfDate="2026-10-19";count.items[0].opening=35;count.items[0].closing=35;
    await ok(await command(2,"physical-count",{type:"inventory.importWorkbook",input:count}));
    const ledger=await get<any[]>("/api/inventory/ledger");assert.equal(ledger.filter(row=>row.movementType==="adjustment")[0].quantityDelta,5);
    const stock=await get<InventorySnapshot>("/api/inventory");assert.equal(stock.items[0].totalOnHand,35);assert.equal(stock.lastCountDate,"2026-10-19");assert.equal(stock.baselineDate,"2026-10-18");
    await ok(await command(3,"same-count",{type:"inventory.importWorkbook",input:count}));assert.equal((await get<InventorySnapshot>("/api/inventory")).items[0].totalOnHand,35);
  });

  it("records OUT only after the final pickup, reopens on reversal and deduplicates full pickup retries",async()=>{
    const input=baselineInput();input.items[0].opening=100;input.items[0].closing=100;
    await ok(await command(0,"seed-pickup",{type:"inventory.importBaseline",input}));
    const order=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    const delivery={type:"delivery.record",sourceOrderId:order.sourceOrderId,quantity:100,postingKey:"full-pickup"};
    await ok(await command(1,"full-pickup",delivery));await ok(await command(2,"full-pickup-retry",delivery));
    assert.equal((await get<any>("/api/data")).items[0].deliveryStatus,"delivered");
    assert.equal((await get<any>("/api/data?view=ready-pickup")).total,0);
    const movement=(await get<any[]>("/api/inventory/ledger")).find(row=>row.movementType==="dispatch");
    const reverse={type:"delivery.reverse",movementId:movement.id,quantity:100,reason:"Wrong pickup",postingKey:"full-reversal"};
    await ok(await command(3,"reverse-full",reverse));await ok(await command(4,"reverse-full-retry",reverse));
    assert.equal((await get<any>("/api/data")).items[0].deliveryStatus,"pending");
    assert.equal((await get<any>("/api/data?view=ready-pickup")).total,1);
    assert.equal((await get<InventorySnapshot>("/api/inventory")).items[0].totalOnHand,100);
    const bypass=await command(5,"legacy-bypass",{type:"data.setDeliveryStatus",sourceOrderId:order.sourceOrderId,delivered:true});assert.equal(bypass.status,409);
  });

  it("persists a grouped source card and attributes partial and corrected production once",async()=>{
    const input=baselineInput();
    input.orders[0].rows.push({...input.orders[0].rows[0],doNo:"DO-200",soldToParty:"Customer 2",shipToParty:"Farm 2"});
    await ok(await command(0,"seed-grouped",{type:"inventory.importBaseline",input}));
    const source=(await get<any>("/api/data")).items.sort((a:any,b:any)=>a.doNo.localeCompare(b.doNo));
    const overprecise=await command(1,"group-overprecise",{type:"job.createFromSources",input:{orders:[
      {sourceOrderId:source[0].id,sourceOrderVersion:source[0].version,plannedQuantity:0.0001},
    ],date:addDays(malaysiaToday(),1),lineId:"PM1",bin:"",remarks:""}});
    assert.equal(overprecise.status,400);assert.equal((await overprecise.json()).error.code,"SOURCE_QUANTITY_PRECISION");
    const planned=await json(await command(1,"create-grouped",{type:"job.createFromSources",input:{orders:[
      {sourceOrderId:source[0].id,sourceOrderVersion:source[0].version,plannedQuantity:40},
      {sourceOrderId:source[1].id,sourceOrderVersion:source[1].version,plannedQuantity:50},
    ],date:addDays(malaysiaToday(),1),lineId:"PM1",bin:"B01",remarks:"Combined run"}}));
    const job=planned.state.jobs[0];assert.equal(job.sourceAllocations.length,2);assert.equal(job.quantityMt,90);assert.equal(job.sourceOrderId,undefined);
    assert.equal((await get<any>(`/api/data/${source[0].id}`)).linkedJobId,job.id);assert.equal((await get<any>(`/api/data/${source[1].id}`)).linkedJobId,job.id);
    await ok(await command(2,"group-receipt-60",{type:"production.recordReceipt",jobId:job.id,totalActualQuantity:60}));
    let production=await get<any>(`/api/inventory/jobs/${job.id}/production`);assert.equal(production.total,60);
    let summary=await get<InventoryProductionSummary>(`/api/inventory/production-summary?date=${malaysiaToday()}`);assert.equal(summary.netQuantityMt,60);assert.equal(summary.jobCount,1);assert.equal(summary.unconvertedCount,0);
    assert.deepEqual(production.orderTotals.filter((row:any)=>row.sourceOrderId).map((row:any)=>[row.sourceOrderId,row.total]).sort(),[[source[0].id,40],[source[1].id,20]].sort());
    await ok(await command(3,"group-correct-30",{type:"production.correctJobTotal",jobId:job.id,correctedTotalQuantity:30,reason:"Scale correction",postingKey:"group-correct-30"}));
    production=await get<any>(`/api/inventory/jobs/${job.id}/production`);assert.equal(production.total,30);
    summary=await get<InventoryProductionSummary>(`/api/inventory/production-summary?date=${malaysiaToday()}`);assert.equal(summary.netQuantityMt,30);assert.equal(summary.jobCount,1);
    assert.deepEqual(production.orderTotals.filter((row:any)=>row.total>0).map((row:any)=>[row.sourceOrderId,row.total]),[[source[0].id,30]]);
    const ledger=(await get<any[]>("/api/inventory/ledger")).filter(row=>row.jobId===job.id);assert.equal(ledger.reduce((sum,row)=>sum+row.quantityDelta,0),30);
    const backup=await get<any>("/api/backup");assert.equal(backup.schemaVersion,11);assert.equal(backup.planning.jobs[0].sourceAllocations.length,2);
  });

  it("rejects an edited draft that overbooks an order across multiple cards atomically",async()=>{
    await ok(await command(0,"seed-overbook",{type:"inventory.importBaseline",input:baselineInput()}));
    const order=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    const item=(await get<InventorySnapshot>("/api/inventory")).items[0];
    const first=manualDraftJob(order.sourceOrderId,item.itemId,40);
    const second={...manualDraftJob(order.sourceOrderId,item.itemId,40),draftId:"manual-two",lineId:"PM2" as const};
    const rejected=await command(1,"overbook-draft",{type:"planning.commitDraft",previewRevision:1,jobs:[first,second]});
    assert.equal(rejected.status,409);
    assert.equal((await rejected.json()).error.code,"DRAFT_ORDER_QUANTITY_CHANGED");
    const workspace=await get<any>("/api/workspace");
    assert.equal(workspace.revision,1);
    assert.equal(workspace.state.jobs.length,0);
    assert.equal((await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0].netToPlan,70);
  });

  it("commits generated extra output without over-allocating the source order",async()=>{
    await ok(await command(0,"seed-extra-commit",{type:"inventory.importBaseline",input:baselineInput()}));
    const item=(await get<InventorySnapshot>("/api/inventory")).items[0];
    await ok(await command(1,"configure-extra-commit",{type:"inventory.configure",itemId:item.itemId,patch:{defaultExtra:{type:"fixed",quantity:20}}}));
    const draft=await postDraft();
    assert.equal(draft.revision,2);
    assert.equal(draft.demand[0].quantity,90);
    assert.equal(draft.demand[0].sourceAllocationQuantity,70);
    assert.equal(draft.jobs.reduce((sum:number,row:any)=>sum+row.quantity,0),90);
    assert.equal(draft.jobs.flatMap((row:any)=>row.sourceAllocations??[]).reduce((sum:number,row:any)=>sum+row.plannedQuantity,0),70);
    const committed=await command(2,"commit-extra-draft",{type:"planning.commitDraft",previewRevision:draft.revision,jobs:draft.jobs});
    assert.equal(committed.status,200,await committed.clone().text());
    const workspace=await committed.json();
    assert.equal(workspace.state.jobs.reduce((sum:number,row:any)=>sum+row.quantityMt,0),90);
    assert.equal(workspace.state.jobs.flatMap((row:any)=>row.sourceAllocations??[]).reduce((sum:number,row:any)=>sum+row.plannedQuantity,0),70);
    const progress=(await get<InventoryOrderProgressSnapshot>("/api/inventory/orders")).orders[0];
    assert.equal(progress.scheduledUnreceived,70);assert.equal(progress.netToPlan,0);
    const backup=await get<any>("/api/backup");
    const restored=await command(3,"restore-extra-backup",{type:"workspace.restore",backup});
    assert.equal(restored.status,200,await restored.clone().text());
  });

  async function postDraft():Promise<any>{const response=await fetch(`${baseUrl}/api/inventory/draft`,{method:"POST",headers:{"Content-Type":"application/json",Origin:baseUrl},body:JSON.stringify({fromDate:addDays(malaysiaToday(),1),toDate:addDays(malaysiaToday(),3)})});return json(response);}
  async function command(expectedRevision: number, commandId: string, value: unknown): Promise<Response> {
    if (isHistoricalFixtureCommand(value)) return historicalFixtureResponse(pool, expectedRevision, commandId, value);
    return fetch(`${baseUrl}/api/commands`, { method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl }, body: JSON.stringify({ expectedRevision, commandId, command: value }) });
  }
  async function get<T>(path: string): Promise<T> { const response = await fetch(`${baseUrl}${path}`); assert.equal(response.status, 200); return response.json() as Promise<T>; }
});

function baselineInput(): InventoryWorkbookInput {
  return {
    fileName: "18th.xlsx", digest: "a".repeat(64), asOfDate: "2026-10-18", includeBaseline: true, packingBinTotal: 42.123,
    orders: [{ fileName: "18th.xlsx", sheetName: "bulk order", digest: "b".repeat(64), asOfDate: "2026-10-18", rows: [{
      goodsMovementStatus: "", sourceSheet: "bulk order", sourceRow: 2, doNo: "DO-100", deliveryDate: addDays(malaysiaToday(), 1),
      soldToParty: "Customer", shipToParty: "Farm", materialCode: "7.100", description: "Test bulk feed", quantity: 100,
      unit: "MT", deliveryLeadDays: 1, remark: "", daysOutstanding: 0, medication: "", fmrOmed: "",
    }] }],
    items: [{ materialCode: "7.100", description: "Test bulk feed", unit: "MT", bagWeightKg: null, strategy: "mts", targetQuantity: 20,
      needsReview: false, opening: 30, production: 0, received: 0, salesReturn: 0, rework: 0, issue: 0, closing: 30, medication: "", fmrOmed: "" }],
    annotations: [],
  };
}

function multiDateBaselineInput(): InventoryWorkbookInput {
  const input = baselineInput();
  const template = input.orders[0].rows[0];
  input.orders[0].rows = [
    { ...template, doNo: "DO-DATE-1", materialCode: "7.101", description: "Date one feed", deliveryDate: addDays(malaysiaToday(), 1) },
    { ...template, doNo: "DO-DATE-2", materialCode: "7.102", description: "Date two feed", deliveryDate: addDays(malaysiaToday(), 2) },
    { ...template, doNo: "DO-DATE-3", materialCode: "7.103", description: "Date three feed", deliveryDate: addDays(malaysiaToday(), 3) },
  ];
  input.items = input.orders[0].rows.map(row => ({
    materialCode: row.materialCode, description: row.description, unit: "MT" as const, bagWeightKg: null,
    strategy: "mto" as const, targetQuantity: 0, needsReview: false, opening: 0, production: 0, received: 0,
    salesReturn: 0, rework: 0, issue: 0, closing: 0, medication: "", fmrOmed: "",
  }));
  return input;
}

function manualDraftJob(sourceOrderId: string, itemId: string, quantity: number): InventoryDraftJob {
  const date = addDays(malaysiaToday(), 1);
  return { draftId: "manual-one", itemId, sourceOrderId, orderNo: "DO-100", materialCode: "7.100", description: "Test bulk feed",
    unit: "MT", bagWeightKg: null, productionPurpose: "mto", date, lineId: "PM1", quantity,
    notBefore: `${date}T00:00:00.000Z`, bin: "", remarks: "", medication: "", fmrOmed: "" };
}

async function ok(response: Response): Promise<void> { assert.equal(response.status, 200, await response.text()); }
async function json(response: Response): Promise<any> { assert.equal(response.status, 200, await response.clone().text()); return response.json(); }
function malaysiaToday(): string { const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()); const get=(type:string)=>parts.find(part=>part.type===type)?.value??""; return `${get("year")}-${get("month")}-${get("day")}`; }
function addDays(date:string,days:number):string{const value=new Date(`${date}T12:00:00Z`);value.setUTCDate(value.getUTCDate()+days);return value.toISOString().slice(0,10);}
function assertDedicatedTestDatabase(testValue: string, productionValue: string | undefined): void { const test = new URL(testValue); if (!/(^|[-_])test(?:[-_]|$)/i.test(test.pathname.slice(1))) throw new Error("TEST_DATABASE_URL must name a dedicated test database."); if (productionValue) { const production = new URL(productionValue); if (test.hostname===production.hostname&&(test.port||"5432")===(production.port||"5432")&&test.pathname===production.pathname) throw new Error("TEST_DATABASE_URL must differ from DATABASE_URL."); } }
