import {gapPlacement,type Gap} from '../src/domain/gaps';
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { createJob } from "../src/domain/engine";
import type { AppState, HistoryEvent, Job } from "../src/domain/types";
import type {
  CreateJobFromSourceInput,
  CreateJobFromSourcesInput,
  SourceImportInput,
  SourceImportPreview,
  SourceImportPreviewContext,
  SourceOrderDetail,
  SourceOrderFields,
  SourceOrderFieldName,
  SourceOrderPage,
  SourceOrderSummary,
} from "../src/domain/sourceTypes";
import { SOURCE_IDENTITY_FIELDS, SOURCE_REVIEWABLE_FIELD_NAMES } from "../src/domain/importReview";
import type { JobSourceAllocation } from "../src/domain/types";
import { getJobSourceAllocations, jobHasSourceOrder } from "../src/domain/jobSources";
import { ApiError } from "./errors";

interface ExistingSourceRow {
  id: string;
  latest_version: number;
  content_hash: string;
  fields: SourceOrderFields;
  delivery_status: "pending" | "delivered";
  delivery_source: "import" | "manual" | null;
  as_of_date: string | Date;
  inventory_medication: string | null;
  inventory_fmr_omed: string | null;
  inventory_due_date: string | Date | null;
  manual_medication: boolean | null;
  manual_fmr_omed: boolean | null;
  manual_due_date: boolean | null;
}

interface SourceCommandResult { state: AppState; sourceChanged: boolean }

export async function previewSourceImport(client: pg.Pool | pg.PoolClient, input: SourceImportInput, context?: SourceImportPreviewContext): Promise<SourceImportPreview> {
  return buildSourceImportPreview(client, input, true, context);
}

async function buildSourceImportPreview(
  client: pg.Pool | pg.PoolClient,
  input: SourceImportInput,
  useEffectiveManualFields: boolean,
  context?: SourceImportPreviewContext,
): Promise<SourceImportPreview> {
  const existing = await existingByKeys(client, input.rows);
  const baselineExists = context?.includeBaseline
    ? Boolean((await client.query("SELECT 1 FROM inventory_imports WHERE workspace_id=1 AND included_baseline LIMIT 1")).rowCount)
    : false;
  const annotations = !baselineExists && context?.includeBaseline
    ? new Map(context.annotations.map(row => [sourceKey(row.doNo, row.materialCode), row]))
    : new Map<string, SourceImportPreviewContext["annotations"][number]>();
  const rows = input.rows.map(fields => {
    const current = existing.get(sourceKey(fields.doNo, fields.materialCode));
    const annotation = annotations.get(sourceKey(fields.doNo, fields.materialCode));
    const previousFields = current
      ? useEffectiveManualFields ? effectiveSourceFields(current.fields, current) : current.fields
      : null;
    const nextFields = useEffectiveManualFields
      ? effectiveIncomingSourceFields(fields, current, annotation)
      : fields;
    const changedFields: string[] = current ? [...changedSourceFields(previousFields!, nextFields)] : [];
    const reviewChangedFields = current ? changedSourceFields(current.fields, fields) : [];
    return {
      key: `${fields.doNo} / ${fields.materialCode}`,
      // Existing identities remain append-only on import. Raw differences are
      // persisted separately and require an explicit reviewed correction.
      disposition: (!current ? "added" : reviewChangedFields.length ? "changed" : "unchanged") as "added" | "unchanged" | "changed",
      importAction: !current ? "insert" as const : reviewChangedFields.length ? "queue-review" as const : "skip-unchanged" as const,
      existingOrderId: current?.id ?? null,
      fields: nextFields,
      ...(current ? { previousFields, previousAsOfDate: dbDate(current.as_of_date) } : {}),
      changedFields,
      ...(current ? {
        currentVersion: current.latest_version,
        protectedFields: previewProtectedFields(current),
      } : {}),
      ...(context && current ? { operationalChanged: changedFields.length > 0 } : {}),
    };
  });
  return {
    added: rows.filter(row => row.disposition === "added").length,
    skipped: rows.filter(row => row.importAction !== "insert").length,
    unchanged: rows.filter(row => row.disposition === "unchanged").length,
    changed: rows.filter(row => row.disposition === "changed").length,
    ...(context ? { operationalChanged: rows.filter(row => row.operationalChanged).length } : {}),
    rows,
  };
}

export async function applySourceImport(
  client: pg.PoolClient,
  state: AppState,
  input: SourceImportInput,
  nowIso: string,
): Promise<SourceCommandResult> {
  const semanticDigest = semanticImportDigest(input);
  const duplicate = await client.query<{ id: string }>(
    "SELECT id FROM source_imports WHERE workspace_id = 1 AND semantic_digest = $1",
    [semanticDigest],
  );
  if (duplicate.rowCount) {
    const queued = await queueSourceImportReviews(client, duplicate.rows[0].id, input.rows, nowIso);
    const suffix = queued ? ` Backfilled ${queued} missing review ${queued === 1 ? "item" : "items"}.` : "";
    return { state: appendEvent(state, nowIso, "data.import.duplicate", `Skipped duplicate import ${input.fileName}.${suffix}`), sourceChanged: queued > 0 };
  }
  // Keep audit/event comparison semantics based on raw SAP values. Existing
  // business identities are never updated; only previously unseen identities
  // receive an initial source row and version.
  const preview = await buildSourceImportPreview(client, input, false);
  const importId = `import-${randomUUID()}`;
  await client.query(
    `INSERT INTO source_imports(id, workspace_id, file_name, sheet_name, digest, semantic_digest, as_of_date, row_count, imported_at)
     VALUES ($1, 1, $2, $3, $4, $5, $6::date, $7, $8::timestamptz)`,
    [importId, input.fileName, input.sheetName, input.digest, semanticDigest, input.asOfDate, input.rows.length, nowIso],
  );
  const existing = await existingByKeys(client, input.rows);
  let queued = 0;
  for (const fields of input.rows) {
    const key = sourceKey(fields.doNo, fields.materialCode);
    const current = existing.get(key);
    const hash = fieldsHash(fields);
    if (!current) {
      const id = `source-${randomUUID()}`;
      await client.query(
        `INSERT INTO source_orders(id, workspace_id, do_no, material_code, latest_version, latest_import_id,
          delivery_status, delivery_source, delivery_recorded_at, needs_review, updated_at)
         VALUES ($1, 1, $2, $3, 1, $4, 'pending', NULL, NULL, false, $5::timestamptz)`,
        [id, fields.doNo, fields.materialCode, importId, nowIso],
      );
      await insertVersion(client, id, 1, importId, fields, hash, nowIso);
    } else if (changedSourceFields(current.fields, fields).length) {
      queued += await insertSourceImportReview(client, current, importId, fields, reviewFieldsHash(fields), nowIso);
    }
  }
  const message = `Imported source orders from ${input.fileName}: ${preview.added} added, ${queued} queued for review, ${preview.unchanged} unchanged.`;
  return { state: appendEvent(state, nowIso, "data.imported", message), sourceChanged: preview.added > 0 || queued > 0 };
}

/**
 * Replays only the discrepancy derivation for an already-recorded source
 * import. This is intentionally safe for inventory-workbook deduplication: it
 * never inserts an import, source version, inventory movement, or reservation.
 */
export async function backfillSourceImportReviews(
  client: pg.PoolClient,
  input: SourceImportInput,
  nowIso: string,
): Promise<number> {
  const existingImport = await client.query<{ id: string }>(
    "SELECT id FROM source_imports WHERE workspace_id=1 AND semantic_digest=$1",
    [semanticImportDigest(input)],
  );
  return existingImport.rowCount ? queueSourceImportReviews(client, existingImport.rows[0].id, input.rows, nowIso) : 0;
}

async function queueSourceImportReviews(
  client: pg.PoolClient,
  importId: string,
  rows: SourceOrderFields[],
  nowIso: string,
): Promise<number> {
  const existing = await existingByKeys(client, rows);
  let queued = 0;
  for (const fields of rows) {
    const current = existing.get(sourceKey(fields.doNo, fields.materialCode));
    if (!current) continue;
    if (changedSourceFields(current.fields, fields).length) {
      queued += await insertSourceImportReview(client, current, importId, fields, reviewFieldsHash(fields), nowIso);
    }
  }
  return queued;
}

export async function insertSourceImportReview(
  client: pg.PoolClient,
  current: Pick<ExistingSourceRow,"fields"|"id"|"latest_version">,
  importId: string,
  candidate: SourceOrderFields,
  candidateHash: string,
  nowIso: string,
  prefix="review",
): Promise<number> {
  const changedFields = changedSourceFields(current.fields, candidate);
  if (!changedFields.length) return 0;
  const inserted = await client.query(
    `INSERT INTO source_order_discrepancies(
       id,workspace_id,source_order_id,import_id,observed_source_version,candidate_fields,candidate_hash,
       changed_fields,status,created_at,resolved_at,resolution_reason,selected_fields,applied_source_version)
     VALUES ($1,1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,'pending',$8::timestamptz,NULL,NULL,NULL,NULL)
     ON CONFLICT (workspace_id,source_order_id,import_id,candidate_hash) DO NOTHING`,
    [`${prefix}-${randomUUID()}`, current.id, importId, current.latest_version, JSON.stringify(candidate), candidateHash,
      JSON.stringify(changedFields), nowIso],
  );
  if (inserted.rowCount) return 1;
  return 0;
}

export async function createJobFromSource(
  client: pg.PoolClient,
  state: AppState,
  input: CreateJobFromSourceInput,
  nowIso: string,
): Promise<SourceCommandResult> {
  const result = await client.query<{
    latest_version: number; delivery_status: string; fields: SourceOrderFields; actual_bags:number|null;
  }>(
    `SELECT o.latest_version, o.delivery_status, v.fields,(o.order_context->>'actualBags')::float8 actual_bags
       FROM source_orders o JOIN source_order_versions v ON v.source_order_id = o.id AND v.version = o.latest_version
      WHERE o.workspace_id = 1 AND o.id = $1 FOR UPDATE`,
    [input.sourceOrderId],
  );
  if (!result.rowCount) throw new ApiError(400, "SOURCE_NOT_FOUND", "The source order no longer exists.");
  const source = result.rows[0];
  const planning = await client.query<{ planning_control: string }>('SELECT planning_control FROM inventory_orders WHERE source_order_id=$1', [input.sourceOrderId]);
  if (planning.rowCount && planning.rows[0].planning_control !== 'active') throw new ApiError(409, 'SOURCE_PLANNING_BLOCKED', 'This order is on hold, cancelled, or requires review before it can be planned.');
  if (source.delivery_status === "delivered") throw new ApiError(400, "SOURCE_DELIVERED", "A delivered order cannot be planned again.");
  if (source.latest_version !== input.sourceOrderVersion) throw new ApiError(409, "SOURCE_VERSION_CHANGED", "The source order changed. Review the latest values before planning it.");
  if (source.actual_bags != null) throw new ApiError(409,'USE_ALLOCATIONS','Use Plan from Orders with the adjusted bag quantity.');
  if (source.fields.quantity <= 0) throw new ApiError(400, "SOURCE_QUANTITY_INVALID", "The source order quantity must be greater than zero before it can be planned.");
  if (await activeJobForSource(client, input.sourceOrderId)) throw new ApiError(409, "SOURCE_ALREADY_PLANNED", "This source order already has a production card.");

  const mode = source.fields.unit === "Bags" ? "bags" : "bulk";
  if (input.mode && input.mode !== mode) throw new ApiError(400, "SOURCE_UNIT_MISMATCH", "The planning mode must match the imported unit.");
  if(mode==='bulk'){
    const bulk=await client.query("SELECT 1 FROM source_orders o JOIN inventory_orders io ON io.source_order_id=o.id WHERE o.id=$1 AND COALESCE(o.order_context->>'origin','SAP')='SAP' AND io.admission_batch_id IS NOT NULL",[input.sourceOrderId]);
    if(bulk.rowCount)throw new ApiError(409,'USE_ALLOCATIONS','Use Plan from Orders with the confirmed remaining Bulk quantity.');
  }
  const bagWeight = state.settings.bagWeightKg;
  const quantityMt = mode === "bags" ? source.fields.quantity * bagWeight / 1_000 : source.fields.quantity;
  let next = createJob(state, {
    date: input.date,
    lineId: input.lineId,
    orderNo: source.fields.doNo,
    productCode: source.fields.materialCode,
    description: source.fields.description,
    bin: input.bin,
    mode,
    bagCount: mode === "bags" ? source.fields.quantity : null,
    quantityMt,
    remarks: input.remarks,
  });
  const createdId = next.events.at(-1)?.jobId;
  if (!createdId) throw new Error("The source job was created without an audit identity.");
  next = {
    ...next,
    jobs: next.jobs.map(job => job.id === createdId ? {
      ...job,
      sourceOrderId: input.sourceOrderId,
      sourceOrderVersion: source.latest_version,
      sourceSnapshot: {
        doNo: source.fields.doNo,
        materialCode: source.fields.materialCode,
        description: source.fields.description,
        quantity: source.fields.quantity,
        unit: source.fields.unit,
      },
      ...(mode === "bags" ? { bagWeightKgSnapshot: bagWeight } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    } : job),
    events: next.events.map(event => event.jobId === createdId && event.type === "job.created" ? { ...event, at: nowIso } : event),
  };
  await client.query("UPDATE source_orders SET needs_review=false,updated_at=$2::timestamptz WHERE id=$1", [input.sourceOrderId, nowIso]);
  return { state: next, sourceChanged: true };
}

export async function createJobFromSources(
  client: pg.PoolClient,
  state: AppState,
  input: CreateJobFromSourcesInput,
  nowIso: string,
  gap?: Gap,
): Promise<SourceCommandResult> {
  const requested = new Map(input.orders.map(order => [order.sourceOrderId, order]));
  const ids = [...requested.keys()].sort();
  const result = await client.query<{
    id: string; latest_version: number; delivery_status: string; fields: SourceOrderFields;
    item_id: string | null; bag_weight_kg: number | null; medication: string | null; fmr_omed: string | null;
    pending_bulk:boolean; actual_mt:number|null; actual_bags:number|null; historical_status: "pending"|"done"|"out"|null; ordered_quantity_scaled:string|null; planning_control:string|null;
  }>(
    `SELECT o.id,o.latest_version,o.delivery_status,v.fields,io.item_id,item.bag_weight_kg,(o.order_context->>'actualMt')::float8 actual_mt,(o.order_context->>'actualBags')::float8 actual_bags,
       (item.unit='MT' AND io.admission_batch_id IS NOT NULL AND COALESCE(o.order_context->>'origin','SAP')='SAP' AND o.order_context->>'actualMt' IS NULL) pending_bulk,
       COALESCE(io.medication,v.fields->>'medication','') AS medication,
       COALESCE(io.fmr_omed,v.fields->>'fmrOmed','') AS fmr_omed,
       io.historical_status,io.ordered_quantity_scaled::text,io.planning_control
       FROM source_orders o
       JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version
       LEFT JOIN inventory_orders io ON io.source_order_id=o.id
       LEFT JOIN inventory_items item ON item.id=io.item_id
      WHERE o.workspace_id=1 AND o.id=ANY($1::text[])
      ORDER BY o.id FOR UPDATE OF o`,
    [ids],
  );
  if (result.rows.length !== ids.length) throw new ApiError(400, "SOURCE_NOT_FOUND", "One or more source orders no longer exist.");
  const byId = new Map(result.rows.map(row => [row.id, row]));
  const ordered = input.orders.map(order => ({ request: order, source: byId.get(order.sourceOrderId)! }));
  const first = ordered[0].source;
  for (const { request, source } of ordered) {
    if(source.pending_bulk)throw new ApiError(409,'PENDING_BULK','Confirm Sales demand in Edit order before scheduling.');
    if (source.planning_control && source.planning_control !== 'active') throw new ApiError(409, 'SOURCE_PLANNING_BLOCKED', `Order ${source.fields.doNo} is on hold, cancelled, or requires review.`);
    if (source.delivery_status === "delivered") throw new ApiError(400, "SOURCE_DELIVERED", `Order ${source.fields.doNo} is already delivered.`);
    if (source.latest_version !== request.sourceOrderVersion) throw new ApiError(409, "SOURCE_VERSION_CHANGED", `Order ${source.fields.doNo} changed. Review the latest values.`);
    if (request.plannedQuantity > (source.actual_bags??source.actual_mt??source.fields.quantity) + 1e-9) throw new ApiError(400, "SOURCE_QUANTITY_EXCEEDED", `Planned quantity exceeds order ${source.fields.doNo}.`);
    if(source.historical_status==="done"||source.historical_status==="out"||(!source.item_id&&source.fields.remark.trim().toUpperCase()==="DONE"))throw new ApiError(409,"SOURCE_PRODUCTION_COMPLETE",`Order ${source.fields.doNo} is already marked production complete.`);
    if (source.fields.materialCode.trim().toUpperCase() !== first.fields.materialCode.trim().toUpperCase() || source.fields.unit !== first.fields.unit) {
      throw new ApiError(400, "SOURCE_PRODUCT_MISMATCH", "Combined orders must have the same material and unit.");
    }
    if ((source.item_id ?? null) !== (first.item_id ?? null) || (source.medication ?? "") !== (first.medication ?? "") || (source.fmr_omed ?? "") !== (first.fmr_omed ?? "") || source.bag_weight_kg !== first.bag_weight_kg) {
      throw new ApiError(400, "SOURCE_VARIANT_MISMATCH", "Combined orders must have the same inventory item, bag weight, Medication and FMR/OMED.");
    }
    const scale = source.fields.unit === "MT" ? 1_000 : 1;
    const requestedScaled=request.plannedQuantity*scale;
    if(!Number.isSafeInteger(Math.round(requestedScaled))||Math.abs(requestedScaled-Math.round(requestedScaled))>1e-7)throw new ApiError(400,"SOURCE_QUANTITY_PRECISION",`Order ${source.fields.doNo} must use whole Bags or MT with at most 3 decimals.`);
    const capacity = source.ordered_quantity_scaled==null ? Math.round(source.fields.quantity * scale) : Number(source.ordered_quantity_scaled);
    const existing = await client.query<{ committed: string }>(
      `WITH produced AS (
         SELECT COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled
           WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::bigint total
         FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id
         WHERE l.source_order_id=$1
       ), active AS (
         SELECT COALESCE(sum(GREATEST(0,a.planned_quantity_scaled-COALESCE(posted.total,0))),0)::bigint total
         FROM job_source_allocations a JOIN jobs j ON j.id=a.job_id AND j.status IN ('pending','running')
         LEFT JOIN LATERAL (
           SELECT COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled
             WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::bigint total
           FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id
           WHERE l.job_id=j.id AND l.source_order_id=a.source_order_id
         ) posted ON true WHERE a.source_order_id=$1
       ) SELECT (produced.total+active.total)::text committed FROM produced,active`,
      [source.id],
    );
    let remainingCapacity=capacity-Number(existing.rows[0].committed);
    if(!source.item_id){
      const committed=state.jobs.filter(job=>job.status!=="cancelled"&&jobHasSourceOrder(job,source.id)).reduce((total,job)=>{
        const allocations=getJobSourceAllocations(job),allocationIndex=allocations.findIndex(row=>row.sourceOrderId===source.id);if(allocationIndex<0)return total;
        if(job.status!=="completed")return total+Math.round(allocations[allocationIndex].plannedQuantity*scale);
        const actualNative=job.mode==="bags"?(job.actualQuantityMt??0)*1000/(job.bagWeightKgSnapshot??state.settings.bagWeightKg):(job.actualQuantityMt??0);
        let remainingActual=Math.round(actualNative*scale);for(let index=0;index<allocationIndex;index++)remainingActual-=Math.round(allocations[index].plannedQuantity*scale);
        return total+Math.max(0,Math.min(Math.round(allocations[allocationIndex].plannedQuantity*scale),remainingActual));
      },0);
      remainingCapacity=Math.max(0,capacity-committed);
    }
    if(source.item_id){
      const progress=await client.query<{ordered:string;reserved:string;delivered:string;scheduled:string}>(`WITH delivered AS(
          SELECT COALESCE(sum(CASE WHEN l.movement_type='dispatch' THEN -l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='dispatch' THEN -l.quantity_delta_scaled ELSE 0 END),0)::bigint total
          FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.source_order_id=$1
        ), scheduled AS(
          SELECT COALESCE(sum(GREATEST(0,a.planned_quantity_scaled-COALESCE(posted.total,0))),0)::bigint total
          FROM job_source_allocations a JOIN jobs j ON j.id=a.job_id AND j.status IN('pending','running')
          LEFT JOIN LATERAL(SELECT COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::bigint total FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.job_id=j.id AND l.source_order_id=a.source_order_id)posted ON true
          WHERE a.source_order_id=$1
        )SELECT io.ordered_quantity_scaled::text ordered,COALESCE(r.quantity_scaled,0)::text reserved,delivered.total::text delivered,scheduled.total::text scheduled FROM inventory_orders io LEFT JOIN inventory_reservations r ON r.source_order_id=io.source_order_id,delivered,scheduled WHERE io.source_order_id=$1`,[source.id]);
      if(progress.rowCount){const row=progress.rows[0];remainingCapacity=Math.max(0,Number(row.ordered)-Number(row.delivered)-Number(row.reserved)-Number(row.scheduled));}
    }
    if(gap && Math.round(request.plannedQuantity * scale)!==remainingCapacity)
      throw new ApiError(409,"GAP_QUANTITY_CHANGED","Review the full remaining quantity before filling this gap.");
    if (Math.round(request.plannedQuantity * scale) > remainingCapacity) {
      throw new ApiError(409, "SOURCE_QUANTITY_ALREADY_PLANNED", `Order ${source.fields.doNo} does not have that much unplanned quantity remaining.`);
    }
  }
  const mode = first.fields.unit === "Bags" ? "bags" : "bulk";
  const bagWeight = mode === "bags" ? first.bag_weight_kg ?? state.settings.bagWeightKg : null;
  const plannedTotal = input.orders.reduce((sum, order) => sum + order.plannedQuantity, 0);
  const allocations: JobSourceAllocation[] = ordered.map(({ request, source }) => ({
    sourceOrderId: source.id,
    sourceOrderVersion: source.latest_version,
    plannedQuantity: request.plannedQuantity,
    sourceSnapshot: {
      doNo: source.fields.doNo, materialCode: source.fields.materialCode, description: source.fields.description,
      ...(source.actual_bags!=null?{actualBags:source.actual_bags}:{}),
      ...(source.actual_mt!=null?{actualMt:source.actual_mt}:{}),
      quantity: source.fields.quantity, unit: source.fields.unit, deliveryDate: source.fields.deliveryDate,
      soldToParty: source.fields.soldToParty, shipToParty: source.fields.shipToParty,
    },
  }));
  let next = createJob(state, {
    date: input.date, lineId: input.lineId,
    orderNo: allocations.length === 1 ? allocations[0].sourceSnapshot.doNo : `${allocations[0].sourceSnapshot.doNo} +${allocations.length - 1}`,
    productCode: first.fields.materialCode, description: first.fields.description, bin: input.bin,
    mode, bagCount: mode === "bags" ? plannedTotal : null,
    quantityMt: mode === "bags" ? plannedTotal * bagWeight! / 1_000 : plannedTotal,
    remarks: input.remarks,
    medication: first.medication ?? "", fmrOmed: first.fmr_omed ?? "", productionPurpose: "mto" as const,
    ...(first.item_id ? { inventoryItemId: first.item_id } : {}),
    ...(bagWeight ? { bagWeightKgSnapshot: bagWeight } : {}),
  },gap ? job=>{
    const placed=gapPlacement(state,gap)(job);
    if(!placed)throw new ApiError(409,'GAP_NO_FIT','This would change another batch or exceed the available time.');
    return placed.jobs;
  }:undefined);
  const createdId = next.events.at(-1)?.jobId;
  if (!createdId) throw new Error("The grouped source job was created without an audit identity.");
  next = { ...next, jobs: next.jobs.map(job => job.id === createdId ? { ...job, sourceAllocations: allocations, createdAt: nowIso, updatedAt: nowIso } : job),
    events: next.events.map(event => event.jobId === createdId && event.type === "job.created" ? { ...event, at: nowIso } : event) };
  await client.query("UPDATE source_orders SET needs_review=false,updated_at=$2::timestamptz WHERE id=ANY($1::text[])", [ids, nowIso]);
  return { state: next, sourceChanged: true };
}

export async function setDeliveryStatus(
  client: pg.PoolClient,
  state: AppState,
  sourceOrderId: string,
  delivered: boolean,
  reason: string | undefined,
  nowIso: string,
): Promise<SourceCommandResult> {
  const tracked = await client.query("SELECT 1 FROM inventory_orders WHERE source_order_id=$1 AND EXISTS(SELECT 1 FROM inventory_imports WHERE included_baseline)", [sourceOrderId]);
  if(tracked.rowCount)throw new ApiError(409,"USE_STOCK_DELIVERY","Record or reverse a stock collection for this order instead of changing its delivery flag.");
  const current = await client.query<{ delivery_status: "pending" | "delivered" }>(
    "SELECT delivery_status FROM source_orders WHERE workspace_id = 1 AND id = $1 FOR UPDATE",
    [sourceOrderId],
  );
  if (!current.rowCount) throw new ApiError(400, "SOURCE_NOT_FOUND", "The source order no longer exists.");
  if (delivered) {
    const job = await activeJobForSource(client, sourceOrderId);
    if (job) {
      const progress = await client.query<SourceDbView>(sourceViewSql("o.workspace_id = 1 AND o.id = $1"), [sourceOrderId]);
      if (!progress.rowCount || !["completed", "external-complete"].includes(progress.rows[0].production_status ?? "unplanned")) {
        throw new ApiError(400, "PRODUCTION_NOT_COMPLETE", "Complete all planned production for this order before marking it delivered.");
      }
    }
  } else if (!reason?.trim()) {
    throw new ApiError(400, "REOPEN_REASON_REQUIRED", "A reason is required to reopen delivery.");
  }
  await client.query(
    `UPDATE source_orders SET delivery_status = $2, delivery_source = $3,
       delivery_recorded_at = $4::timestamptz, delivery_reason = $5, needs_review=false,
       updated_at = $6::timestamptz WHERE id = $1`,
    [sourceOrderId, delivered ? "delivered" : "pending", delivered ? "manual" : null, delivered ? nowIso : null, reason?.trim() || null, nowIso],
  );
  return {
    state: appendEvent(state, nowIso, delivered ? "data.delivered" : "data.delivery.reopened", delivered ? "Marked a source order delivered." : `Reopened a source order: ${reason!.trim()}`),
    sourceChanged: true,
  };
}

export async function setOrderNotes(
  client: pg.PoolClient,
  state: AppState,
  sourceOrderId: string,
  notes: string,
  nowIso: string,
): Promise<SourceCommandResult> {
  const updated = await client.query(
    `UPDATE source_orders SET manual_notes=$2,updated_at=$3::timestamptz
      WHERE workspace_id=1 AND id=$1`,
    [sourceOrderId, notes, nowIso],
  );
  if (!updated.rowCount) throw new ApiError(400, "SOURCE_NOT_FOUND", "The source order no longer exists.");
  return {
    state: appendEvent(state, nowIso, "data.order.notes", notes ? "Updated source order notes." : "Cleared source order notes."),
    sourceChanged: true,
  };
}

/** Reuse the exact table filters across every page, in one database snapshot. */
export async function selectOrderIds(pool:pg.Pool,query:URLSearchParams){
  const {values,where,dynamicWhere}=sourceListFilters(query);
  const result=await pool.query<{revision:number; ids:string[]}>(`WITH ${sourceListRowsCte(where,malaysiaDate())}
    SELECT revision::integer,ARRAY(SELECT id FROM base WHERE planning_control='active' AND delivery_status<>'delivered'
      ${dynamicWhere.map(condition=>' AND ('+condition+')').join('')} ORDER BY delivery_date,id LIMIT 2001) AS ids FROM workspace WHERE id=1`,values);
  if(result.rows[0].ids.length>2000)throw new ApiError(400,'SELECTION_LIMIT','Narrow the filters to 2,000 active orders or fewer.');
  return result.rows[0];
}

export async function listSourceOrders(
  pool: pg.Pool | pg.PoolClient,
  query: URLSearchParams,
  referenceDay = malaysiaDate(),
): Promise<SourceOrderPage> {
  const { values, where, dynamicWhere, requestedPage } = sourceListFilters(query);
  const today = referenceDay;
  if (!validDate(today)) throw new Error("Source list reference day must be a valid date.");
  values.push(requestedPage);
  const pageParameter = `$${values.length}`;
  const result = await pool.query<SourceListResult>(
    `WITH ${sourceListRowsCte(where, today)}, filtered AS (
       SELECT * FROM base${dynamicWhere.length ? ` WHERE ${dynamicWhere.join(" AND ")}` : ""}
     ), stats AS (
       SELECT count(*)::integer AS total,
         count(*) FILTER (WHERE production_status = 'pending')::integer AS planned,
         count(*) FILTER (WHERE production_status = 'running')::integer AS running,
         count(*) FILTER (WHERE production_status = 'stock-ready')::integer AS stock_ready,
         count(*) FILTER (WHERE production_status IN ('completed', 'external-complete'))::integer AS completed,
         count(*) FILTER (WHERE delivery_status = 'delivered')::integer AS delivered,
         count(*) FILTER (WHERE ${pickupOverdueSql()})::integer AS overdue
       FROM filtered
     )
     SELECT stats.*, LEAST(${pageParameter}::integer, GREATEST(1, CEIL(stats.total / 50.0)::integer)) AS page,
       COALESCE(page_rows.items, '[]'::jsonb) AS items
     FROM stats
     LEFT JOIN LATERAL (
       SELECT jsonb_agg(to_jsonb(selected) ORDER BY selected.delivery_date, selected.do_no, selected.material_code) AS items
       FROM (
         SELECT * FROM filtered ORDER BY delivery_date, do_no, material_code LIMIT 50
         OFFSET (LEAST(${pageParameter}::integer, GREATEST(1, CEIL(stats.total / 50.0)::integer)) - 1) * 50
       ) selected
     ) page_rows ON true`,
    values,
  );
  const row = result.rows[0];
  const items = row.items.map(item => toSummary(item, today));
  return {
    items, page: row.page, pageSize: 50, total: row.total,
    stats: { total: row.total, planned: row.planned, running: row.running, stockReady: row.stock_ready, completed: row.completed, delivered: row.delivered, overdue: row.overdue },
  };
}

export async function countSourceOrders(
  client: pg.Pool | pg.PoolClient,
  query: URLSearchParams,
  referenceDay: string,
): Promise<number> {
  const { values, where, dynamicWhere } = sourceListFilters(query);
  if (!validDate(referenceDay)) throw new Error("Source list reference day must be a valid date.");
  const result = await client.query<{ total: number }>(
    `WITH ${sourceListRowsCte(where, referenceDay)}, filtered AS (
       SELECT 1 FROM base${dynamicWhere.length ? ` WHERE ${dynamicWhere.join(" AND ")}` : ""}
     ) SELECT count(*)::integer AS total FROM filtered`,
    values,
  );
  return result.rows[0]?.total ?? 0;
}

function sourceListFilters(query: URLSearchParams): {
  values: unknown[];
  where: string[];
  dynamicWhere: string[];
  requestedPage: number;
} {
  validateSourceListQuery(query);
  const search = (query.get("search") ?? "").trim();
  const values: unknown[] = [];
  const where = ["o.workspace_id = 1"];
  const dynamicWhere: string[] = [];
  if (search) {
    values.push(`%${search}%`);
    dynamicWhere.push(`(do_no ILIKE $${values.length} OR order_context->>'originalDo' ILIKE $${values.length} OR order_context->>'origin' ILIKE $${values.length} OR material_code ILIKE $${values.length} OR fields->>'description' ILIKE $${values.length} OR fields->>'soldToParty' ILIKE $${values.length} OR fields->>'shipToParty' ILIKE $${values.length} OR fields->>'medication' ILIKE $${values.length} OR fields->>'fmrOmed' ILIKE $${values.length})`);
  }
  for (const [name, operator] of [["deliveryFrom", ">="], ["deliveryTo", "<="]] as const) {
    const value = query.get(name);
    if (value) { values.push(value); dynamicWhere.push(`delivery_date ${operator} $${values.length}::date`); }
  }
  const unit = query.get("unit");
  if (unit) { values.push(unit); where.push(`v.fields->>'unit' = $${values.length}`); }
  const deliveryStatus = query.get("deliveryStatus");
  if (deliveryStatus) {
    values.push(deliveryStatus);
    where.push(deliveryStatus === 'delivered'
      ? `(o.delivery_status=$${values.length} OR EXISTS(SELECT 1 FROM inventory_orders status_order WHERE status_order.source_order_id=o.id AND status_order.historical_status='out'))`
      : `(o.delivery_status=$${values.length} AND NOT EXISTS(SELECT 1 FROM inventory_orders status_order WHERE status_order.source_order_id=o.id AND status_order.historical_status='out'))`);
  }
  const importId = query.get("importId");
  if (importId) { values.push(importId); where.push(`o.latest_import_id = $${values.length}`); }
  const productionStatus = query.get("productionStatus");
  if (productionStatus) { values.push(productionStatus); dynamicWhere.push(`production_status = $${values.length}`); }
  const overdue = query.get("overdue");
  const pickupOverdue = pickupOverdueSql();
  const productionOverdue = `delivery_status <> 'delivered' AND COALESCE(planning_control,'active')='active' AND source_quantity>0 AND NOT ${readyForPickupSql()} AND current_delivery_lead_days < 0`;
  if (overdue === "true" || overdue === "pickup") dynamicWhere.push(`(${pickupOverdue})`);
  if (overdue === "production") dynamicWhere.push(`(${productionOverdue})`);
  if (overdue === "false") dynamicWhere.push(`NOT (COALESCE((${pickupOverdue}), false) OR COALESCE((${productionOverdue}), false))`);
  const view = query.get("view") ?? "all";
  if (view === "needs-production") {
    dynamicWhere.push(`delivery_status <> 'delivered' AND source_quantity > 0 AND (
      (is_inventory_tracked AND net_to_plan_scaled > 0) OR
      (NOT is_inventory_tracked AND source_net_to_plan_scaled > 0)
    )`);
  }
  if (view === "ready-pickup") {
    dynamicWhere.push(readyForPickupSql());
  }
  if (view === "needs-review") dynamicWhere.push("needs_review");
  const requestedPage = Number(query.get("page") ?? 1);
  return { values, where, dynamicWhere, requestedPage };
}

function readyForPickupSql(){
  // Legacy DONE records stay discoverable without a baseline, even while awaiting verification.
  return `(delivery_status <> 'delivered' AND COALESCE(planning_control,'active') NOT IN ('cancel','hold') AND source_quantity > 0 AND (
    (is_inventory_tracked AND planning_control='active' AND remaining_to_collect_scaled > 0 AND reserved_scaled >= remaining_to_collect_scaled) OR
    (NOT is_inventory_tracked AND production_status IN ('completed','external-complete'))
  ))`;
}
function pickupOverdueSql(){return readyForPickupSql()+" AND COALESCE(planning_control,'active')='active' AND current_days_outstanding > 1";}

function sourceListRowsCte(where: string[], today: string): string {
  return `${inventoryProgressCtes()}, base AS (
       SELECT o.id, o.latest_version, o.latest_import_id AS import_id, i.file_name, i.as_of_date::text AS as_of_date,
         CASE WHEN ip.historical_status='out' THEN 'delivered' ELSE o.delivery_status END AS delivery_status,
         o.delivery_source, o.delivery_recorded_at, o.delivery_reason,
         (o.needs_review OR EXISTS(SELECT 1 FROM source_order_discrepancies d WHERE d.source_order_id=o.id AND d.status='pending') OR ${sourcePlanningMismatchSql()} OR
           (COALESCE(ip.is_inventory_tracked, false) AND COALESCE(ip.inventory_needs_review, false))) AS needs_review,
         o.updated_at, o.manual_notes, o.order_context,
         ${effectiveFieldsSql()} AS fields, j.id AS job_id, j.status AS job_status, j.source_order_version AS job_source_version,
         j.source_snapshot AS job_source_snapshot,
         ${effectiveDeliveryDateSql()} AS delivery_date, o.do_no, o.material_code,
         COALESCE((v.fields->>'quantity')::numeric, 0) AS source_quantity,
         COALESCE(ip.is_inventory_tracked, false) AS is_inventory_tracked,
         ip.planning_control,ip.planning_control_reason,
         COALESCE(ip.net_to_plan_scaled, 0) AS net_to_plan_scaled,
         ${sourceNetToPlanSql()} AS source_net_to_plan_scaled,
         COALESCE(ip.reserved_scaled, 0) AS reserved_scaled,
         COALESCE(ip.remaining_to_collect_scaled, 0) AS remaining_to_collect_scaled,
         ip.inventory_unit,
         ${productionStatusSql()} AS production_status,
         (${effectiveDeliveryDateSql()} - '${today}'::date)::integer AS current_delivery_lead_days,
         CASE WHEN o.delivery_status='delivered' OR ip.historical_status='out' THEN 0 ELSE GREATEST(0, ('${today}'::date - ${effectiveDeliveryDateSql()})::integer + 1) END AS current_days_outstanding
       FROM source_orders o
       JOIN source_order_versions v ON v.source_order_id = o.id AND v.version = o.latest_version
       JOIN source_imports i ON i.id = o.latest_import_id
       LEFT JOIN LATERAL (SELECT j.id,j.status,j.payload,a.source_order_version,a.source_snapshot FROM job_source_allocations a JOIN jobs j ON j.id=a.job_id WHERE a.source_order_id=o.id AND j.workspace_id=1 AND j.status<>'cancelled' ORDER BY j.ordinal DESC LIMIT 1) j ON true
       LEFT JOIN source_allocation_progress sp ON sp.source_order_id=o.id
       LEFT JOIN inventory_progress ip ON ip.source_order_id = o.id
       WHERE ${where.join(" AND ")}
     )`;
}

export async function getSourceOrder(pool: pg.Pool, id: string): Promise<SourceOrderDetail | null> {
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    inTransaction = true;
    const rows = await client.query<SourceDbView>(sourceViewSql("o.workspace_id = 1 AND o.id = $1"), [id]);
    if (!rows.rowCount) {
      await client.query("COMMIT");
      inTransaction = false;
      return null;
    }
    const versions = await client.query<{ version: number; import_id: string; created_at: Date | string; fields: SourceOrderFields; version_total: string }>(
      `SELECT version, import_id, created_at, fields, count(*) OVER ()::text AS version_total
         FROM source_order_versions WHERE source_order_id = $1 ORDER BY version DESC LIMIT 200`,
      [id],
    );
    const result: SourceOrderDetail = {
      ...toSummary(rows.rows[0], malaysiaDate()),
      versionTotal: Number(versions.rows[0]?.version_total ?? 0),
      versions: versions.rows.map(row => ({ version: row.version, importId: row.import_id, importedAt: new Date(row.created_at).toISOString(), fields: row.fields })),
    };
    await client.query("COMMIT");
    inTransaction = false;
    return result;
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function clearSourceData(client: pg.PoolClient): Promise<void> {
  await client.query("DELETE FROM job_source_allocations WHERE job_id IN (SELECT id FROM jobs WHERE workspace_id=1)");
  await client.query("UPDATE jobs SET source_order_id = NULL WHERE workspace_id = 1 AND source_order_id IS NOT NULL");
  await client.query("DELETE FROM source_order_versions WHERE source_order_id IN (SELECT id FROM source_orders WHERE workspace_id = 1)");
  await client.query("DELETE FROM source_orders WHERE workspace_id = 1");
  await client.query("DELETE FROM source_imports WHERE workspace_id = 1");
}

interface SourceDbView {
  production_status?: SourceOrderSummary["productionStatus"];
  id: string; latest_version: number; import_id: string; file_name: string; as_of_date: string | Date;
  delivery_status: "pending" | "delivered"; delivery_source: "import" | "manual" | null;
  delivery_recorded_at: string | Date | null; delivery_reason: string | null; needs_review: boolean; updated_at: string | Date;
  fields: SourceOrderFields; job_id: string | null; job_status: Job["status"] | null; job_source_version: number | null;
  job_source_snapshot: Job["sourceSnapshot"] | null;
  is_inventory_tracked?: boolean;
  net_to_plan_scaled?: string | number;
  source_net_to_plan_scaled?: string | number;
  inventory_unit?: "MT" | "Bags" | null;
  planning_control?: 'active'|'hold'|'cancel'|'review'|null;
  planning_control_reason?: string|null;
  manual_notes: string;
  order_context: SourceOrderSummary["orderContext"];
}

interface SourceListResult {
  total: number; planned: number; running: number; stock_ready: number; completed: number; delivered: number; overdue: number;
  page: number; items: SourceDbView[];
}

function sourceViewSql(where: string): string {
  return `WITH ${inventoryProgressCtes()}
    SELECT o.id, o.latest_version, o.latest_import_id AS import_id, i.file_name, i.as_of_date::text AS as_of_date,
    CASE WHEN ip.historical_status='out' THEN 'delivered' ELSE o.delivery_status END AS delivery_status,
    o.delivery_source, o.delivery_recorded_at, o.delivery_reason,
    (o.needs_review OR EXISTS(SELECT 1 FROM source_order_discrepancies d WHERE d.source_order_id=o.id AND d.status='pending') OR ${sourcePlanningMismatchSql()} OR
      (COALESCE(ip.is_inventory_tracked, false) AND COALESCE(ip.inventory_needs_review, false))) AS needs_review,
    o.updated_at, o.manual_notes, o.order_context,
    ${effectiveFieldsSql()} AS fields, ${productionStatusSql()} AS production_status, j.id AS job_id, j.status AS job_status, j.source_order_version AS job_source_version,
    j.source_snapshot AS job_source_snapshot,
    COALESCE(ip.is_inventory_tracked, false) AS is_inventory_tracked,
    ip.planning_control,ip.planning_control_reason,
    COALESCE(ip.net_to_plan_scaled, 0) AS net_to_plan_scaled,
    ${sourceNetToPlanSql()} AS source_net_to_plan_scaled,
    ip.inventory_unit
    FROM source_orders o
    JOIN source_order_versions v ON v.source_order_id = o.id AND v.version = o.latest_version
    JOIN source_imports i ON i.id = o.latest_import_id
    LEFT JOIN LATERAL (SELECT j.id,j.status,j.payload,a.source_order_version,a.source_snapshot FROM job_source_allocations a JOIN jobs j ON j.id=a.job_id WHERE a.source_order_id=o.id AND j.workspace_id=1 AND j.status<>'cancelled' ORDER BY j.ordinal DESC LIMIT 1) j ON true
    LEFT JOIN source_allocation_progress sp ON sp.source_order_id=o.id
    LEFT JOIN inventory_progress ip ON ip.source_order_id=o.id
    WHERE ${where} ORDER BY ${effectiveDeliveryDateSql()}, o.do_no, o.material_code`;
}


function productionStatusSql():string {
  const stockCovered=`EXISTS(SELECT 1 FROM inventory_orders io LEFT JOIN inventory_reservations ir ON ir.source_order_id=io.source_order_id WHERE io.source_order_id=o.id AND io.ordered_quantity_scaled>0 AND io.ordered_quantity_scaled<=COALESCE(ir.quantity_scaled,0)+COALESCE((SELECT sum(-l.quantity_delta_scaled) FROM inventory_ledger l WHERE l.source_order_id=o.id AND (l.movement_type='dispatch' OR (l.movement_type='reversal' AND l.reverses_movement_id IN (SELECT id FROM inventory_ledger WHERE movement_type='dispatch')))),0))`;
  return `CASE WHEN EXISTS(SELECT 1 FROM inventory_orders io WHERE io.source_order_id=o.id AND EXISTS(SELECT 1 FROM inventory_imports WHERE included_baseline)) THEN
    CASE WHEN o.delivery_status='delivered' OR EXISTS(SELECT 1 FROM inventory_orders io WHERE io.source_order_id=o.id AND io.historical_status IN ('done','out')) THEN 'external-complete'
      WHEN EXISTS(SELECT 1 FROM job_source_allocations a JOIN jobs active ON active.id=a.job_id WHERE a.source_order_id=o.id AND active.status='running') THEN 'running'
      WHEN EXISTS(SELECT 1 FROM job_source_allocations a JOIN jobs active ON active.id=a.job_id WHERE a.source_order_id=o.id AND active.status='pending') THEN 'pending'
      WHEN COALESCE(sp.has_completed,false) AND ${stockCovered} THEN 'completed'
      WHEN ${stockCovered} THEN 'stock-ready' ELSE 'unplanned' END
    ELSE CASE
      WHEN COALESCE(sp.has_running,false) THEN 'running'
      WHEN COALESCE(sp.has_pending,false) THEN 'pending'
      WHEN ${sourceNetToPlanSql()}=0 AND COALESCE(sp.has_completed,false) THEN 'completed'
      WHEN o.delivery_status='delivered' OR upper(btrim(v.fields->>'remark'))='DONE' THEN 'external-complete'
      ELSE 'unplanned' END END`;
}

function sourceNetToPlanSql(): string {
  return `CASE WHEN o.delivery_status='delivered' OR upper(btrim(v.fields->>'remark'))='DONE' THEN 0::bigint ELSE GREATEST(0,
    round(CASE WHEN o.order_context ? 'actualBags' THEN (o.order_context->>'actualBags')::numeric WHEN o.order_context ? 'actualMt' THEN COALESCE((o.order_context->>'actualMt')::numeric,0) ELSE COALESCE((v.fields->>'quantity')::numeric,0) END * CASE WHEN v.fields->>'unit'='MT' THEN 1000 ELSE 1 END)::bigint
    - COALESCE(sp.committed_scaled,0)) END`;
}

function sourcePlanningMismatchSql(): string {
  return `(j.source_snapshot IS NOT NULL AND (
    (j.source_snapshot->>'doNo' IS DISTINCT FROM v.fields->>'doNo' AND
      j.source_snapshot->>'doNo' IS DISTINCT FROM o.order_context->>'originalDo') OR
    j.source_snapshot->>'materialCode' IS DISTINCT FROM v.fields->>'materialCode' OR
    j.source_snapshot->>'description' IS DISTINCT FROM v.fields->>'description' OR
    j.source_snapshot->'quantity' IS DISTINCT FROM v.fields->'quantity' OR
    j.source_snapshot->>'unit' IS DISTINCT FROM v.fields->>'unit'
  ))`;
}

function effectiveDeliveryDateSql(): string {
  return `COALESCE(ip.inventory_due_date, (v.fields->>'deliveryDate')::date)`;
}

function effectiveFieldsSql(): string {
  return `(v.fields || CASE WHEN ip.source_order_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
    'deliveryDate', ${effectiveDeliveryDateSql()}::text,
    'medication', COALESCE(ip.inventory_medication, ''),
    'fmrOmed', COALESCE(ip.inventory_fmr_omed, '')
  ) END)`;
}

/**
 * Inventory order progress is calculated from the same persisted facts as
 * getOrderProgress: reservations already include received production, while
 * scheduled quantity only includes the unreceived balance of active cards.
 */
function inventoryProgressCtes(): string {
  return `source_job_actuals AS (
      SELECT job.id,
        CASE WHEN min(allocation.source_snapshot->>'unit')='Bags' THEN
          COALESCE(round(COALESCE((job.payload->>'actualQuantityMt')::numeric,0)*1000 /
            NULLIF(COALESCE((job.payload->>'bagWeightKgSnapshot')::numeric,
              (SELECT (settings->>'bagWeightKg')::numeric FROM workspace WHERE id=1)),0)),0)::bigint
        ELSE round(COALESCE((job.payload->>'actualQuantityMt')::numeric,0)*1000)::bigint END AS actual_scaled
      FROM jobs job
      JOIN job_source_allocations allocation ON allocation.job_id=job.id
      WHERE job.workspace_id=1 AND job.status='completed'
      GROUP BY job.id,job.payload
    ), source_allocation_progress AS (
      SELECT allocation.source_order_id,
        COALESCE(sum(CASE
          WHEN job.status IN ('pending','running') THEN allocation.planned_quantity_scaled
          WHEN job.status='completed' THEN LEAST(allocation.planned_quantity_scaled,GREATEST(0,
            actual.actual_scaled-COALESCE((SELECT sum(prior.planned_quantity_scaled)
              FROM job_source_allocations prior
              WHERE prior.job_id=allocation.job_id AND prior.ordinal<allocation.ordinal),0)))
          ELSE 0 END),0)::bigint AS committed_scaled,
        bool_or(job.status='pending') AS has_pending,
        bool_or(job.status='running') AS has_running,
        bool_or(job.status='completed') AS has_completed
      FROM job_source_allocations allocation
      JOIN jobs job ON job.id=allocation.job_id AND job.workspace_id=1 AND job.status<>'cancelled'
      LEFT JOIN source_job_actuals actual ON actual.id=job.id
      GROUP BY allocation.source_order_id
    ), inventory_enabled AS (
      SELECT EXISTS(SELECT 1 FROM inventory_imports WHERE workspace_id = 1 AND included_baseline) AS enabled
    ), inventory_movement_totals AS (
      SELECT l.source_order_id,
        COALESCE(sum(CASE WHEN l.movement_type='dispatch' THEN -l.quantity_delta_scaled
          WHEN l.movement_type='reversal' AND original.movement_type='dispatch' THEN -l.quantity_delta_scaled ELSE 0 END),0)::bigint AS delivered_scaled
      FROM inventory_ledger l
      LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id
      WHERE l.workspace_id=1 AND l.source_order_id IS NOT NULL
      GROUP BY l.source_order_id
    ), inventory_job_production AS (
      SELECT l.job_id,l.source_order_id,
        COALESCE(sum(CASE WHEN l.movement_type='production' THEN l.quantity_delta_scaled
          WHEN l.movement_type='reversal' AND original.movement_type='production' THEN l.quantity_delta_scaled ELSE 0 END),0)::bigint AS produced_scaled
      FROM inventory_ledger l
      LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id
      WHERE l.workspace_id=1 AND l.job_id IS NOT NULL
      GROUP BY l.job_id,l.source_order_id
    ), inventory_scheduled AS (
      SELECT io.source_order_id,
        COALESCE(sum(GREATEST(0,
          allocation.planned_quantity_scaled
          - COALESCE(posted.produced_scaled,0))),0)::bigint AS scheduled_scaled
      FROM inventory_orders io
      JOIN inventory_items item ON item.id=io.item_id
       JOIN job_source_allocations allocation ON allocation.source_order_id=io.source_order_id
       JOIN jobs job ON job.workspace_id=1 AND job.id=allocation.job_id AND job.status IN ('pending','running')
      LEFT JOIN inventory_job_production posted ON posted.job_id=job.id AND posted.source_order_id=io.source_order_id
      WHERE io.workspace_id=1
      GROUP BY io.source_order_id
    ), inventory_progress_core AS (
      SELECT io.source_order_id, item.unit AS inventory_unit, enabled.enabled AS is_inventory_tracked,
        io.historical_status, io.needs_review AS configured_needs_review,io.planning_control,io.planning_control_reason,
        io.due_date AS inventory_due_date, io.medication AS inventory_medication, io.fmr_omed AS inventory_fmr_omed,
        io.ordered_quantity_scaled::bigint AS ordered_scaled,
        COALESCE(reservation.quantity_scaled,0)::bigint AS reserved_scaled,
        CASE WHEN io.historical_status='out' THEN io.ordered_quantity_scaled::bigint
          ELSE COALESCE(movement.delivered_scaled,0)::bigint END AS delivered_scaled,
        COALESCE(scheduled.scheduled_scaled,0)::bigint AS scheduled_scaled
      FROM inventory_orders io
      JOIN inventory_items item ON item.id=io.item_id
      CROSS JOIN inventory_enabled enabled
      LEFT JOIN inventory_reservations reservation ON reservation.source_order_id=io.source_order_id
      LEFT JOIN inventory_movement_totals movement ON movement.source_order_id=io.source_order_id
      LEFT JOIN inventory_scheduled scheduled ON scheduled.source_order_id=io.source_order_id
      WHERE io.workspace_id=1
    ), inventory_progress AS (
      SELECT core.*,
        GREATEST(0, core.ordered_scaled-core.delivered_scaled) AS remaining_to_collect_scaled,
        GREATEST(0,
          CASE WHEN core.historical_status='done' THEN 0
            ELSE GREATEST(0,core.ordered_scaled-core.delivered_scaled-core.reserved_scaled) END
          - GREATEST(0,core.scheduled_scaled)) AS net_to_plan_scaled,
        (core.configured_needs_review OR
          (core.historical_status='done' AND core.reserved_scaled<GREATEST(0,core.ordered_scaled-core.delivered_scaled))) AS inventory_needs_review
      FROM inventory_progress_core core
    )`;
}

function toSummary(row: SourceDbView, today: string): SourceOrderSummary {
  const asOfDate = row.as_of_date instanceof Date ? row.as_of_date.toISOString().slice(0, 10) : String(row.as_of_date).slice(0, 10);
  const productionStatus = row.production_status ?? row.job_status ?? (row.delivery_status === "delivered" || row.fields.remark.trim().toUpperCase()==='DONE' ? "external-complete" : "unplanned");
  const netToPlan = row.is_inventory_tracked
    ? Number(row.net_to_plan_scaled ?? 0) / (row.inventory_unit === "MT" ? 1_000 : 1)
    : Number(row.source_net_to_plan_scaled ?? 0) / (row.fields.unit === "MT" ? 1_000 : 1);
  return {
    id: row.id,
    version: row.latest_version,
    importId: row.import_id,
    importFileName: row.file_name,
    importAsOfDate: asOfDate,
    manualNotes: row.manual_notes,
    ...(row.order_context ? {orderContext:row.order_context} : {}),
    ...row.fields,
    effectivePlanningQuantity: row.order_context?.actualMt===null?null:(row.order_context?.actualBags??row.order_context?.actualMt??row.fields.quantity),
    deliveryStatus: row.delivery_status,
    deliverySource: row.delivery_source,
    deliveryRecordedAt: row.delivery_recorded_at ? new Date(row.delivery_recorded_at).toISOString() : null,
    deliveryReason: row.delivery_reason,
    productionStatus,
    netToPlan,
    inventoryTracked: Boolean(row.is_inventory_tracked),
    linkedJobId: row.job_id,
    currentDeliveryLeadDays: calendarDays(today, row.fields.deliveryDate),
    currentDaysOutstanding: row.delivery_status === 'delivered' ? 0 : Math.max(0, calendarDays(row.fields.deliveryDate, today) + 1),
    needsReview: row.needs_review || sourcePlanningMismatch(row.fields, row.job_source_snapshot),
    planningControl: row.planning_control ?? 'active',
    ...(row.planning_control_reason ? { planningControlReason: row.planning_control_reason } : {}),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function existingByKeys(client: pg.Pool | pg.PoolClient, rows: SourceOrderFields[]): Promise<Map<string, ExistingSourceRow>> {
  if (!rows.length) return new Map();
  const keys = rows.map(row => [row.doNo, row.materialCode]);
  const result = await client.query<ExistingSourceRow>(
    `SELECT o.id, o.latest_version, v.content_hash, v.fields, o.delivery_status, o.delivery_source, i.as_of_date::text AS as_of_date,
       io.medication AS inventory_medication, io.fmr_omed AS inventory_fmr_omed, io.due_date AS inventory_due_date,
       io.manual_medication, io.manual_fmr_omed, io.manual_due_date
       FROM source_orders o JOIN source_order_versions v ON v.source_order_id = o.id AND v.version = o.latest_version
      JOIN source_imports i ON i.id = o.latest_import_id
      LEFT JOIN inventory_orders io ON io.source_order_id = o.id
      JOIN jsonb_to_recordset($1::jsonb) AS k(do_no text, material_code text)
        ON lower(btrim(o.do_no)) = lower(btrim(k.do_no)) AND lower(btrim(o.material_code)) = lower(btrim(k.material_code))
      WHERE o.workspace_id = 1`,
    [JSON.stringify(keys.map(([do_no, material_code]) => ({ do_no, material_code })))],
  );
  return new Map(result.rows.map(row => [sourceKey(row.fields.doNo, row.fields.materialCode), row]));
}

function effectiveSourceFields(fields: SourceOrderFields, current: ExistingSourceRow): SourceOrderFields {
  return {
    ...fields,
    ...(current.manual_due_date && current.inventory_due_date
      ? { deliveryDate: dbDate(current.inventory_due_date) }
      : {}),
    // Inventory buckets remain operationally stable on later workbook imports,
    // even when they came from the baseline rather than a manual override.
    ...(current.inventory_medication !== null
      ? { medication: current.inventory_medication ?? current.fields.medication }
      : {}),
    ...(current.inventory_fmr_omed !== null
      ? { fmrOmed: current.inventory_fmr_omed ?? current.fields.fmrOmed }
      : {}),
  };
}

function effectiveIncomingSourceFields(
  fields: SourceOrderFields,
  current: ExistingSourceRow | undefined,
  annotation: SourceImportPreviewContext["annotations"][number] | undefined,
): SourceOrderFields {
  const retained = current ? effectiveSourceFields(fields, current) : { ...fields };
  if (!annotation) return retained;
  return {
    ...retained,
    ...(!current?.manual_medication ? { medication: annotation.medication } : {}),
    ...(!current?.manual_fmr_omed ? { fmrOmed: annotation.fmrOmed } : {}),
  };
}

function changedSourceFields(current: SourceOrderFields, candidate: SourceOrderFields): SourceOrderFieldName[] {
  return SOURCE_REVIEWABLE_FIELD_NAMES.filter(field => JSON.stringify(current[field]) !== JSON.stringify(candidate[field]));
}

function previewProtectedFields(current: ExistingSourceRow): SourceOrderFieldName[] {
  const protectedFields = new Set<SourceOrderFieldName>(SOURCE_IDENTITY_FIELDS);
  if (current.manual_due_date) protectedFields.add("deliveryDate");
  if (current.manual_medication) protectedFields.add("medication");
  if (current.manual_fmr_omed) protectedFields.add("fmrOmed");
  return [...protectedFields];
}

export async function insertVersion(client: pg.PoolClient, orderId: string, version: number, importId: string, fields: SourceOrderFields, hash: string, nowIso: string) {
  await client.query(
    `INSERT INTO source_order_versions(source_order_id, version, import_id, fields, content_hash, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6::timestamptz)`,
    [orderId, version, importId, JSON.stringify(fields), hash, nowIso],
  );
}

async function activeJobForSource(client: pg.PoolClient, sourceOrderId: string): Promise<{ id: string; status: Job["status"]; sourceSnapshot: Job["sourceSnapshot"] | null } | null> {
  const result = await client.query<{ id: string; status: Job["status"]; sourceSnapshot: Job["sourceSnapshot"] | null }>(
    `SELECT j.id,j.status,a.source_snapshot AS "sourceSnapshot"
       FROM job_source_allocations a JOIN jobs j ON j.id=a.job_id
      WHERE j.workspace_id=1 AND a.source_order_id=$1 AND j.status<>'cancelled'
      ORDER BY CASE WHEN j.status='completed' THEN 1 ELSE 0 END,j.ordinal DESC LIMIT 1`,
    [sourceOrderId],
  );
  return result.rows[0] ?? null;
}

function sourcePlanningMismatch(fields: SourceOrderFields, snapshot: Job["sourceSnapshot"] | null | undefined): boolean {
  return Boolean(snapshot && (
    snapshot.doNo !== fields.doNo || snapshot.materialCode !== fields.materialCode ||
    snapshot.description !== fields.description || snapshot.quantity !== fields.quantity || snapshot.unit !== fields.unit
  ));
}

export function fieldsHash(fields: SourceOrderFields): string {
  return createHash("sha256").update(canonicalJson(fields)).digest("hex");
}

export function reviewFieldsHash(fields: SourceOrderFields): string {
  return createHash("sha256").update(canonicalJson(Object.fromEntries(SOURCE_REVIEWABLE_FIELD_NAMES.map(
    field => [field, fields[field]],
  )))).digest("hex");
}

function semanticImportDigest(input: SourceImportInput): string {
  return createHash("sha256").update(canonicalJson({ sheetName: input.sheetName, asOfDate: input.asOfDate, rows: input.rows })).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const source = value as Record<string, unknown>;
  return `{${Object.keys(source).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(source[key])}`).join(",")}}`;
}

function sourceKey(doNo: string, materialCode: string): string {
  return `${doNo.trim().toLocaleUpperCase("en-US")}\u0000${materialCode.trim().toLocaleUpperCase("en-US")}`;
}

function validateSourceListQuery(query: URLSearchParams): void {
  const supported = new Set(["search", "deliveryFrom", "deliveryTo", "unit", "productionStatus", "deliveryStatus", "overdue", "importId", "view", "page"]);
  for (const [name] of query) if (!supported.has(name)) throw new ApiError(400, "INVALID_DATA_FILTER", `Data filter ${name} is not supported.`);
  const single = (name: string): string | null => {
    const values = query.getAll(name);
    if (values.length > 1) throw new ApiError(400, "INVALID_DATA_FILTER", `Data filter ${name} may only be supplied once.`);
    return values[0] ?? null;
  };
  const search = single("search");
  if (search !== null && search.length > 200) throw new ApiError(400, "INVALID_DATA_FILTER", "Data search must be 200 characters or fewer.");
  for (const name of ["deliveryFrom", "deliveryTo"] as const) {
    const value = single(name);
    if (value !== null && !validDate(value)) throw new ApiError(400, "INVALID_DATA_FILTER", `${name} must be a valid YYYY-MM-DD date.`);
  }
  enumFilter(single("unit"), new Set(["MT", "Bags"]), "unit");
  enumFilter(single("productionStatus"), new Set(["unplanned", "stock-ready", "external-complete", "pending", "running", "paused", "completed", "cancelled"]), "productionStatus");
  enumFilter(single("deliveryStatus"), new Set(["pending", "delivered"]), "deliveryStatus");
  enumFilter(single("overdue"), new Set(["true", "false", "production", "pickup"]), "overdue");
  enumFilter(single("view"), new Set(["all", "needs-production", "ready-pickup", "needs-review"]), "view");
  const importId = single("importId");
  if (importId !== null && (!importId.trim() || importId.length > 200)) throw new ApiError(400, "INVALID_DATA_FILTER", "importId must be nonblank text of 200 characters or fewer.");
  const page = single("page");
  if (page !== null && !/^[1-9]\d*$/.test(page)) throw new ApiError(400, "INVALID_DATA_FILTER", "page must be a positive integer.");
  if (page !== null && (!Number.isSafeInteger(Number(page)) || Number(page) > 1_000_000)) throw new ApiError(400, "INVALID_DATA_FILTER", "page is too large.");
  const from = query.get("deliveryFrom");
  const to = query.get("deliveryTo");
  if (from && to && from > to) throw new ApiError(400, "INVALID_DATA_FILTER", "deliveryFrom cannot be after deliveryTo.");
}

function enumFilter(value: string | null, allowed: ReadonlySet<string>, name: string): void {
  if (value !== null && !allowed.has(value)) throw new ApiError(400, "INVALID_DATA_FILTER", `${name} has an unsupported value.`);
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

export function appendEvent(state: AppState, nowIso: string, type: string, message: string): AppState {
  const event: HistoryEvent = { id: `event-${randomUUID()}`, at: nowIso, type, message };
  return { ...state, events: [...state.events, event] };
}

function malaysiaDate(): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function calendarDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

function dbDate(value: string | Date): string {
  return value instanceof Date
    ? `${value.getFullYear().toString().padStart(4, "0")}-${(value.getMonth() + 1).toString().padStart(2, "0")}-${value.getDate().toString().padStart(2, "0")}`
    : String(value).slice(0, 10);
}
