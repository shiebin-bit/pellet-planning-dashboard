import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { createJob, getCalendarForDate, getScheduledJobs, getShiftWindow } from "../src/domain/engine";
import { getJobSourceAllocations, jobHasSourceOrder } from "../src/domain/jobSources";
import {
  baselineBalances,
  bucketIdentity,
  extraQuantityScaled,
  historicalStatus,
  normalizeBucketText,
  orderNeedScaled,
  quantityToScaled,
  scaledToQuantity,
  signedQuantityToScaled,
  sourceBusinessKey,
} from "../src/domain/inventory";
import type {
  InventoryBucketSnapshot,
  InventoryCommand,
  InventoryDailyStockRow,
  InventoryDraftJob,
  InventoryDraftRequest,
  InventoryItemSnapshot,
  InventoryLedgerEntry,
  InventoryOrderJournalRow,
  InventoryOrderProgress,
  InventoryOrderProgressSnapshot,
  InventoryPlanningDemandRow,
  InventoryProductionSummary,
  InventorySnapshot,
  InventoryUnit,
  InventoryWorkbookInput,
} from "../src/domain/inventoryTypes";
import type { SourceImportInput, SourceOrderFields } from "../src/domain/sourceTypes";
import type { AppState, HistoryEvent, Job } from "../src/domain/types";
import type { DraftCarryover } from '../src/domain/dailyPlanning';
import { ApiError } from "./errors";
import { applyAndPersistDraftCarryovers, assertFinalReschedulePlacements, reconcileContinuationReservation } from './dailyPlanning';
import { applySourceImport, backfillSourceImportReviews } from "./sourceData";
import {
  recordProductionProgressReset,
  recordProductionProgressSample,
  type ProductionProgressCommandContext,
} from "./productionProgress";

interface ItemRow {
  id: string; catalog_id: string | null; material_code: string; description: string; unit: InventoryUnit;
  bag_weight_kg: 25 | 50 | null; strategy: "mto" | "mts" | null; target_quantity_scaled: string | null;
  extra_type: "fixed" | "percent" | null; extra_value_scaled: string | null; needs_review: boolean;
}

interface OrderRow {
  latest_version:number; customer:string; sold:string; sap_presence?:import('../src/domain/sapPresence').SapPresence;
  source_order_id: string; item_id: string; do_no: string; material_code: string; description: string;
  unit: InventoryUnit; due_date: string | Date; ordered_quantity_scaled: string; medication: string; fmr_omed: string;
  historical_status: "pending" | "done" | "out"; needs_review: boolean;
  planning_control: "active" | "hold" | "cancel" | "review";
  planning_control_reason: string | null;
  unconfirmed_bulk?: boolean;
  admission_batch_id:string|null;
  admission_ordinal:number|null;
  admission_target_date:string|Date|null;
  admission_priority_ordinal:number|null;
  manual_notes:string;
  use_existing_stock:boolean;
}

interface BalanceRow { item_id: string; medication: string; fmr_omed: string; quantity_scaled: string }

interface ProductionSummaryRow {
  quantity_delta_scaled: string;
  unit: InventoryUnit;
  job_id: string | null;
  bag_weight_kg: string | number | null;
}

export async function getProductionSummary(
  client: pg.PoolClient,
  date: string,
  revision: number,
): Promise<InventoryProductionSummary> {
  const result = await client.query<ProductionSummaryRow>(
    `SELECT l.quantity_delta_scaled::text,
            CASE
              WHEN l.movement_type = 'reversal' THEN COALESCE(original.metadata #>> '{snapshot,unit}', item.unit)
              ELSE COALESCE(l.metadata #>> '{snapshot,unit}', item.unit)
            END AS unit,
            COALESCE(l.job_id, original.job_id) AS job_id,
            CASE
              WHEN l.movement_type = 'reversal' THEN
                COALESCE(
                  original.metadata #>> '{snapshot,bagWeightKg}',
                  original_job.payload ->> 'bagWeightKgSnapshot'
                )
              ELSE
                COALESCE(
                  l.metadata #>> '{snapshot,bagWeightKg}',
                  movement_job.payload ->> 'bagWeightKgSnapshot'
                )
            END AS bag_weight_kg
       FROM inventory_ledger l
       JOIN inventory_items item ON item.id = l.item_id
       LEFT JOIN inventory_ledger original ON original.id = l.reverses_movement_id
       LEFT JOIN jobs movement_job ON movement_job.id = l.job_id
       LEFT JOIN jobs original_job ON original_job.id = original.job_id
      WHERE l.workspace_id = 1
        AND l.occurred_on = $1::date
        AND (
          l.movement_type = 'production'
          OR (l.movement_type = 'reversal' AND original.movement_type = 'production')
        )
      ORDER BY l.recorded_at, l.id`,
    [date],
  );
  let netQuantityMt = 0;
  let unconvertedCount = 0;
  const jobs = new Set<string>();
  for (const row of result.rows) {
    if (row.job_id !== null) jobs.add(row.job_id);
    const scaled = numeric(row.quantity_delta_scaled);
    if (row.unit === "MT") {
      netQuantityMt += scaledToQuantity("MT", scaled);
      continue;
    }
    const bagWeightKg = Number(row.bag_weight_kg);
    if (!Number.isFinite(bagWeightKg) || bagWeightKg <= 0) {
      unconvertedCount += 1;
      continue;
    }
    netQuantityMt += scaledToQuantity("Bags", scaled) * bagWeightKg / 1_000;
  }
  return { revision, date, netQuantityMt, jobCount: jobs.size, unconvertedCount };
}

export async function applyInventoryWorkbook(
  client: pg.PoolClient,
  state: AppState,
  input: InventoryWorkbookInput,
  nowIso: string,
  requireBaseline: boolean,
): Promise<AppState> {
  if (requireBaseline && !input.includeBaseline) throw new ApiError(400, "BASELINE_REQUIRED", "Baseline import requires includeBaseline=true.");
  if((input.includeBaseline||input.reconcileStock)&&input.asOfDate>malaysiaDateAt(nowIso))throw new ApiError(400,"FUTURE_PHYSICAL_COUNT","A physical stock count cannot be dated in the future.");
  const semanticDigest = hashCanonical(input);
  const duplicate = await client.query<{ id: string }>(
    "SELECT id FROM inventory_imports WHERE workspace_id = 1 AND semantic_digest = $1",
    [semanticDigest],
  );
  if (duplicate.rowCount) {
    let queued = 0;
    for (const source of input.orders) queued += await backfillSourceImportReviews(client, source, nowIso);
    const suffix = queued ? ` Backfilled ${queued} missing review ${queued === 1 ? "item" : "items"}.` : "";
    return appendEvent(state, nowIso, "inventory.import.duplicate", `Skipped duplicate inventory import ${input.fileName}.${suffix}`);
  }
  if (input.includeBaseline) {
    const seeded = await client.query("SELECT 1 FROM inventory_imports WHERE workspace_id=1 AND included_baseline LIMIT 1");
    if (seeded.rowCount) throw new ApiError(409, "BASELINE_ALREADY_IMPORTED", "Physical closing stock has already been seeded. Import later workbooks without baseline stock.");
    const movements=await client.query("SELECT 1 FROM inventory_ledger LIMIT 1");
    if(movements.rowCount)throw new ApiError(409,"BASELINE_HAS_MOVEMENTS","Inventory already has physical movements. Use a confirmed physical-count reconciliation instead of adding another opening balance.");
  }

  const catalog=[...state.catalog];
  for(const row of input.items){if(!catalog.some(product=>product.code.trim().toUpperCase()===row.materialCode.trim().toUpperCase()))catalog.push({id:`catalog-${stableItemId(row.materialCode)}`,code:row.materialCode,description:row.description,defaultMode:row.unit==="Bags"?"bags":"bulk",active:true});}
  let next = {...state,catalog};
  for (const source of input.orders) next = (await applySourceImport(client, next, source, nowIso)).state;

  const importId = `inventory-import-${randomUUID()}`;
  const packingUnit = input.packingBinTotal === null ? null : quantityToScaled("MT", input.packingBinTotal, "packing bin total");
  await client.query(
    `INSERT INTO inventory_imports(id, workspace_id, file_name, digest, semantic_digest, as_of_date,
       included_baseline, packing_bin_total_scaled, imported_at)
     VALUES ($1, 1, $2, $3, $4, $5::date, $6, $7, $8::timestamptz)`,
    [importId, input.fileName, input.digest, semanticDigest, input.asOfDate, input.includeBaseline, packingUnit, nowIso],
  );

  for (const row of input.items) {
    const item = await upsertWorkbookItem(client, next, row, nowIso, input.includeBaseline);
    if (!input.includeBaseline && !input.reconcileStock) continue;
    const values = {
      opening: quantityToScaled(row.unit, row.opening, `${row.materialCode} opening`),
      production: quantityToScaled(row.unit, row.production, `${row.materialCode} production`),
      received: quantityToScaled(row.unit, row.received, `${row.materialCode} received`),
      salesReturn: quantityToScaled(row.unit, row.salesReturn, `${row.materialCode} sales return`),
      rework: quantityToScaled(row.unit, row.rework, `${row.materialCode} rework`),
      issue: quantityToScaled(row.unit, row.issue, `${row.materialCode} issue`),
      closing: quantityToScaled(row.unit, row.closing, `${row.materialCode} closing`),
    };
    const calculated = baselineBalances(values.opening, values.production, values.received, values.salesReturn, values.rework, values.issue);
    if (calculated !== values.closing) {
      throw new ApiError(400, "BASELINE_DOES_NOT_BALANCE", `${row.materialCode} does not balance: opening + production + received + return - rework - issue must equal closing.`);
    }
    const medication = normalizeBucketText(row.medication); const fmrOmed = normalizeBucketText(row.fmrOmed);
    await client.query(
      `INSERT INTO inventory_baseline_reports(import_id, item_id, medication, fmr_omed, opening_scaled,
         production_scaled, received_scaled, sales_return_scaled, rework_scaled, issue_scaled, closing_scaled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [importId, item.id, medication, fmrOmed, values.opening, values.production, values.received, values.salesReturn, values.rework, values.issue, values.closing],
    );
    if(input.reconcileStock && !input.includeBaseline){
      const balance=await client.query<{total:string}>("SELECT COALESCE(sum(quantity_delta_scaled),0)::text total FROM inventory_ledger WHERE item_id=$1 AND medication=$2 AND fmr_omed=$3 AND occurred_on<=$4::date",[item.id,medication,fmrOmed,input.asOfDate]);
      const delta=values.closing-numeric(balance.rows[0].total);
      if(delta){
        await assertNonnegativeAfter(client,item.id,medication,fmrOmed,delta);
        await insertMovement(client,{itemId:item.id,medication,fmrOmed,movementType:"adjustment",quantityDeltaScaled:delta,occurredOn:input.asOfDate,recordedAt:nowIso,postingKey:`count:${semanticDigest}:${item.id}`,importId,note:`Confirmed physical count from ${input.fileName}: ${row.closing} ${row.unit}.`,metadata:{physicalCount:true}});
      }
    } else if (values.closing > 0) {
      await insertMovement(client, {
        itemId: item.id, medication, fmrOmed, movementType: "baseline", quantityDeltaScaled: values.closing,
        occurredOn: input.asOfDate, recordedAt: nowIso,
        postingKey: `baseline:${input.asOfDate}:${item.id}:${createHash("sha256").update(bucketIdentity(medication, fmrOmed)).digest("hex").slice(0,16)}`,
        importId, note: `Physical closing balance from ${input.fileName}.`, metadata: { reported: values },
      });
    }
  }

  const annotations = new Map(input.annotations.map(row => [sourceBusinessKey(row.doNo, row.materialCode), row]));
  for (const source of input.orders) await syncInventoryOrders(client, next, source, nowIso, annotations, input.includeBaseline);
  await recalculateReservations(client, nowIso);
  return appendEvent(next, nowIso, input.includeBaseline ? "inventory.baseline.imported" : "inventory.workbook.imported",
    `${input.includeBaseline ? "Seeded" : "Imported"} inventory data from ${input.fileName}.`);
}

export async function syncInventoryOrders(
  client: pg.PoolClient,
  state: AppState,
  input: SourceImportInput,
  nowIso: string,
  annotations = new Map<string, { remark: string; medication: string; fmrOmed: string }>(),
  applyBaselineAnnotations = false,
): Promise<void> {
  if (!input.rows.length) return;
  const keys = input.rows.map(row => ({ do_no: row.doNo, material_code: row.materialCode }));
  const persisted = await client.query<{ id: string; fields: SourceOrderFields }>(
    `SELECT o.id, v.fields FROM source_orders o
       JOIN source_order_versions v ON v.source_order_id = o.id AND v.version = o.latest_version
       LEFT JOIN inventory_orders tracked ON tracked.source_order_id = o.id
       JOIN jsonb_to_recordset($1::jsonb) k(do_no text, material_code text)
         ON lower(btrim(o.do_no)) = lower(btrim(k.do_no)) AND lower(btrim(o.material_code)) = lower(btrim(k.material_code))
      WHERE o.workspace_id = 1 AND ($2::boolean OR tracked.source_order_id IS NULL)`,
    [JSON.stringify(keys), applyBaselineAnnotations],
  );
  for (const source of persisted.rows) {
    const fields = source.fields;
    const item = await ensureItem(client, state, fields.materialCode, fields.description, fields.unit, nowIso);
    const annotation = annotations.get(sourceBusinessKey(fields.doNo, fields.materialCode));
    const medication = normalizeBucketText(annotation?.medication ?? fields.medication);
    const fmrOmed = normalizeBucketText(annotation?.fmrOmed ?? fields.fmrOmed);
    const rawStatus = historicalStatus(fields.goodsMovementStatus, annotation?.remark ?? fields.remark);
    // Only the opening workbook can establish a historical state without physical postings.
    const status = applyBaselineAnnotations ? rawStatus : "pending";
    const updateAnnotatedBucket = applyBaselineAnnotations && annotation !== undefined;
    const staleNewSap = !applyBaselineAnnotations && fields.deliveryDate < input.asOfDate;
    const planningControl = staleNewSap || (!applyBaselineAnnotations && rawStatus !== "pending") ? "review" : "active";
    const ordered = quantityToScaled(fields.unit, fields.quantity, `${fields.doNo} ordered quantity`);
    await client.query(
      `INSERT INTO inventory_orders(source_order_id, workspace_id, item_id, due_date, ordered_quantity_scaled,
         medication, fmr_omed, historical_status, needs_review, planning_control, planning_control_reason, planning_control_updated_at, created_at, updated_at)
       VALUES ($1,1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$11::timestamptz,$11::timestamptz)
       ON CONFLICT (source_order_id) DO UPDATE SET
         item_id = EXCLUDED.item_id,
         due_date = CASE WHEN inventory_orders.manual_due_date THEN inventory_orders.due_date ELSE EXCLUDED.due_date END,
         ordered_quantity_scaled = EXCLUDED.ordered_quantity_scaled,
         medication = CASE WHEN $12 AND NOT inventory_orders.manual_medication THEN EXCLUDED.medication ELSE inventory_orders.medication END,
         fmr_omed = CASE WHEN $12 AND NOT inventory_orders.manual_fmr_omed THEN EXCLUDED.fmr_omed ELSE inventory_orders.fmr_omed END,
         historical_status = CASE WHEN $12 THEN EXCLUDED.historical_status ELSE inventory_orders.historical_status END,
         needs_review = inventory_orders.needs_review OR EXCLUDED.needs_review,
         updated_at = EXCLUDED.updated_at
       WHERE $13::boolean`,
      [source.id, item.id, fields.deliveryDate, ordered, medication, fmrOmed, status, item.needs_review || staleNewSap || (!applyBaselineAnnotations && rawStatus !== "pending"), planningControl,
        planningControl === "review" ? (staleNewSap ? "New SAP order is already overdue" : "Imported SAP status requires review") : null,
        nowIso, updateAnnotatedBucket, applyBaselineAnnotations],
    );
    await synchronizeDeliveryStatus(client, source.id, nowIso);
  }
  await recalculateReservations(client, nowIso);
}

export async function executeInventoryCommand(
  client: pg.PoolClient,
  state: AppState,
  command: InventoryCommand,
  nowIso: string,
  progressContext: ProductionProgressCommandContext = {},
): Promise<AppState> {
  switch (command.type) {
    case "inventory.importBaseline": return applyInventoryWorkbook(client, state, command.input, nowIso, true);
    case "inventory.importWorkbook": return applyInventoryWorkbook(client, state, command.input, nowIso, false);
    case "inventory.configure": {
      const current = await requireItem(client, command.itemId, true);
      const bagWeight = command.patch.bagWeightKg === undefined ? current.bag_weight_kg : command.patch.bagWeightKg;
      if (current.unit === "Bags" && bagWeight === null) throw new ApiError(400, "BAG_WEIGHT_REQUIRED", "Bag items require a 25 kg or 50 kg bag weight before automatic planning.");
      if (current.unit === "MT" && bagWeight !== null) throw new ApiError(400, "BAG_WEIGHT_NOT_APPLICABLE", "Bulk items cannot have a bag weight.");
      const target = command.patch.targetQuantity === undefined ? current.target_quantity_scaled :
        command.patch.targetQuantity === null || command.patch.targetQuantity === 0 ? null : String(quantityToScaled(current.unit, command.patch.targetQuantity, "target quantity"));
      let extraType = current.extra_type; let extraValue = current.extra_value_scaled;
      if (command.patch.defaultExtra !== undefined) {
        extraType = command.patch.defaultExtra?.type ?? null;
        extraValue = command.patch.defaultExtra === null ? null : command.patch.defaultExtra.type === "fixed"
          ? String(quantityToScaled(current.unit, command.patch.defaultExtra.quantity, "fixed extra quantity"))
          : String(Math.round(command.patch.defaultExtra.percent * 1_000));
      }
      await client.query(
        `UPDATE inventory_items SET bag_weight_kg=$2, strategy=$3, target_quantity_scaled=$4,
           extra_type=$5, extra_value_scaled=$6, needs_review=$7, updated_at=$8::timestamptz WHERE workspace_id=1 AND id=$1`,
        [command.itemId, bagWeight, command.patch.strategy === undefined ? current.strategy : command.patch.strategy,
          target, extraType, extraValue, command.patch.needsReview ?? current.needs_review, nowIso],
      );
      return appendEvent(state, nowIso, "inventory.item.configured", `Updated inventory settings for ${current.material_code}.`);
    }
    case "inventory.adjust": {
      if (await replayPosting(client, command.postingKey, command)) return state;
      const item = await requireItem(client, command.itemId, true);
      const delta = signedQuantityToScaled(item.unit, command.quantityDelta, "adjustment quantity");
      if(command.countedQuantity!==undefined){const counted=quantityToScaled(item.unit,command.countedQuantity,"physical count");const balance=await client.query<{total:string}>("SELECT COALESCE(sum(quantity_delta_scaled),0)::text total FROM inventory_ledger WHERE item_id=$1 AND medication=$2 AND fmr_omed=$3 AND occurred_on<=$4::date",[item.id,command.medication,command.fmrOmed,command.occurredOn??malaysiaDateAt(nowIso)]);if(counted-numeric(balance.rows[0].total)!==delta)throw new ApiError(409,"COUNT_BALANCE_CHANGED","The ledger changed after this physical count preview. Refresh and review the difference.");}
      await assertNonnegativeAfter(client, item.id, command.medication, command.fmrOmed, delta);
      await insertMovement(client, { itemId: item.id, medication: command.medication, fmrOmed: command.fmrOmed,
        movementType: "adjustment", quantityDeltaScaled: delta, occurredOn: command.occurredOn ?? malaysiaDateAt(nowIso),
        recordedAt: nowIso, postingKey: command.postingKey, note: command.reason, metadata: { commandFingerprint: hashCanonical(command), ...(command.countedQuantity===undefined?{}:{physicalCount:true,countedQuantity:command.countedQuantity}) } });
      await recalculateReservations(client, nowIso);
      return appendEvent(state, nowIso, "inventory.adjusted", `Adjusted ${item.material_code}: ${command.reason}`);
    }
    case "inventory.receive": {
      if (await replayPosting(client, command.postingKey, command)) return state;
      const item = await requireItem(client, command.itemId, true);
      const movementType = command.movementType ?? "received";
      const magnitude = quantityToScaled(item.unit, command.quantity);
      const delta = movementType === "rework" ? -magnitude : magnitude;
      if (delta < 0) await assertNonnegativeAfter(client, item.id, command.medication, command.fmrOmed, delta);
      await insertMovement(client, { itemId: item.id, medication: command.medication, fmrOmed: command.fmrOmed,
        movementType, quantityDeltaScaled: delta, occurredOn: command.occurredOn ?? malaysiaDateAt(nowIso),
        recordedAt: nowIso, postingKey: command.postingKey, note: command.note ?? null, metadata: { commandFingerprint: hashCanonical(command) } });
      await recalculateReservations(client, nowIso);
      return appendEvent(state, nowIso, "inventory.received", `Recorded inventory receipt for ${item.material_code}.`);
    }
    case "production.recordReceipt": return recordProductionReceipt(client, state, command, nowIso, progressContext);
    case "production.correct": return correctProduction(client, state, command, nowIso, progressContext);
    case "production.correctJobTotal": return correctJobProductionTotal(client, state, command, nowIso, progressContext);
    case 'delivery.collectBatch': {
      if(await replayPosting(client,command.postingKey,command))return state;
      const people=await client.query<{id:string;customer:string;sold:string;do_no:string}>(`
        SELECT o.id,o.do_no,COALESCE(NULLIF(v.fields->>'shipToParty',''),v.fields->>'soldToParty') customer,
          v.fields->>'soldToParty' sold FROM source_orders o
        JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version
        JOIN inventory_orders io ON io.source_order_id=o.id
        WHERE o.workspace_id=1 AND o.id=ANY($1::text[]) AND io.planning_control='active'
          AND io.historical_status<>'out' AND o.delivery_status<>'delivered' FOR UPDATE OF o,io`,[command.rows.map(r=>r.sourceOrderId)]);
      const party=people.rows[0];
      if(!party?.customer?.trim()||people.rowCount!==command.rows.length||people.rows.some(p=>p.customer!==party.customer||p.sold!==party.sold))
        throw new ApiError(409,'INVALID_COLLECTION_GROUP','Select active orders for one customer and delivery destination.');
      await recalculateReservations(client,nowIso);
      const commandFingerprint=hashCanonical(command);
      let next=state;
      for(const [index,row] of command.rows.entries()){
        const postingKey=index?command.postingKey+':'+index:command.postingKey;
        if(index&&(await client.query('SELECT 1 FROM inventory_ledger WHERE posting_key=$1',[postingKey])).rowCount)
          throw new ApiError(409,'POSTING_KEY_CONFLICT','This collection reference has already been used.');
        next=await recordDelivery(client,next,{type:'delivery.record',...row,postingKey,occurredOn:command.occurredOn},nowIso,
          {vehicle:command.vehicle,remarks:command.remarks,customer:party.customer,commandFingerprint});
      }
      await recalculateReservations(client,nowIso);
      return next;
    }
    case "delivery.record": return recordDelivery(client, state, command, nowIso);
    case "delivery.reverse": return reverseDelivery(client, state, command, nowIso);
    case "data.updateManualFields": return updateManualFields(client, state, command, nowIso);
    case "planning.commitDraft": return commitDraft(client, state, command.previewRevision, command.jobs, command.carryovers??[], nowIso);
  }
}

async function recordProductionReceipt(client: pg.PoolClient, state: AppState, command: Extract<InventoryCommand, { type: "production.recordReceipt" }>, nowIso: string, progressContext: ProductionProgressCommandContext): Promise<AppState> {
  const job = state.jobs.find(candidate => candidate.id === command.jobId);
  if (!job) throw new ApiError(400, "JOB_NOT_FOUND", "The production job no longer exists.");
  if (!job.inventoryItemId) throw new ApiError(400, "JOB_INVENTORY_ITEM_REQUIRED", "Link the job to an inventory item before recording production.");
  const item = await requireItem(client, job.inventoryItemId, true);
  const total = quantityToScaled(item.unit, command.totalActualQuantity, "total actual quantity");
  const posted = await jobProductionTotal(client, job.id);
  if (total < posted) throw new ApiError(409, "PRODUCTION_TOTAL_DECREASED", "Use production.correctJobTotal to reduce an already posted receipt.");
  if (total === posted) return reconcileContinuationReservation(client,state,job.id,nowIso);
  await reconcileJobProduction(client, job, item, total, command.occurredOn ?? malaysiaDateAt(nowIso), nowIso, `production-${randomUUID()}`, `Production receipt total ${scaledToQuantity(item.unit, total)} ${item.unit}.`);
  if (progressContext.commandId) await recordProductionProgressSample(client, {
    commandId: progressContext.commandId,
    job,
    unit: item.unit,
    cumulativeScaled: total,
    previousScaled: posted,
    occurredOn: command.occurredOn ?? malaysiaDateAt(nowIso),
    recordedAt: nowIso,
    source: progressContext.receiptSource ?? "operator-live",
  });
  const actualQuantityMt=item.unit==="Bags"?scaledToQuantity(item.unit,total)*(job.bagWeightKgSnapshot??item.bag_weight_kg??50)/1000:scaledToQuantity(item.unit,total);
  let next={...state,jobs:state.jobs.map(row=>row.id===job.id&&row.status==="completed"?{...row,actualQuantityMt,updatedAt:nowIso}:row)};
  next=await reconcileContinuationReservation(client,next,job.id,nowIso);
  return appendEvent(next, nowIso, "production.received", `Received production for ${job.orderNo}.`, job.id);
}

async function correctProduction(client: pg.PoolClient, state: AppState, command: Extract<InventoryCommand, { type: "production.correct" }>, nowIso: string, progressContext: ProductionProgressCommandContext): Promise<AppState> {
  if (await replayPosting(client, command.postingKey, command)) return state;
  const original = await movementById(client, command.movementId, true);
  if (original.movement_type !== "production") throw new ApiError(400, "PRODUCTION_MOVEMENT_REQUIRED", "Only a production receipt can be corrected here.");
  if (!original.job_id) throw new ApiError(400, "PRODUCTION_JOB_REQUIRED", "The receipt must refer to a production card.");
  const job=state.jobs.find(row=>row.id===original.job_id);
  if(!job)throw new ApiError(400,"JOB_NOT_FOUND","The production job no longer exists.");
  const item = await requireItem(client, original.item_id, true);
  const corrected = quantityToScaled(item.unit, command.correctedTotalQuantity, "corrected total quantity");
  if(corrected===await jobProductionTotal(client,job.id))return state;
  await reconcileJobProduction(client,job,item,corrected,command.occurredOn??malaysiaDateAt(nowIso),nowIso,command.postingKey,command.reason,hashCanonical(command));
  if (progressContext.commandId) await recordProductionProgressReset(client, { commandId: progressContext.commandId, jobId: job.id, resetAt: nowIso, reason: command.reason });
  const actualQuantityMt=item.unit==="Bags"?scaledToQuantity(item.unit,corrected)*(job?.bagWeightKgSnapshot??item.bag_weight_kg??50)/1000:scaledToQuantity(item.unit,corrected);
  let next={...state,jobs:state.jobs.map(row=>row.id===original.job_id&&row.status==="completed"?{...row,actualQuantityMt,updatedAt:nowIso}:row)};
  next=await reconcileContinuationReservation(client,next,job.id,nowIso);
  return appendEvent(next, nowIso, "production.corrected", `Corrected a production receipt: ${command.reason}`, original.job_id);
}

async function correctJobProductionTotal(client:pg.PoolClient,state:AppState,command:Extract<InventoryCommand,{type:"production.correctJobTotal"}>,nowIso:string,progressContext:ProductionProgressCommandContext):Promise<AppState>{
  if(await replayPosting(client,command.postingKey,command))return state;
  const job=state.jobs.find(row=>row.id===command.jobId);if(!job)throw new ApiError(400,"JOB_NOT_FOUND","The production job no longer exists.");
  if(!job.inventoryItemId)throw new ApiError(400,"JOB_INVENTORY_ITEM_REQUIRED","Link the job to an inventory item before correcting production.");
  const item=await requireItem(client,job.inventoryItemId,true),corrected=quantityToScaled(item.unit,command.correctedTotalQuantity,"corrected total quantity");
  if(corrected===await jobProductionTotal(client,job.id))return state;
  await reconcileJobProduction(client,job,item,corrected,command.occurredOn??malaysiaDateAt(nowIso),nowIso,command.postingKey,command.reason,hashCanonical(command));
  if(progressContext.commandId)await recordProductionProgressReset(client,{commandId:progressContext.commandId,jobId:job.id,resetAt:nowIso,reason:command.reason});
  const actualQuantityMt=item.unit==="Bags"?scaledToQuantity(item.unit,corrected)*(job.bagWeightKgSnapshot??item.bag_weight_kg??50)/1000:scaledToQuantity(item.unit,corrected);
  let next={...state,jobs:state.jobs.map(row=>row.id===job.id&&row.status==="completed"?{...row,actualQuantityMt,updatedAt:nowIso}:row)};
  next=await reconcileContinuationReservation(client,next,job.id,nowIso);
  return appendEvent(next,nowIso,"production.corrected",`Corrected a production receipt: ${command.reason}`,job.id);
}

async function reconcileJobProduction(client:pg.PoolClient,job:Job,item:ItemRow,target:number,occurredOn:string,nowIso:string,postingKey:string,note:string,commandFingerprint?:string):Promise<void>{
  const allocations=getJobSourceAllocations(job);
  const desired=new Map<string|null,number>();let remaining=target;
  for(const allocation of allocations){const planned=!job.sourceAllocations&&job.sourceOrderId===allocation.sourceOrderId?remaining:quantityToScaled(item.unit,allocation.plannedQuantity,"source allocation");const attributed=Math.min(remaining,planned);desired.set(allocation.sourceOrderId,attributed);remaining-=attributed;}
  if(remaining>0)desired.set(null,remaining);
  const currentRows=await client.query<{source_order_id:string|null;total:string}>(`SELECT l.source_order_id,COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::text total
    FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.job_id=$1 GROUP BY l.source_order_id`,[job.id]);
  const current=new Map<string|null,number>(currentRows.rows.map(row=>[row.source_order_id,numeric(row.total)]));
  const keys=[...new Set<string|null>([...allocations.map(row=>row.sourceOrderId),null,...current.keys()])];let movementIndex=0;
  for(const sourceOrderId of keys){const delta=(desired.get(sourceOrderId)??0)-(current.get(sourceOrderId)??0);if(!delta)continue;
    if(delta>0){await insertMovement(client,{itemId:item.id,medication:job.medication??"",fmrOmed:job.fmrOmed??"",movementType:"production",quantityDeltaScaled:delta,occurredOn,recordedAt:nowIso,postingKey:movementIndex?`${postingKey}:${movementIndex}`:postingKey,sourceOrderId,jobId:job.id,note,metadata:{...(commandFingerprint?{commandFingerprint}:{}),allocation:true}});movementIndex++;continue;}
    let toReverse=-delta;
    const originals=await client.query<{id:string;available:string}>(`SELECT original.id,(original.quantity_delta_scaled+COALESCE(sum(correction.quantity_delta_scaled),0))::text available
      FROM inventory_ledger original LEFT JOIN inventory_ledger correction ON correction.reverses_movement_id=original.id
      WHERE original.job_id=$1 AND original.movement_type='production' AND original.source_order_id IS NOT DISTINCT FROM $2
      GROUP BY original.id,original.quantity_delta_scaled,original.recorded_at ORDER BY original.recorded_at DESC,original.id DESC`,[job.id,sourceOrderId]);
    for(const original of originals.rows){const available=numeric(original.available);if(available<=0)continue;const amount=Math.min(toReverse,available);await insertMovement(client,{itemId:item.id,medication:job.medication??"",fmrOmed:job.fmrOmed??"",movementType:"reversal",quantityDeltaScaled:-amount,occurredOn,recordedAt:nowIso,postingKey:movementIndex?`${postingKey}:${movementIndex}`:postingKey,sourceOrderId,jobId:job.id,reversesMovementId:original.id,note,metadata:{...(commandFingerprint?{commandFingerprint}:{}),allocation:true}});movementIndex++;toReverse-=amount;if(!toReverse)break;}
    if(toReverse)throw new ApiError(409,"PRODUCTION_ALLOCATION_INCONSISTENT","Production attribution could not be corrected safely.");
  }
  await recalculateReservations(client,nowIso);
}

async function recordDelivery(client: pg.PoolClient, state: AppState, command: Extract<InventoryCommand, { type: "delivery.record" }>, nowIso: string,
  batch?:{vehicle:string;remarks:string;customer:string;commandFingerprint:string}): Promise<AppState> {
  if (!batch&&await replayPosting(client, command.postingKey, command)) return state;
  if(!batch)await recalculateReservations(client, nowIso);
  const order = await orderById(client, command.sourceOrderId, true);
  if (order.historical_status === "out") throw new ApiError(400, "ORDER_HISTORICALLY_OUT", "This order was already fully delivered before inventory tracking began.");
  const quantity = quantityToScaled(order.unit, command.quantity, "delivery quantity");
  const delivered = await orderDeliveredTotal(client, order.source_order_id);
  if (delivered + quantity > numeric(order.ordered_quantity_scaled)) throw new ApiError(400, "DELIVERY_EXCEEDS_ORDER", "Delivery cannot exceed the order's remaining quantity.");
  const reservation = await client.query<{ quantity_scaled: string }>("SELECT quantity_scaled FROM inventory_reservations WHERE source_order_id=$1 FOR UPDATE", [order.source_order_id]);
  if (numeric(reservation.rows[0]?.quantity_scaled ?? "0") < quantity) throw new ApiError(409, "DELIVERY_NOT_RESERVED", "Not enough stock is reserved for this order.");
  await assertNonnegativeAfter(client, order.item_id, order.medication, order.fmr_omed, -quantity);
  const movement = await insertMovement(client, { itemId: order.item_id, medication: order.medication, fmrOmed: order.fmr_omed,
    movementType: "dispatch", quantityDeltaScaled: -quantity, occurredOn: command.occurredOn ?? malaysiaDateAt(nowIso), recordedAt: nowIso,
    postingKey: command.postingKey, sourceOrderId: order.source_order_id, note: `Delivery for ${order.do_no}.`, metadata: { commandFingerprint: hashCanonical(command),doNo:order.do_no,...batch } });
  await synchronizeDeliveryStatus(client, order.source_order_id, nowIso);
  if(!batch)await recalculateReservations(client, nowIso);
  return appendEvent(state, nowIso, "delivery.recorded", `Recorded delivery for ${order.do_no} (${movement.id}).`);
}

async function reverseDelivery(client: pg.PoolClient, state: AppState, command: Extract<InventoryCommand, { type: "delivery.reverse" }>, nowIso: string): Promise<AppState> {
  if (await replayPosting(client, command.postingKey, command)) return state;
  const original = await movementById(client, command.movementId, true);
  if (original.movement_type !== "dispatch") throw new ApiError(400, "DELIVERY_MOVEMENT_REQUIRED", "Only a delivery movement can be reversed here.");
  const item = await requireItem(client, original.item_id, true);
  const quantity = quantityToScaled(item.unit, command.quantity, "reversal quantity");
  const reversed = await reversedTotal(client, original.id);
  if (quantity > -numeric(original.quantity_delta_scaled) - reversed) throw new ApiError(400, "REVERSAL_EXCEEDS_DELIVERY", "Reversal cannot exceed the remaining delivered quantity.");
  await insertMovement(client, { itemId: original.item_id, medication: original.medication, fmrOmed: original.fmr_omed,
    movementType: "reversal", quantityDeltaScaled: quantity, occurredOn: command.occurredOn ?? malaysiaDateAt(nowIso), recordedAt: nowIso,
    postingKey: command.postingKey, sourceOrderId: original.source_order_id, reversesMovementId: original.id, note: command.reason, metadata: { commandFingerprint: hashCanonical(command) } });
  await synchronizeDeliveryStatus(client, original.source_order_id, nowIso);
  await recalculateReservations(client, nowIso);
  return appendEvent(state, nowIso, "delivery.reversed", `Reversed a delivery: ${command.reason}`);
}

async function updateManualFields(client: pg.PoolClient, state: AppState, command: Extract<InventoryCommand, { type: "data.updateManualFields" }>, nowIso: string): Promise<AppState> {
  const order = await orderById(client, command.sourceOrderId, true);
  if (command.patch.medication !== undefined || command.patch.fmrOmed !== undefined) {
    const postings = await client.query("SELECT 1 FROM inventory_ledger WHERE source_order_id=$1 LIMIT 1", [command.sourceOrderId]);
    if (postings.rowCount) throw new ApiError(409, "ORDER_BUCKET_ALREADY_POSTED", "Medication/FMR cannot change after physical movements have been posted for the order.");
  }
  await client.query(
    `UPDATE inventory_orders SET
       medication=COALESCE($2,medication), fmr_omed=COALESCE($3,fmr_omed), due_date=COALESCE($4::date,due_date),
       manual_medication=manual_medication OR $2 IS NOT NULL, manual_fmr_omed=manual_fmr_omed OR $3 IS NOT NULL,
       manual_due_date=manual_due_date OR $4 IS NOT NULL, needs_review=false, updated_at=$5::timestamptz
     WHERE source_order_id=$1`,
    [command.sourceOrderId, command.patch.medication ?? null, command.patch.fmrOmed ?? null, command.patch.dueDate ?? null, nowIso],
  );
  await recalculateReservations(client, nowIso);
  return appendEvent(state, nowIso, "data.manual-fields.updated", `Updated manual order fields for ${order.do_no}.`);
}

async function commitDraft(client: pg.PoolClient, state: AppState, previewRevision: number, rows: InventoryDraftJob[], carryovers:DraftCarryover[], nowIso: string): Promise<AppState> {
  // WorkspaceStore has already locked and verified expectedRevision. This second token rejects stale preview UI state.
  if (!Number.isSafeInteger(previewRevision) || previewRevision < 0) throw new ApiError(400, "INVALID_DRAFT_REVISION", "Draft revision is invalid.");
  const proposedStarts=[...rows.map(row=>Date.parse(row.notBefore)),...carryovers.flatMap(row=>[Date.parse(row.notBefore),...row.segments.map(segment=>segment.start)])];
  const earliestStart=proposedStarts.length?Math.min(...proposedStarts):Number.POSITIVE_INFINITY;
  if(earliestStart<=Date.parse(nowIso))throw new ApiError(409,"DRAFT_EXPIRED","The planning draft has reached its first proposed start time. Generate it again using current capacity.");
  const requestedByOrder = new Map<string, { requested: number; itemId: string; medication: string; fmrOmed: string }>();
  for (const row of rows) {
    const allocations = row.sourceAllocations ?? (row.sourceOrderId ? [{ sourceOrderId: row.sourceOrderId, plannedQuantity: row.quantity }] : []);
    for (const allocation of allocations) {
      const scaled = quantityToScaled(row.unit, allocation.plannedQuantity, `planned quantity for ${row.orderNo}`);
      const current = requestedByOrder.get(allocation.sourceOrderId);
      if (current && (current.itemId !== row.itemId || bucketIdentity(current.medication, current.fmrOmed) !== bucketIdentity(row.medication, row.fmrOmed))) {
        throw new ApiError(409, "DRAFT_ORDER_CHANGED", "The same order cannot be planned against different products or inventory variants.");
      }
      requestedByOrder.set(allocation.sourceOrderId, {
        requested: (current?.requested ?? 0) + scaled,
        itemId: row.itemId,
        medication: row.medication,
        fmrOmed: row.fmrOmed,
      });
    }
  }
  const lockedOrders = new Map<string, OrderRow>();
  for (const [sourceOrderId, request] of requestedByOrder) {
    const order = await orderById(client, sourceOrderId, true);
    if(order.unconfirmed_bulk)throw new ApiError(409,'PENDING_BULK','Confirm Sales demand in Edit order first.');
    lockedOrders.set(sourceOrderId, order);
    if (order.item_id !== request.itemId || bucketIdentity(order.medication, order.fmr_omed) !== bucketIdentity(request.medication, request.fmrOmed) || order.historical_status !== "pending") {
      throw new ApiError(409, "DRAFT_ORDER_CHANGED", "The order product, variant or production status changed. Refresh the draft.");
    }
    const item = await requireItem(client, order.item_id, false);
    const delivered = await orderDeliveredTotal(client, sourceOrderId);
    const reservedRow = await client.query<{ quantity_scaled: string }>("SELECT quantity_scaled::text FROM inventory_reservations WHERE source_order_id=$1", [sourceOrderId]);
    const reserved = numeric(reservedRow.rows[0]?.quantity_scaled ?? "0");
    const scheduled = (await Promise.all(state.jobs
      .filter(job => jobHasSourceOrder(job, sourceOrderId) && (job.status === "pending" || job.status === "running"))
      .map(async job => Math.max(0, jobAllocationScaled(job, sourceOrderId, item.unit) - await jobSourceProductionTotal(client, job.id, sourceOrderId)))))
      .reduce((total, value) => total + value, 0);
    const available = Math.max(0, numeric(order.ordered_quantity_scaled) - delivered - reserved - scheduled);
    if (request.requested > available) {
      throw new ApiError(409, "DRAFT_ORDER_QUANTITY_CHANGED", `Order ${order.do_no} no longer has that much unplanned quantity. Refresh the draft.`);
    }
  }
  let next = await applyAndPersistDraftCarryovers(client,state,carryovers,nowIso);
  const createdIds: string[] = [];
  const carryIds=new Set(carryovers.map(row=>row.jobId));
  const oldSchedules = new Map(getScheduledJobs(state).filter(job=>!carryIds.has(job.id)).map(job=>[job.id,job]));
  for (let row of rows) {
    const item=await requireItem(client,row.itemId,true);
    if(item.material_code.trim().toUpperCase()!==row.materialCode.trim().toUpperCase()||item.unit!==row.unit||item.bag_weight_kg!==row.bagWeightKg)throw new ApiError(409,"DRAFT_ITEM_CHANGED","The product or bag weight changed. Refresh the draft.");
    const allocationRequests=row.sourceAllocations??(row.sourceOrderId?[{sourceOrderId:row.sourceOrderId,plannedQuantity:row.quantity}]:[]);
    for(const allocation of allocationRequests){
      const order=lockedOrders.get(allocation.sourceOrderId) ?? await orderById(client,allocation.sourceOrderId,true);
      if(order.item_id!==item.id||bucketIdentity(order.medication,order.fmr_omed)!==bucketIdentity(row.medication,row.fmrOmed)||order.historical_status!=="pending")throw new ApiError(409,"DRAFT_ORDER_CHANGED","The order product, variant or production status changed. Refresh the draft.");
      const delivered=await orderDeliveredTotal(client,order.source_order_id);
      if(delivered>=numeric(order.ordered_quantity_scaled))throw new ApiError(409,"ORDER_ALREADY_DELIVERED","This order has already been collected.");
    }
    if(row.date<malaysiaDateAt(nowIso))throw new ApiError(409,"DRAFT_DATE_PASSED","Draft production cannot be scheduled on a past date.");
    const quantityMt = row.unit === "Bags" ? row.quantity * (row.bagWeightKg ?? 0) / 1_000 : row.quantity;
    if (row.unit === "Bags" && !row.bagWeightKg) throw new ApiError(400, "BAG_WEIGHT_REQUIRED", `Bag weight is required for ${row.materialCode}.`);
    next = createJob(next, {
      date: row.date, lineId: row.lineId, orderNo: row.orderNo, productCode: row.materialCode,
      description: row.description, bin: row.bin, mode: row.unit === "Bags" ? "bags" : "bulk",
      bagCount: row.unit === "Bags" ? row.quantity : null, quantityMt, remarks: row.remarks,
      inventoryItemId: row.itemId, medication: row.medication, fmrOmed: row.fmrOmed,
      productionPurpose: row.productionPurpose, ...(row.bagWeightKg ? { bagWeightKgSnapshot: row.bagWeightKg } : {}), notBefore: row.notBefore,
    });
    const created = next.jobs.at(-1);
    if (created) {
      createdIds.push(created.id);
      next = { ...next, jobs: next.jobs.map(job => job.id === created.id ? { ...job, calendarManagedRelease: true } : job) };
    }
    if (created && allocationRequests.length) {
      const source = await client.query<{ id:string; latest_version:number; fields:SourceOrderFields;actual_mt:number|null;actual_bags:number|null }>(`SELECT o.id,o.latest_version,v.fields,(o.order_context->>'actualMt')::float8 actual_mt,(o.order_context->>'actualBags')::float8 actual_bags FROM source_orders o
        JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version WHERE o.workspace_id=1 AND o.id=ANY($1::text[])`,[allocationRequests.map(allocation=>allocation.sourceOrderId)]);
      if(source.rows.length!==allocationRequests.length)throw new ApiError(400,"SOURCE_NOT_FOUND","A source order no longer exists.");
      const sources=new Map(source.rows.map(value=>[value.id,value]));
      const allocations=allocationRequests.map(allocation=>{const value=sources.get(allocation.sourceOrderId)!;const fields=value.fields;return{sourceOrderId:value.id,sourceOrderVersion:value.latest_version,plannedQuantity:allocation.plannedQuantity,sourceSnapshot:{...(value.actual_bags!=null?{actualBags:value.actual_bags}:{}),...(value.actual_mt!=null?{actualMt:value.actual_mt}:{}),doNo:fields.doNo,materialCode:fields.materialCode,description:fields.description,quantity:fields.quantity,unit:fields.unit,deliveryDate:fields.deliveryDate,soldToParty:fields.soldToParty,shipToParty:fields.shipToParty}};});
      next = { ...next, jobs: next.jobs.map(job => job.id === created.id ? row.sourceAllocations ? { ...job, sourceAllocations:allocations,createdAt:nowIso,updatedAt:nowIso } : { ...job,sourceOrderId:allocations[0].sourceOrderId,sourceOrderVersion:allocations[0].sourceOrderVersion,sourceSnapshot:allocations[0].sourceSnapshot,createdAt:nowIso,updatedAt:nowIso } : job) };
    }
  }
  next=resequenceCommittedDraftJobs(next,createdIds,carryovers,nowIso);
  const schedules = new Map(getScheduledJobs(next).map(job => [job.id, job]));
  for(const [id,old] of oldSchedules){const current=schedules.get(id);if(current?.plannedStart!==old.plannedStart||current?.plannedEnd!==old.plannedEnd)throw new ApiError(409,"DRAFT_EXISTING_PLAN_CHANGED","The draft would change an existing card. Append it after the existing plan.");}
  assertFinalReschedulePlacements(next,carryovers);
  for (const id of createdIds) {
    const scheduled = schedules.get(id);
    if (!scheduled || scheduled.plannedStart === null || scheduled.overflow) {
      throw new ApiError(409, "DRAFT_CAPACITY_CHANGED", "An edited draft job no longer fits the selected line and day. Adjust the draft and try again.");
    }
  }
  return appendEvent(next, nowIso, "planning.draft.committed", `Committed ${rows.length} inventory draft job${rows.length === 1 ? "" : "s"} and ${carryovers.length} carryover${carryovers.length === 1 ? "" : "s"}.`);
}

function resequenceCommittedDraftJobs(state:AppState,createdIds:string[],carryovers:DraftCarryover[],nowIso:string):AppState{
  const mutableIds=new Set([...createdIds,...carryovers.filter(row=>row.kind==='reschedule').map(row=>row.jobId)]);
  if(!mutableIds.size)return state;
  const stableRank=new Map(state.jobs.map((job,index)=>[job.id,index]));
  const groups=new Map<string,Job[]>();
  for(const job of state.jobs){
    if(!mutableIds.has(job.id))continue;
    const key=`${job.date}\u0000${job.lineId}`,values=groups.get(key)??[];values.push(job);groups.set(key,values);
  }
  const sequences=new Map<string,number>();
  for(const [key,jobs] of groups){
    const [date,lineId]=key.split('\u0000');
    const untouchedMax=state.jobs.filter(job=>!mutableIds.has(job.id)&&job.date===date&&job.lineId===lineId).reduce((max,job)=>Math.max(max,job.sequence),-1);
    jobs.sort((a,b)=>Date.parse(a.notBefore??'1970-01-01T00:00:00Z')-Date.parse(b.notBefore??'1970-01-01T00:00:00Z')||(stableRank.get(a.id)??0)-(stableRank.get(b.id)??0));
    jobs.forEach((job,index)=>sequences.set(job.id,untouchedMax+index+1));
  }
  return{...state,jobs:state.jobs.map(job=>{const sequence=sequences.get(job.id);return sequence===undefined?job:{...job,sequence,updatedAt:nowIso};})};
}

export async function getInventorySnapshot(pool: pg.Pool): Promise<InventorySnapshot> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const revision = await workspaceRevision(client);
    const countDates = await getInventoryFreshnessFromClient(client);
    const items = await allItems(client);
    const balances = await physicalBalances(client);
    const reservations = await reservationBalances(client);
    const result: InventoryItemSnapshot[] = items.map(item => {
      const keys = new Set([...balances.filter(row => row.item_id === item.id).map(row => bucketIdentity(row.medication, row.fmr_omed)), ...reservations.filter(row => row.item_id === item.id).map(row => bucketIdentity(row.medication, row.fmr_omed))]);
      const buckets: InventoryBucketSnapshot[] = [...keys].map(key => {
        const physical = balances.find(row => row.item_id === item.id && bucketIdentity(row.medication, row.fmr_omed) === key);
        const reserved = reservations.find(row => row.item_id === item.id && bucketIdentity(row.medication, row.fmr_omed) === key);
        const onHandScaled = numeric(physical?.quantity_scaled ?? "0"); const reservedScaled = numeric(reserved?.quantity_scaled ?? "0");
        const [medication, fmrOmed] = key.split("\u0000");
        return { medication, fmrOmed, onHand: scaledToQuantity(item.unit, onHandScaled), reserved: scaledToQuantity(item.unit, reservedScaled), available: scaledToQuantity(item.unit, onHandScaled - reservedScaled) };
      }).sort((a, b) => `${a.medication}\0${a.fmrOmed}`.localeCompare(`${b.medication}\0${b.fmrOmed}`));
      return { ...itemView(item), buckets, totalOnHand: sum(buckets.map(row => row.onHand)), totalReserved: sum(buckets.map(row => row.reserved)), totalAvailable: sum(buckets.map(row => row.available)) };
    });
    const receipts=await client.query<{job_id:string;total:string;unit:InventoryUnit}>(`
      SELECT l.job_id,sum(l.quantity_delta_scaled)::text total,i.unit FROM inventory_ledger l
      JOIN inventory_items i ON i.id=l.item_id JOIN jobs j ON j.id=l.job_id
      LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id
      WHERE l.workspace_id=1 AND j.status IN ('pending','running') AND
        (l.movement_type='production' OR (l.movement_type='reversal' AND original.movement_type='production'))
      GROUP BY l.job_id,i.unit`);
    const postedByJob=Object.fromEntries(receipts.rows.map(r=>[r.job_id,scaledToQuantity(r.unit,numeric(r.total))]));
    await client.query("COMMIT");
    return { revision, postedByJob, asOfDate: malaysiaDateAt(new Date().toISOString()), baselineDate: countDates.baselineDate,
      lastCountDate: countDates.lastCountDate, items: result };
  } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
  finally { client.release(); }
}

export async function getInventoryFreshnessFromClient(client: pg.PoolClient): Promise<{
  baselineDate: string | null;
  lastCountDate: string | null;
}> {
  const result = await client.query<{ baseline_date: string | null; last_count_date: string | null }>(
    `SELECT min(as_of_date) FILTER (WHERE included_baseline)::text AS baseline_date,
       GREATEST(max(as_of_date),(SELECT max(occurred_on) FROM inventory_ledger WHERE metadata->>'physicalCount'='true'))::text AS last_count_date
       FROM inventory_imports
      WHERE workspace_id=1 AND (included_baseline OR id IN (SELECT import_id FROM inventory_baseline_reports))`,
  );
  return {
    baselineDate: result.rows[0]?.baseline_date ?? null,
    lastCountDate: result.rows[0]?.last_count_date ?? null,
  };
}

/** Narrow snapshot for finding linked cards and explaining the current reserved balance. */
export async function getOrderIndex(pool: pg.Pool) {
  const client=await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const revision=await workspaceRevision(client);
    const {rows}=await client.query<{
      id:string; do_no:string; customer:string; sold:string; issue:string; item_id:string;
      medication:string; fmr_omed:string; unit:InventoryOrderProgress["unit"]; reserved:string; quantity:string; original_do:string|null;
    }>(`SELECT o.id,o.do_no,v.fields->>'shipToParty' AS customer,v.fields->>'soldToParty' AS sold,
        COALESCE(o.order_context->>'actualBags',o.order_context->>'actualMt',v.fields->>'quantity') AS quantity,o.order_context->>'originalDo' AS original_do,
        io.due_date::text AS issue,io.item_id,i.unit,COALESCE(r.medication,io.medication) AS medication,
        COALESCE(r.fmr_omed,io.fmr_omed) AS fmr_omed,COALESCE(r.quantity_scaled,0)::text AS reserved
      FROM inventory_orders io JOIN source_orders o ON o.id=io.source_order_id
      JOIN inventory_items i ON i.id=io.item_id
      JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version
      LEFT JOIN inventory_reservations r ON r.source_order_id=o.id AND r.item_id=io.item_id
      WHERE o.workspace_id=1 ORDER BY io.due_date,o.do_no,o.id`);
    await client.query("COMMIT");
    return {revision,orders:rows.map(r=>({
      id:r.id,doNo:r.do_no,originalDo:r.original_do,quantity:Number(r.quantity),shipToParty:r.customer||'',soldToParty:r.sold||'',deliveryDate:r.issue,
      itemId:r.item_id,unit:r.unit,medication:r.medication,fmrOmed:r.fmr_omed,reserved:scaledToQuantity(r.unit,numeric(r.reserved)),
    }))};
  } catch(e) {
    await client.query("ROLLBACK").catch(()=>undefined);
    throw e;
  } finally {client.release();}
}

export async function getOrderProgress(pool: pg.Pool, state: AppState): Promise<InventoryOrderProgressSnapshot> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const snapshot=await orderProgressInTransaction(client,state);
    await client.query("COMMIT");
    return snapshot;
  } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
  finally { client.release(); }
}

export async function orderProgressInTransaction(client:pg.PoolClient,state:AppState){
    const revision = await workspaceRevision(client); const rows = await allOrders(client);
    const persistedJobs=await client.query<{payload:Job}>("SELECT payload FROM jobs WHERE workspace_id=1 ORDER BY ordinal");
    state={...state,jobs:persistedJobs.rows.map(row=>row.payload)};
    const reservations = await client.query<{ source_order_id: string; quantity_scaled: string }>("SELECT source_order_id, quantity_scaled FROM inventory_reservations");
    const movementTotals = await movementTotalsByOrder(client);
    const items = new Map((await allItems(client)).map(row => [row.id, row]));
    const orders: InventoryOrderProgress[] = [];
    for (const row of rows) {
      const item = items.get(row.item_id)!; const ordered = numeric(row.ordered_quantity_scaled);
      const delivered = row.historical_status === "out" ? ordered : movementTotals.get(row.source_order_id)?.delivered ?? 0;
      const produced = movementTotals.get(row.source_order_id)?.produced ?? 0;
      const reserved = numeric(reservations.rows.find(value => value.source_order_id === row.source_order_id)?.quantity_scaled ?? "0");
      const scheduled = (await Promise.all(state.jobs.filter(job => jobHasSourceOrder(job,row.source_order_id) && (job.status === "pending" || job.status === "running")).map(async job => Math.max(0, jobAllocationScaled(job,row.source_order_id,item.unit) - await jobSourceProductionTotal(client, job.id,row.source_order_id))))).reduce((a,b)=>a+b,0);
      const need = row.historical_status === "done" ? 0 : orderNeedScaled(ordered, delivered, reserved);
      const netToPlan = Math.max(0, need - Math.max(0, scheduled));
      const needsReview = (row.unconfirmed_bulk===true && row.historical_status==="pending") || row.needs_review || row.planning_control === "review" || (row.historical_status === "done" && reserved < Math.max(0, ordered-delivered));
      orders.push({ sourceOrderId: row.source_order_id, itemId: row.item_id, doNo: row.do_no, materialCode: row.material_code,
        version:row.latest_version,customer:row.customer,soldTo:row.sold,...(row.sap_presence?{sapPresence:row.sap_presence}:{}),bagWeightKg:item.bag_weight_kg,
        description: row.description, dueDate: dbDate(row.due_date), unit: row.unit, medication: row.medication, fmrOmed: row.fmr_omed,
        ordered: scaledToQuantity(row.unit, ordered), produced: scaledToQuantity(row.unit, produced), delivered: scaledToQuantity(row.unit, delivered),
        reserved: scaledToQuantity(row.unit, reserved), orderNeed: scaledToQuantity(row.unit, need), scheduledUnreceived: scaledToQuantity(row.unit, Math.max(0, scheduled)),
        netToPlan: scaledToQuantity(row.unit, netToPlan), historicalStatus: row.historical_status,
        needsReview, planningEligible: Boolean(!row.unconfirmed_bulk && row.admission_batch_id && row.historical_status === "pending" && row.planning_control === "active" && !needsReview && netToPlan > 0),
        manualNotes: row.manual_notes,useExistingStock:row.use_existing_stock,
        planningControl: row.planning_control, ...(row.planning_control_reason ? { planningControlReason: row.planning_control_reason } : {}) });
    }
    return { revision, asOfDate: malaysiaDateAt(new Date().toISOString()), orders };
}

export async function buildPlanningDemand(client: pg.PoolClient, state: AppState, request: InventoryDraftRequest, nowIso: string): Promise<InventoryPlanningDemandRow[]> {
  const baseline=await client.query("SELECT 1 FROM inventory_imports WHERE workspace_id=1 AND included_baseline LIMIT 1");
  if(!baseline.rowCount)throw new ApiError(409,'STOCK_BASELINE_REQUIRED','Import a stock baseline before generating production planning.');
  const rows = await allOrders(client); const items = new Map((await allItems(client)).map(row => [row.id, row]));
  const balances = await physicalBalances(client); const reservationRows = await client.query<{ source_order_id: string; quantity_scaled: string }>("SELECT source_order_id, quantity_scaled FROM inventory_reservations");
  const postedRows = await client.query<{ job_id:string; total:string }>(`SELECT l.job_id,COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::text total
    FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.job_id IS NOT NULL GROUP BY l.job_id`);
  const postedByJob=new Map(postedRows.rows.map(row=>[row.job_id,numeric(row.total)]));
  const movementTotals=await movementTotalsByOrder(client);const deliveredByOrder=new Map<string,number>();for(const order of rows)deliveredByOrder.set(order.source_order_id,order.historical_status==="out"?numeric(order.ordered_quantity_scaled):movementTotals.get(order.source_order_id)?.delivered??0);
  const selected = request.sourceOrderIds ? new Set(request.sourceOrderIds) : null;
  const issueDates = request.issueDates ? new Set(request.issueDates) : null;
  const result: InventoryPlanningDemandRow[] = [];
  const details:Array<{order:OrderRow;item:ItemRow;core:number;scheduled:number}>=[],coreByItem=new Map<string,number>();
  for(const order of rows){
    const issueDate=dbDate(order.due_date);
    if(order.unconfirmed_bulk||!order.admission_batch_id||order.historical_status!=="pending"||order.planning_control!=="active"||order.needs_review||(selected?!selected.has(order.source_order_id):issueDates?!issueDates.has(issueDate):issueDate>(request.demandThrough??request.toDate)))continue;
    const item=items.get(order.item_id)!;if(item.unit==="Bags"&&!item.bag_weight_kg)continue;
    const ordered=numeric(order.ordered_quantity_scaled),delivered=deliveredByOrder.get(order.source_order_id)??0;
    const reserved=numeric(reservationRows.rows.find(row=>row.source_order_id===order.source_order_id)?.quantity_scaled??"0");
    const core=orderNeedScaled(ordered,delivered,reserved);if(!core)continue;
    const scheduled=(await Promise.all(state.jobs.filter(job=>jobHasSourceOrder(job,order.source_order_id)&&(job.status==="pending"||job.status==="running")).map(async job=>Math.max(0,jobAllocationScaled(job,order.source_order_id,item.unit)-await jobSourceProductionTotal(client,job.id,order.source_order_id))))).reduce((total,value)=>total+value,0);
    const cohort=bucketKey(item.id,order.medication,order.fmr_omed);
    details.push({order,item,core,scheduled});coreByItem.set(cohort,(coreByItem.get(cohort)??0)+core);
  }
  if(selected){
    const eligible=new Set(details.filter(detail=>detail.core-detail.scheduled>0&&(!issueDates||issueDates.has(dbDate(detail.order.due_date)))).map(detail=>detail.order.source_order_id));
    const stale=request.sourceOrderIds!.filter(id=>!eligible.has(id));
    if(stale.length)throw new ApiError(409,"STALE_ORDER_SELECTION","One or more selected orders are no longer eligible for planning. Refresh the order list and try again.");
  }
  const extraOwner=new Set<string>();
  for(const detail of details){
    const cohort=bucketKey(detail.item.id,detail.order.medication,detail.order.fmr_omed);
    const ownsExtra=!extraOwner.has(cohort);if(ownsExtra)extraOwner.add(cohort);
    const extra=ownsExtra?extraQuantityScaled(detail.item.unit,coreByItem.get(cohort)??0,itemExtra(detail.item)):0;
    const orderDemand=Math.max(0,detail.core-detail.scheduled);
    const demand=Math.max(0,detail.core+extra-detail.scheduled);if(!demand)continue;
    const order=detail.order,item=detail.item;
    result.push({key:`order:${order.source_order_id}`,itemId:order.item_id,materialCode:order.material_code,description:order.description,
      unit:order.unit,bagWeightKg:item.bag_weight_kg,strategy:item.strategy??"mto",purpose:"mto",sourceOrderId:order.source_order_id,
      orderNo:order.do_no,dueDate:dbDate(order.due_date),priorityDate:dbDate(order.admission_target_date!),priorityOrdinal:order.admission_priority_ordinal!,notBefore:scheduleFloor(state.settings,request.fromDate,nowIso),sourceAllocationQuantity:scaledToQuantity(order.unit,orderDemand),quantity:scaledToQuantity(order.unit,demand),medication:order.medication,fmrOmed:order.fmr_omed});
  }
  if(request.includeStockReplenishment!==false)for(const item of items.values()){
    if(item.strategy!=="mts"||item.needs_review||!item.target_quantity_scaled||(item.unit==="Bags"&&!item.bag_weight_kg))continue;
    const physical=balances.filter(row=>row.item_id===item.id&&!row.medication&&!row.fmr_omed).reduce((total,row)=>total+numeric(row.quantity_scaled),0);
    const itemOrderIds=new Set(rows.filter(order=>order.item_id===item.id&&!order.medication&&!order.fmr_omed).map(order=>order.source_order_id));
    const reserved=reservationRows.rows.filter(row=>itemOrderIds.has(row.source_order_id)).reduce((total,row)=>total+numeric(row.quantity_scaled),0);
    const relevantOrders=new Set(details.filter(detail=>detail.item.id===item.id&&!detail.order.medication&&!detail.order.fmr_omed).map(detail=>detail.order.source_order_id));
    const scheduledAll=state.jobs.filter(job=>job.inventoryItemId===item.id&&!job.medication&&!job.fmrOmed&&(job.status==="pending"||job.status==="running")&&job.date<=request.toDate&&(!getJobSourceAllocations(job).length||getJobSourceAllocations(job).some(allocation=>relevantOrders.has(allocation.sourceOrderId))))
      .reduce((total,job)=>total+Math.max(0,jobScaled(job,item.unit)-(postedByJob.get(job.id)??0)),0);
    const newMto=result.filter(row=>row.itemId===item.id&&!row.medication&&!row.fmrOmed&&row.purpose==="mto").reduce((total,row)=>total+quantityToScaled(item.unit,row.quantity),0);
    const projectedFree=Math.max(0,(physical-reserved)+scheduledAll+newMto-(coreByItem.get(bucketKey(item.id,"",""))??0));
    const need=Math.max(0,numeric(item.target_quantity_scaled)-projectedFree);if(!need)continue;
    result.push({key:`mts:${item.id}`,itemId:item.id,materialCode:item.material_code,description:item.description,unit:item.unit,bagWeightKg:item.bag_weight_kg,
      strategy:"mts",purpose:"mts",sourceOrderId:null,orderNo:null,dueDate:request.toDate,notBefore:scheduleFloor(state.settings,request.fromDate,nowIso),quantity:scaledToQuantity(item.unit,need),medication:"",fmrOmed:""});
  }
  return result;
}

export async function collectionReport(pool:pg.Pool,from:string,to:string):Promise<import('../src/domain/inventoryTypes').CollectionEntry[]>{
  const result=await pool.query(`SELECT l.id,l.occurred_on::text date,
    COALESCE(l.metadata->>'customer',NULLIF(v.fields->>'shipToParty',''),v.fields->>'soldToParty','') customer,
    COALESCE(l.metadata->>'doNo',o.do_no) AS "doNo",
    COALESCE(l.metadata->'snapshot'->>'description',i.description) product,
    COALESCE(l.metadata->'snapshot'->>'materialCode',i.material_code) material,i.unit,
    COALESCE(l.metadata->>'vehicle','') vehicle,COALESCE(l.metadata->>'remarks','') remarks,
    -l.quantity_delta_scaled quantity,
    COALESCE((SELECT sum(r.quantity_delta_scaled) FROM inventory_ledger r WHERE r.reverses_movement_id=l.id),0) reversed
    FROM inventory_ledger l JOIN inventory_items i ON i.id=l.item_id JOIN source_orders o ON o.id=l.source_order_id
    JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version
    WHERE l.workspace_id=1 AND l.movement_type='dispatch' AND l.occurred_on BETWEEN $1::date AND $2::date
    ORDER BY l.occurred_on DESC,l.recorded_at DESC,o.do_no,l.id`,[from,to]);
  return result.rows.map(row=>({...row,quantity:scaledToQuantity(row.unit,numeric(row.quantity)),reversed:scaledToQuantity(row.unit,numeric(row.reversed))}));
}

export async function listLedger(pool: pg.Pool, limit = 500, itemId?: string): Promise<InventoryLedgerEntry[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2_000) throw new ApiError(400, "INVALID_LIMIT", "limit must be between 1 and 2000.");
  const result = await pool.query<any>(
    `SELECT l.*, i.unit FROM inventory_ledger l JOIN inventory_items i ON i.id=l.item_id
      WHERE l.workspace_id=1 AND ($2::text IS NULL OR l.item_id=$2)
      ORDER BY l.occurred_on DESC,l.recorded_at DESC,l.id DESC LIMIT $1`, [limit, itemId ?? null]);
  return result.rows.map(row => ledgerView(row));
}

export async function listDailyStock(pool: pg.Pool, date?:string): Promise<InventoryDailyStockRow[]> {
  const result = await pool.query<any>(
    `WITH daily AS (
       SELECT occurred_on,item_id,medication,fmr_omed,
         sum(quantity_delta_scaled) delta,
         sum(quantity_delta_scaled) FILTER (WHERE movement_type='production') production,
         sum(quantity_delta_scaled) FILTER (WHERE movement_type='received') received,
         sum(quantity_delta_scaled) FILTER (WHERE movement_type='return') sales_return,
         -sum(quantity_delta_scaled) FILTER (WHERE movement_type='rework') rework,
         -sum(quantity_delta_scaled) FILTER (WHERE movement_type='dispatch') dispatch,
         sum(quantity_delta_scaled) FILTER (WHERE movement_type IN ('adjustment','reversal')) adjustment
       FROM inventory_ledger WHERE workspace_id=1 GROUP BY occurred_on,item_id,medication,fmr_omed
     ), buckets AS (SELECT id item_id,''::text medication,''::text fmr_omed FROM inventory_items UNION SELECT item_id,medication,fmr_omed FROM inventory_ledger),
     dates AS (SELECT $1::date occurred_on WHERE $1::date IS NOT NULL UNION SELECT DISTINCT occurred_on FROM daily WHERE $1::date IS NULL),
     reported AS (SELECT b.*,im.as_of_date FROM inventory_baseline_reports b JOIN inventory_imports im ON im.id=b.import_id WHERE im.included_baseline)
     SELECT dates.occurred_on,b.*,i.material_code,i.unit,
       COALESCE(r.opening_scaled,(SELECT COALESCE(sum(quantity_delta_scaled),0) FROM inventory_ledger l WHERE l.item_id=b.item_id AND l.medication=b.medication AND l.fmr_omed=b.fmr_omed AND l.occurred_on<dates.occurred_on)) opening,
       COALESCE(r.production_scaled,d.production,0) production,COALESCE(r.received_scaled,d.received,0) received,
       COALESCE(r.sales_return_scaled,d.sales_return,0) sales_return,COALESCE(r.rework_scaled,d.rework,0) rework,
       COALESCE(r.issue_scaled,d.dispatch,0) dispatch,COALESCE(d.adjustment,0) adjustment,
       (SELECT COALESCE(sum(quantity_delta_scaled),0) FROM inventory_ledger l WHERE l.item_id=b.item_id AND l.medication=b.medication AND l.fmr_omed=b.fmr_omed AND l.occurred_on<=dates.occurred_on) closing
     FROM dates CROSS JOIN buckets b JOIN inventory_items i ON i.id=b.item_id
     LEFT JOIN daily d ON d.occurred_on=dates.occurred_on AND d.item_id=b.item_id AND d.medication=b.medication AND d.fmr_omed=b.fmr_omed
     LEFT JOIN reported r ON r.as_of_date=dates.occurred_on AND r.item_id=b.item_id AND r.medication=b.medication AND r.fmr_omed=b.fmr_omed
     ORDER BY dates.occurred_on DESC,i.material_code,b.medication,b.fmr_omed`,[date??null]);
  return result.rows.map((row: any) => ({ date: dbDate(row.occurred_on), itemId: row.item_id, materialCode: row.material_code, unit: row.unit,
    medication: row.medication, fmrOmed: row.fmr_omed, opening: scaledToQuantity(row.unit, numeric(row.opening)),
    production: scaledToQuantity(row.unit, numeric(row.production ?? 0)), received: scaledToQuantity(row.unit, numeric(row.received ?? 0)),
    salesReturn: scaledToQuantity(row.unit, numeric(row.sales_return ?? 0)), rework: scaledToQuantity(row.unit, numeric(row.rework ?? 0)),
    dispatch: scaledToQuantity(row.unit, numeric(row.dispatch ?? 0)), adjustment: scaledToQuantity(row.unit, numeric(row.adjustment ?? 0)), closing: scaledToQuantity(row.unit, numeric(row.closing)) }));
}

export async function listOrderJournal(pool: pg.Pool, sourceOrderId?:string): Promise<InventoryOrderJournalRow[]> {
  const result = await pool.query<any>(
    `SELECT l.*,i.unit,o.do_no,i.material_code,original.movement_type original_type FROM inventory_ledger l JOIN inventory_items i ON i.id=l.item_id
       JOIN source_orders o ON o.id=l.source_order_id LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id
       WHERE l.workspace_id=1 AND l.source_order_id IS NOT NULL AND ($1::text IS NULL OR l.source_order_id=$1)
       ORDER BY l.occurred_on DESC,l.recorded_at DESC,l.id DESC LIMIT 2000`,[sourceOrderId??null]);
  const movements: InventoryOrderJournalRow[] = result.rows.map((row: any) => ({ sourceOrderId: row.source_order_id, doNo: row.do_no, materialCode: row.material_code,
    eventType: row.movement_type === "dispatch" ? "delivery" : row.movement_type === "reversal" ? row.original_type==="production"?"production-corrected":"delivery-reversed" : "production",
    quantity: scaledToQuantity(row.unit, row.movement_type==="reversal"&&row.original_type==="production"?numeric(row.quantity_delta_scaled):Math.abs(numeric(row.quantity_delta_scaled))), unit: row.unit, occurredOn: dbDate(row.occurred_on),
    referenceId: row.id, note: row.note }));
  const reservations = await pool.query<any>(`SELECT r.*,o.do_no,i.material_code,i.unit FROM inventory_reservations r
    JOIN source_orders o ON o.id=r.source_order_id JOIN inventory_items i ON i.id=r.item_id WHERE r.quantity_scaled>0`);
  return [...movements, ...reservations.rows.map((row: any): InventoryOrderJournalRow => ({ sourceOrderId: row.source_order_id,
    doNo: row.do_no, materialCode: row.material_code, eventType: "reserved", quantity: scaledToQuantity(row.unit, numeric(row.quantity_scaled)),
    unit: row.unit, occurredOn: new Date(row.updated_at).toISOString().slice(0,10), referenceId: `reservation:${row.source_order_id}`, note: null }))]
    .sort((a,b)=>b.occurredOn.localeCompare(a.occurredOn)||b.referenceId.localeCompare(a.referenceId));
}

// Apply corrections at the original posting, then consume linked output in posting order.
// A pickup from opening stock cannot consume a receipt that has not happened yet.
async function reservationClaims(client: pg.PoolClient) {
  const rows = await client.query<{source_order_id:string;movement_type:string;delta:string}>(`
    SELECT m.source_order_id, m.movement_type,
           (m.quantity_delta_scaled + COALESCE(sum(r.quantity_delta_scaled),0))::text AS delta
      FROM inventory_ledger m
      LEFT JOIN inventory_ledger r ON r.reverses_movement_id=m.id AND r.movement_type='reversal'
     WHERE m.source_order_id IS NOT NULL AND m.movement_type IN ('production','dispatch')
     GROUP BY m.id
     ORDER BY m.recorded_at, m.movement_type='dispatch', m.id`);
  const claims = new Map<string,{delivered:number;uncollected:number}>();
  for (const row of rows.rows) {
    const claim = claims.get(row.source_order_id) ?? {delivered:0,uncollected:0};
    const delta = numeric(row.delta);
    if (row.movement_type === 'dispatch') claim.delivered -= delta;
    claim.uncollected = Math.max(0,claim.uncollected + delta);
    claims.set(row.source_order_id,claim);
  }
  return claims;
}

export async function recalculateReservations(client: pg.PoolClient, nowIso: string): Promise<boolean> {
  const balances = await physicalBalances(client);
  const orders = await allOrders(client);
  const claims = await reservationClaims(client);
  const available = new Map(balances.map(row => [bucketKey(row.item_id, row.medication, row.fmr_omed), Math.max(0, numeric(row.quantity_scaled))]));
  const allocations = new Map<string, number>();
  const sorted = [...orders].sort((a, b) => statusPriority(a.historical_status) - statusPriority(b.historical_status)
    || dbDate(a.admission_target_date??a.due_date).localeCompare(dbDate(b.admission_target_date??b.due_date))
    || (a.admission_priority_ordinal??Number.MAX_SAFE_INTEGER)-(b.admission_priority_ordinal??Number.MAX_SAFE_INTEGER)
    || dbDate(a.due_date).localeCompare(dbDate(b.due_date)) || a.source_order_id.localeCompare(b.source_order_id));
  const reserve = (order:OrderRow, ownOnly:boolean) => {
    if (!order.admission_batch_id || !['active','hold'].includes(order.planning_control) || order.historical_status === 'out') return;
    const id = order.source_order_id;
    const claim = claims.get(id);
    const held = allocations.get(id) ?? 0;
    const outstanding = Math.max(0, numeric(order.ordered_quantity_scaled) - (claim?.delivered ?? 0) - held);
    const key = bucketKey(order.item_id, order.medication, order.fmr_omed);
    const balance = available.get(key) ?? 0;
    const amount = Math.min(outstanding, balance, ownOnly ? claim?.uncollected ?? 0 : outstanding);
    if (amount === 0) return;
    allocations.set(id, held + amount);
    available.set(key, balance - amount);
  };
  // Protect each order's attributed receipts before sharing any stock. Preserve
  // the dedicated-only priority if a physical count leaves a shortage.
  for (const order of sorted) if (!order.use_existing_stock) reserve(order,true);
  for (const order of sorted) if (order.use_existing_stock) reserve(order,true);
  for (const order of sorted) if (order.use_existing_stock) reserve(order,false);

  const removed = await client.query("DELETE FROM inventory_reservations WHERE source_order_id NOT IN (SELECT source_order_id FROM inventory_orders)");
  let changed = (removed.rowCount ?? 0) > 0;
  for (let offset=0;offset<orders.length;offset+=1000) {
    const rows=orders.slice(offset,offset+1000).map(order=>({source_order_id:order.source_order_id,item_id:order.item_id,medication:order.medication,fmr_omed:order.fmr_omed,quantity_scaled:allocations.get(order.source_order_id)??0,updated_at:nowIso}));
    const result = await client.query(`INSERT INTO inventory_reservations(source_order_id,item_id,medication,fmr_omed,quantity_scaled,updated_at)
      SELECT source_order_id,item_id,medication,fmr_omed,quantity_scaled,updated_at::timestamptz FROM jsonb_to_recordset($1::jsonb)
        x(source_order_id text,item_id text,medication text,fmr_omed text,quantity_scaled bigint,updated_at text)
      ON CONFLICT(source_order_id) DO UPDATE SET item_id=EXCLUDED.item_id,medication=EXCLUDED.medication,fmr_omed=EXCLUDED.fmr_omed,quantity_scaled=EXCLUDED.quantity_scaled,updated_at=EXCLUDED.updated_at
      WHERE (inventory_reservations.item_id, inventory_reservations.medication, inventory_reservations.fmr_omed, inventory_reservations.quantity_scaled)
        IS DISTINCT FROM (EXCLUDED.item_id, EXCLUDED.medication, EXCLUDED.fmr_omed, EXCLUDED.quantity_scaled)`,[JSON.stringify(rows)]);
    if (result.rowCount) changed = true;
  }
  return changed;
}

export async function upsertWorkbookItem(client: pg.PoolClient, state: AppState, row: InventoryWorkbookInput["items"][number], nowIso: string, configure: boolean, preserveExistingPolicy = false): Promise<ItemRow> {
  const current = await findItemByMaterial(client, row.materialCode, true);
  if (current && current.unit !== row.unit) throw new ApiError(409, "INVENTORY_UNIT_CONFLICT", `${row.materialCode} is already configured as ${current.unit}.`);
  const catalogId = state.catalog.find(product => product.code.trim().toLocaleUpperCase("en-US") === row.materialCode.trim().toLocaleUpperCase("en-US"))?.id ?? current?.catalog_id ?? null;
  const id = current?.id ?? stableItemId(row.materialCode);
  if (configure && preserveExistingPolicy && current) {
    const target=row.targetQuantity===0?null:quantityToScaled(row.unit,row.targetQuantity,`${row.materialCode} target quantity`);
    await client.query(`UPDATE inventory_items SET catalog_id=COALESCE($2,catalog_id),description=$3,bag_weight_kg=COALESCE(bag_weight_kg,$4),target_quantity_scaled=CASE WHEN strategy IS NULL THEN $6 ELSE target_quantity_scaled END,needs_review=CASE WHEN strategy IS NULL THEN $7 ELSE needs_review END,strategy=COALESCE(strategy,$5),updated_at=$8::timestamptz WHERE id=$1`,[id,catalogId,row.description,row.bagWeightKg,row.strategy,target,row.needsReview,nowIso]);
    return requireItem(client,id,false);
  }
  if (!configure) {
    if (current) {
      await client.query("UPDATE inventory_items SET catalog_id=COALESCE($2,catalog_id),description=$3,updated_at=$4::timestamptz WHERE id=$1", [id,catalogId,row.description,nowIso]);
      return requireItem(client,id,false);
    }
    await client.query(`INSERT INTO inventory_items(id,workspace_id,catalog_id,material_code,description,unit,bag_weight_kg,strategy,target_quantity_scaled,needs_review,created_at,updated_at)
      VALUES($1,1,$2,$3,$4,$5,$6,NULL,NULL,true,$7::timestamptz,$7::timestamptz)`, [id,catalogId,row.materialCode.trim(),row.description,row.unit,row.bagWeightKg,nowIso]);
    return requireItem(client,id,false);
  }
  const target = row.targetQuantity === 0 ? null : quantityToScaled(row.unit, row.targetQuantity, `${row.materialCode} target quantity`);
  await client.query(
    `INSERT INTO inventory_items(id,workspace_id,catalog_id,material_code,description,unit,bag_weight_kg,strategy,target_quantity_scaled,needs_review,created_at,updated_at)
     VALUES($1,1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$10::timestamptz)
     ON CONFLICT(id) DO UPDATE SET catalog_id=COALESCE(EXCLUDED.catalog_id,inventory_items.catalog_id),material_code=EXCLUDED.material_code,
       description=EXCLUDED.description,bag_weight_kg=EXCLUDED.bag_weight_kg,strategy=EXCLUDED.strategy,target_quantity_scaled=EXCLUDED.target_quantity_scaled,
       needs_review=EXCLUDED.needs_review,updated_at=EXCLUDED.updated_at`,
    [id, catalogId, row.materialCode.trim(), row.description, row.unit, row.bagWeightKg, row.strategy, target, row.needsReview, nowIso]);
  return requireItem(client, id, false);
}

async function ensureItem(client: pg.PoolClient, state: AppState, materialCode: string, description: string, unit: InventoryUnit, nowIso: string): Promise<ItemRow> {
  const existing = await findItemByMaterial(client, materialCode, true);
  if (existing) {
    if (existing.unit !== unit) throw new ApiError(409, "INVENTORY_UNIT_CONFLICT", `${materialCode} is already configured as ${existing.unit}.`);
    return existing;
  }
  const catalogId = state.catalog.find(product => product.code.trim().toLocaleUpperCase("en-US") === materialCode.trim().toLocaleUpperCase("en-US"))?.id ?? null;
  const id = stableItemId(materialCode);
  await client.query(`INSERT INTO inventory_items(id,workspace_id,catalog_id,material_code,description,unit,needs_review,created_at,updated_at)
    VALUES($1,1,$2,$3,$4,$5,true,$6::timestamptz,$6::timestamptz)`, [id, catalogId, materialCode.trim(), description, unit, nowIso]);
  return requireItem(client, id, false);
}

async function requireItem(client: pg.PoolClient, id: string, lock: boolean): Promise<ItemRow> {
  const result = await client.query<ItemRow>(`SELECT * FROM inventory_items WHERE workspace_id=1 AND id=$1${lock ? " FOR UPDATE" : ""}`, [id]);
  if (!result.rowCount) throw new ApiError(400, "INVENTORY_ITEM_NOT_FOUND", "Inventory item not found.");
  return result.rows[0];
}
export async function validateInventoryJobs(client:pg.PoolClient,state:AppState):Promise<void>{
  const items=new Map((await allItems(client)).map(item=>[item.id,item]));
  const orders=new Map((await allOrders(client)).map(order=>[order.source_order_id,order]));
  const jobs=new Map(state.jobs.map(job=>[job.id,job]));
  for(const job of state.jobs){
    if(!job.inventoryItemId)continue;
    const item=items.get(job.inventoryItemId),jobOrders=getJobSourceAllocations(job).map(allocation=>orders.get(allocation.sourceOrderId));
    if(!item||item.material_code.trim().toUpperCase()!==job.productCode.trim().toUpperCase()||(item.unit==="Bags")!==(job.mode==="bags"))throw new ApiError(409,"JOB_STOCK_IDENTITY_MISMATCH","A stock card must retain its linked product and packaging.");
    if(jobOrders.some(order=>!order||order.item_id!==item.id||bucketIdentity(order.medication,order.fmr_omed)!==bucketIdentity(job.medication??"",job.fmrOmed??"")))throw new ApiError(409,"JOB_ORDER_VARIANT_MISMATCH","The card must match every order's Medication and FMR/OMED.");
  }
  const posted=await client.query<{job_id:string;item_id:string;medication:string;fmr_omed:string;source_order_id:string|null}>("SELECT DISTINCT job_id,item_id,medication,fmr_omed,source_order_id FROM inventory_ledger WHERE job_id IS NOT NULL");
  for(const row of posted.rows){const job=jobs.get(row.job_id),sourceIds=job?new Set(getJobSourceAllocations(job).map(allocation=>allocation.sourceOrderId)):new Set<string>();if(!job||job.inventoryItemId!==row.item_id||(row.source_order_id!==null&&!sourceIds.has(row.source_order_id))||bucketIdentity(job.medication??"",job.fmrOmed??"")!==bucketIdentity(row.medication,row.fmr_omed))throw new ApiError(409,"POSTED_JOB_IMMUTABLE","Cards with inventory movements cannot be deleted or assigned another product, order or variant. Correct their original movements instead.");}
}
async function findItemByMaterial(client: pg.PoolClient, materialCode: string, lock: boolean): Promise<ItemRow | null> {
  const result = await client.query<ItemRow>(`SELECT * FROM inventory_items WHERE workspace_id=1 AND lower(btrim(material_code))=lower(btrim($1))${lock ? " FOR UPDATE" : ""}`, [materialCode]);
  return result.rows[0] ?? null;
}
async function allItems(client: pg.PoolClient): Promise<ItemRow[]> { return (await client.query<ItemRow>("SELECT * FROM inventory_items WHERE workspace_id=1 ORDER BY material_code")).rows; }
async function allOrders(client: pg.PoolClient): Promise<OrderRow[]> { return (await client.query<OrderRow>(`SELECT io.*, (i.unit='MT' AND io.admission_batch_id IS NOT NULL AND COALESCE(o.order_context->>'origin','SAP')='SAP' AND o.order_context->>'actualMt' IS NULL) unconfirmed_bulk,o.do_no,o.manual_notes,o.latest_version,o.sap_presence,v.fields->>'soldToParty' sold,COALESCE(NULLIF(v.fields->>'shipToParty',''),v.fields->>'soldToParty') AS customer,i.material_code,i.description,i.unit,b.target_date admission_target_date,CASE WHEN b.id IS NULL THEN NULL ELSE (row_number() OVER(PARTITION BY b.target_date ORDER BY b.accepted_at,b.id,io.admission_ordinal)-1)::integer END admission_priority_ordinal FROM inventory_orders io JOIN source_orders o ON o.id=io.source_order_id JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version JOIN inventory_items i ON i.id=io.item_id LEFT JOIN order_admission_batches b ON b.id=io.admission_batch_id WHERE io.workspace_id=1 ORDER BY b.target_date NULLS LAST,b.accepted_at NULLS LAST,b.id NULLS LAST,io.admission_ordinal NULLS LAST,io.due_date,o.do_no,i.material_code`)).rows; }
async function orderById(client: pg.PoolClient, id: string, lock: boolean): Promise<OrderRow> { const result = await client.query<OrderRow>(`SELECT io.*, (i.unit='MT' AND io.admission_batch_id IS NOT NULL AND COALESCE(o.order_context->>'origin','SAP')='SAP' AND o.order_context->>'actualMt' IS NULL) unconfirmed_bulk,o.do_no,i.material_code,i.description,i.unit,b.target_date admission_target_date FROM inventory_orders io JOIN source_orders o ON o.id=io.source_order_id JOIN inventory_items i ON i.id=io.item_id LEFT JOIN order_admission_batches b ON b.id=io.admission_batch_id WHERE io.workspace_id=1 AND io.source_order_id=$1${lock ? " FOR UPDATE OF io" : ""}`, [id]); if (!result.rowCount) throw new ApiError(400,"INVENTORY_ORDER_NOT_FOUND","Inventory order not found."); return result.rows[0]; }

export interface MovementInput { itemId:string; medication:string; fmrOmed:string; movementType:string; quantityDeltaScaled:number; occurredOn:string; recordedAt:string; postingKey:string; sourceOrderId?:string|null; jobId?:string|null; reversesMovementId?:string|null; importId?:string|null; note?:string|null; metadata?:unknown }
async function replayPosting(client:pg.PoolClient, postingKey:string, command:InventoryCommand):Promise<boolean>{
  const result=await client.query<{metadata:{commandFingerprint?:string}}>("SELECT metadata FROM inventory_ledger WHERE workspace_id=1 AND posting_key=$1 FOR UPDATE",[postingKey]);
  if(!result.rowCount)return false;
  if(result.rows[0].metadata.commandFingerprint!==hashCanonical(command))throw new ApiError(409,"POSTING_KEY_CONFLICT","This posting key was already used for different content.");
  return true;
}
async function synchronizeDeliveryStatus(client:pg.PoolClient,sourceOrderId:string,nowIso:string):Promise<void>{
  const order=await orderById(client,sourceOrderId,false);
  const delivered=order.historical_status==="out"||await orderDeliveredTotal(client,sourceOrderId)>=numeric(order.ordered_quantity_scaled);
  await client.query(`UPDATE source_orders SET delivery_status=$2,delivery_source=CASE WHEN $3 THEN COALESCE(delivery_source,'manual') ELSE NULL END,
    delivery_recorded_at=CASE WHEN $3 THEN COALESCE(delivery_recorded_at,$4::timestamptz) ELSE NULL END,updated_at=$4::timestamptz WHERE id=$1`,[sourceOrderId,delivered?"delivered":"pending",delivered,nowIso]);
}
export async function insertMovement(client:pg.PoolClient,input:MovementInput):Promise<{id:string;existing:boolean}>{
  const medication=normalizeBucketText(input.medication),fmrOmed=normalizeBucketText(input.fmrOmed);
  const existing=await client.query<any>("SELECT * FROM inventory_ledger WHERE workspace_id=1 AND posting_key=$1 FOR UPDATE",[input.postingKey]);
  if(existing.rowCount){const row=existing.rows[0];if(row.item_id!==input.itemId||row.medication!==medication||row.fmr_omed!==fmrOmed||row.movement_type!==input.movementType||numeric(row.quantity_delta_scaled)!==input.quantityDeltaScaled||dbDate(row.occurred_on)!==input.occurredOn||row.source_order_id!==(input.sourceOrderId??null)||row.job_id!==(input.jobId??null)||row.reverses_movement_id!==(input.reversesMovementId??null)||row.import_id!==(input.importId??null))throw new ApiError(409,"POSTING_KEY_CONFLICT","This posting key was already used for a different movement.");return{id:row.id,existing:true};}
  const id=`movement-${randomUUID()}`;
  if(input.occurredOn>malaysiaDateAt(input.recordedAt))throw new ApiError(400,"FUTURE_PHYSICAL_MOVEMENT","Actual stock movements cannot be dated in the future. Schedule future production on the planning board instead.");
  const item=await requireItem(client,input.itemId,false);
  const boundary=await client.query<{date:string|null}>("SELECT min(as_of_date)::text date FROM inventory_imports WHERE included_baseline");
  if(input.movementType!=="baseline"&&boundary.rows[0].date&&input.occurredOn<boundary.rows[0].date)throw new ApiError(400,"MOVEMENT_BEFORE_BASELINE","Record movements on or after the stock baseline date. Earlier history is already included in Closing.");
  const job=input.jobId?await client.query<{payload:Job}>("SELECT payload FROM jobs WHERE id=$1",[input.jobId]):null;
  const snapshot={materialCode:item.material_code,description:item.description,unit:item.unit,bagWeightKg:job?.rows[0]?.payload.bagWeightKgSnapshot??item.bag_weight_kg};
  const metadata={...(input.metadata as Record<string,unknown>??{}),snapshot};
  await client.query(`INSERT INTO inventory_ledger(id,workspace_id,item_id,medication,fmr_omed,movement_type,quantity_delta_scaled,occurred_on,recorded_at,posting_key,source_order_id,job_id,reverses_movement_id,import_id,note,metadata)
    VALUES($1,1,$2,$3,$4,$5,$6,$7::date,$8::timestamptz,$9,$10,$11,$12,$13,$14,$15::jsonb)`,[id,input.itemId,medication,fmrOmed,input.movementType,input.quantityDeltaScaled,input.occurredOn,input.recordedAt,input.postingKey,input.sourceOrderId??null,input.jobId??null,input.reversesMovementId??null,input.importId??null,input.note??null,JSON.stringify(metadata)]);
  const invalid=await client.query(`WITH daily AS(SELECT occurred_on,sum(quantity_delta_scaled) delta FROM inventory_ledger WHERE item_id=$1 AND medication=$2 AND fmr_omed=$3 GROUP BY occurred_on),running AS(SELECT sum(delta) OVER(ORDER BY occurred_on) balance FROM daily) SELECT 1 FROM running WHERE balance<0 LIMIT 1`,[input.itemId,medication,fmrOmed]);
  if(invalid.rowCount)throw new ApiError(409,"NEGATIVE_DAILY_STOCK","This date would create a negative historical stock balance. Check the movement date or reverse the affected delivery first.");
  return{id,existing:false};
}
async function physicalBalances(client:pg.PoolClient):Promise<BalanceRow[]>{return(await client.query<BalanceRow>("SELECT item_id,medication,fmr_omed,sum(quantity_delta_scaled)::text quantity_scaled FROM inventory_ledger WHERE workspace_id=1 GROUP BY item_id,medication,fmr_omed")).rows;}
async function reservationBalances(client:pg.PoolClient):Promise<BalanceRow[]>{return(await client.query<BalanceRow>("SELECT item_id,medication,fmr_omed,sum(quantity_scaled)::text quantity_scaled FROM inventory_reservations GROUP BY item_id,medication,fmr_omed")).rows;}
async function assertNonnegativeAfter(client:pg.PoolClient,itemId:string,medication:string,fmrOmed:string,delta:number):Promise<void>{const r=await client.query<{quantity_scaled:string}>("SELECT COALESCE(sum(quantity_delta_scaled),0)::text quantity_scaled FROM inventory_ledger WHERE item_id=$1 AND medication=$2 AND fmr_omed=$3",[itemId,normalizeBucketText(medication),normalizeBucketText(fmrOmed)]);if(numeric(r.rows[0].quantity_scaled)+delta<0)throw new ApiError(409,"NEGATIVE_PHYSICAL_STOCK","Movement would make physical stock negative.");}
async function orderDeliveredTotal(client:pg.PoolClient,sourceOrderId:string):Promise<number>{const r=await client.query<{total:string}>(`SELECT COALESCE(sum(CASE WHEN l.movement_type='dispatch' THEN -l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='dispatch' THEN -l.quantity_delta_scaled ELSE 0 END),0)::text total FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.source_order_id=$1`,[sourceOrderId]);return numeric(r.rows[0].total);}
async function movementTotalsByOrder(client:pg.PoolClient):Promise<Map<string,{delivered:number;produced:number}>>{const rows=await client.query<{source_order_id:string;delivered:string;produced:string}>(`SELECT l.source_order_id,
  COALESCE(sum(CASE WHEN l.movement_type='dispatch' THEN -l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='dispatch' THEN -l.quantity_delta_scaled ELSE 0 END),0)::text delivered,
  COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::text produced
  FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.source_order_id IS NOT NULL GROUP BY l.source_order_id`);return new Map(rows.rows.map(row=>[row.source_order_id,{delivered:numeric(row.delivered),produced:numeric(row.produced)}]));}
export async function jobProductionTotal(client:pg.PoolClient,jobId:string):Promise<number>{const r=await client.query<{total:string}>(`SELECT COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::text total FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.job_id=$1`,[jobId]);return numeric(r.rows[0].total);}
export async function jobProductionTotalsBySource(client:pg.PoolClient,jobId:string):Promise<Array<{sourceOrderId:string|null;total:number}>>{const r=await client.query<{source_order_id:string|null;total:string}>(`SELECT l.source_order_id,COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::text total FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.job_id=$1 GROUP BY l.source_order_id ORDER BY l.source_order_id NULLS LAST`,[jobId]);return r.rows.map(row=>({sourceOrderId:row.source_order_id,total:numeric(row.total)}));}
async function reversedTotal(client:pg.PoolClient,id:string):Promise<number>{const r=await client.query<{total:string}>("SELECT COALESCE(sum(quantity_delta_scaled),0)::text total FROM inventory_ledger WHERE reverses_movement_id=$1",[id]);return numeric(r.rows[0].total);}
async function movementById(client:pg.PoolClient,id:string,lock:boolean):Promise<any>{const r=await client.query(`SELECT * FROM inventory_ledger WHERE workspace_id=1 AND id=$1${lock?" FOR UPDATE":""}`,[id]);if(!r.rowCount)throw new ApiError(400,"MOVEMENT_NOT_FOUND","Inventory movement not found.");return r.rows[0];}

function jobAllocationScaled(job:Job,sourceOrderId:string,unit:InventoryUnit):number{const allocation=getJobSourceAllocations(job).find(row=>row.sourceOrderId===sourceOrderId);return allocation?quantityToScaled(unit,allocation.plannedQuantity,"source allocation"):0;}
async function jobSourceProductionTotal(client:pg.PoolClient,jobId:string,sourceOrderId:string):Promise<number>{const r=await client.query<{total:string}>(`SELECT COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::text total FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.job_id=$1 AND l.source_order_id=$2`,[jobId,sourceOrderId]);return numeric(r.rows[0].total);}
function scheduledForOrder(jobs:Job[],sourceOrderId:string,item:ItemRow):number{return jobs.filter(job=>jobHasSourceOrder(job,sourceOrderId)&&(job.status==="pending"||job.status==="running")).reduce((total,job)=>total+jobAllocationScaled(job,sourceOrderId,item.unit),0);}
function jobScaled(job:Job,unit:InventoryUnit):number{if(unit==="Bags")return quantityToScaled(unit,job.bagCount??0);return quantityToScaled(unit,job.quantityMt);}
function itemView(item:ItemRow):Omit<InventoryItemSnapshot,"buckets"|"totalOnHand"|"totalReserved"|"totalAvailable">{return{itemId:item.id,materialCode:item.material_code,description:item.description,unit:item.unit,bagWeightKg:item.bag_weight_kg,strategy:item.strategy,targetQuantity:item.target_quantity_scaled===null?null:scaledToQuantity(item.unit,numeric(item.target_quantity_scaled)),defaultExtra:itemExtra(item),needsReview:item.needs_review};}
function itemExtra(item:ItemRow){if(!item.extra_type||item.extra_value_scaled===null)return null;return item.extra_type==="fixed"?{type:"fixed" as const,quantity:scaledToQuantity(item.unit,numeric(item.extra_value_scaled))}:{type:"percent" as const,percent:numeric(item.extra_value_scaled)/1_000};}
function ledgerView(row:any):InventoryLedgerEntry{return{id:row.id,itemId:row.item_id,medication:row.medication,fmrOmed:row.fmr_omed,movementType:row.movement_type,quantityDelta:scaledToQuantity(row.unit,numeric(row.quantity_delta_scaled)),unit:row.unit,occurredOn:dbDate(row.occurred_on),recordedAt:new Date(row.recorded_at).toISOString(),sourceOrderId:row.source_order_id,jobId:row.job_id,reversesMovementId:row.reverses_movement_id,note:row.note};}
function appendEvent(state:AppState,at:string,type:string,message:string,jobId?:string|null):AppState{const event:HistoryEvent={id:`event-${randomUUID()}`,at,type,message,...(jobId?{jobId}: {})};return{...state,events:[...state.events,event]};}
function stableItemId(materialCode:string):string{return`inventory-${createHash("sha256").update(materialCode.trim().toLocaleUpperCase("en-US")).digest("hex").slice(0,24)}`;}
function hashCanonical(value:unknown):string{return createHash("sha256").update(canonicalJson(value)).digest("hex");}
function canonicalJson(value:unknown):string{if(value===null||typeof value!=="object")return JSON.stringify(value);if(Array.isArray(value))return`[${value.map(canonicalJson).join(",")}]`;const row=value as Record<string,unknown>;return`{${Object.keys(row).sort().map(key=>`${JSON.stringify(key)}:${canonicalJson(row[key])}`).join(",")}}`;}
function numeric(value:string|number):number{const result=Number(value);if(!Number.isSafeInteger(result))throw new Error("Stored inventory quantity is outside the safe integer range.");return result;}
function dbDate(value:string|Date):string{return value instanceof Date?`${value.getFullYear().toString().padStart(4,"0")}-${(value.getMonth()+1).toString().padStart(2,"0")}-${value.getDate().toString().padStart(2,"0")}`:String(value).slice(0,10);}
function malaysiaDateAt(nowIso:string):string{return new Date(Date.parse(nowIso)+8*60*60_000).toISOString().slice(0,10);}
function scheduleFloor(settings:AppState["settings"],fromDate:string,nowIso:string):string{const calendar=getCalendarForDate(settings,fromDate);const from=getShiftWindow(calendar,fromDate).start;return new Date(Math.max(from,Date.parse(nowIso))).toISOString();}
function statusPriority(status:string):number{return status==="done"?0:status==="pending"?1:2;}
function bucketKey(itemId:string,medication:string,fmrOmed:string):string{return`${itemId}\u0000${bucketIdentity(medication,fmrOmed)}`;}
function sum(values:number[]):number{return Math.round(values.reduce((total,value)=>total+value,0)*1_000)/1_000;}
async function workspaceRevision(client:pg.PoolClient):Promise<number>{const row=await client.query<{revision:string}>("SELECT revision FROM workspace WHERE id=1");return numeric(row.rows[0].revision);}
