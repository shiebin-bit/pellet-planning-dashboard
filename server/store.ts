import {recordVersions,versionReview} from './versions';
import {signShift,transfers,transferItems} from './handover';
import { freeSlots } from '../src/domain/gaps';
import { applyOrderBatchImpact, getBoard } from '../src/domain/engine';
import { optimise } from '../src/domain/reoptimise';
import { createHash, randomUUID } from "node:crypto";
import {draftPlanningFloor} from '../src/domain/draftTiming';
export {draftPlanningFloor} from '../src/domain/draftTiming';
import type pg from "pg";
import { validateWorkspaceBackup } from "../src/domain/backup";
import { createMoveUndoEvent } from "../src/domain/audit";
import { executeCommand, type Command, type WorkspaceEnvelope } from "../src/domain/commands";
import { createSampleState } from "../src/domain/sample";
import type { AppState, HistoryEvent, Settings } from "../src/domain/types";
import { getJobSourceAllocations } from "../src/domain/jobSources";
import { ApiError } from "./errors";
import { clearPendingJobsForDay, getScheduledJobs } from "../src/domain/engine";
import { planInventoryDraft } from "../src/domain/inventoryPlanner";
import { buildCarryoverPlanningContext, clearDailyPlanning, exportDailyPlanning, reconcileContinuationReservation, restoreDailyPlanning } from './dailyPlanning';
import type { InventoryCommand, InventoryDraftRequest } from "../src/domain/inventoryTypes";
import type { SourceImportInput, SourceImportPreviewContext } from "../src/domain/sourceTypes";
import type { PortableSourceData, PortableSourceDataWithReviews } from "../src/domain/sourceTypes";
import type { PortableInventoryData, PortableWorkspaceBackupV4 } from "../src/domain/inventoryTypes";
import type { PortableProductionProgress, PortableWorkspaceBackupV5 } from "../src/domain/productionProgress";
import { clearInventoryData,clearInventoryBusinessData, exportBaselineHistory, exportInventoryData, exportSourceData, portableBackupV5, portableBackupV6, portableBackupV8, portableBackupV9,currentBackup, restoreBaselineHistory, restoreInventoryData, restoreSourceData, validatePortableBackupV3, validatePortableBackupV4, validatePortableBackupV5, validatePortableBackupV6, validatePortableBackupV7, validatePortableBackupV8, validatePortableBackupV9,validateCurrentBackup } from "./sourceBackup";
import {
  clearSourceData,
  createJobFromSource,
  createJobFromSources,
  getSourceOrder,
  listSourceOrders, selectOrderIds,
  setDeliveryStatus,
  setOrderNotes,
} from "./sourceData";
import { executeSourceImportReview, getSourceImportReview, listSourceImportReviews } from "./sourceReview";
import {
  buildPlanningDemand,
  jobProductionTotal,
  jobProductionTotalsBySource,
  validateInventoryJobs,
  executeInventoryCommand,
  getInventorySnapshot, collectionReport,
  getProductionSummary,
  getOrderProgress, getOrderIndex,
  listDailyStock,
  listLedger,
  listOrderJournal,
  recalculateReservations,
} from "./inventory";
import { clearProductionProgress, exportProductionProgress, getProductionProgress, restoreProductionProgress } from "./productionProgress";
import { getOperationsSummary } from "./operationsSummary";
import type { DailyReportInput } from "../src/domain/dailyImport";
import { importDailyReports, listSourceOrderObservations, previewDailyReports, setPlanningControl } from "./dailyImport";
import { editOrder, quickEditOrders, reviewSchedule } from './orderEdits';
import { verifyOrder } from './manualOrders';
import { appendEvent as appendOrderEvent } from './sourceData';
import { pasteOrders, createManualOrder, importNextDaySourceBatch, previewNextDaySourceImport, readSapImportContext } from './nextDayImport';
import type { PortableBaselineHistory } from "../src/domain/dailyImport";
import type { PortableWorkspaceBackupV6, PortableWorkspaceBackupV7, PortableWorkspaceBackupV8, PortableWorkspaceBackupV9,PortableCurrentBackup } from "../src/domain/baselineBackup";
import type { PortableDailyPlanning } from '../src/domain/dailyPlanning';
import type { HandoverQuery } from './handover';
import type { PortableHandoverData } from '../src/domain/handover';
import { clearHandoverData, createHandoverNote, exportHandoverData, listHandoverNotes, resolveHandoverNote, restoreHandoverData } from './handover';

export interface CommandActor {
  id: string;
  username: string;
  role: "admin" | "viewer";
}

interface WorkspaceRow {
  revision: string;
  is_demo: boolean;
  settings: unknown;
  catalog: unknown;
  previous_backup: unknown | null;
  previous_source_backup: unknown | null;
  previous_inventory_backup: unknown | null;
  previous_production_progress_backup: unknown | null;
  previous_baseline_history_backup: unknown | null;
  previous_daily_planning_backup:unknown|null;
  previous_handover_backup:unknown|null;
  undo_state: unknown | null;
  undo_revision: string | null;
  updated_at: Date | string;
}

interface LoadedWorkspace {
  state: AppState;
  revision: number;
  isDemo: boolean;
  previousBackup: AppState | null;
  previousSourceBackup: PortableSourceDataWithReviews | null;
  previousInventoryBackup: PortableInventoryData | null;
  previousProductionProgressBackup: PortableProductionProgress | null;
  previousBaselineHistoryBackup: PortableBaselineHistory | null;
  previousDailyPlanningBackup:PortableDailyPlanning|null;
  previousHandoverBackup:PortableHandoverData|null;
  undoState: AppState | null;
  undoRevision: number | null;
  updatedAt: string;
}

async function refreshLinkedReservations(client:pg.PoolClient,nowIso:string) {
  const linked = await client.query(`SELECT 1 FROM inventory_ledger
    WHERE source_order_id IS NOT NULL AND movement_type='production' LIMIT 1`);
  return Boolean(linked.rowCount) && await recalculateReservations(client,nowIso);
}

export class WorkspaceStore {
  constructor(private readonly pool: pg.Pool) {}

  async initialize(defaultSettings: Settings): Promise<void> {
    const settings = validateWorkspaceBackup({ schemaVersion: 2, catalog: [], jobs: [], settings: defaultSettings, events: [] }).settings;
    await this.pool.query(
      `INSERT INTO workspace(id, revision, is_demo, settings, updated_at)
       VALUES (1, 0, false, $1::jsonb, now())
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(settings)],
    );

    // Repair derived reservations on upgrade without replaying any production.
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM workspace WHERE id=1 FOR UPDATE');
      const updatedAt = new Date().toISOString();
      if (await refreshLinkedReservations(client,updatedAt)) {
        await client.query(`UPDATE workspace SET revision=revision+1, updated_at=$1,
          undo_state=NULL, undo_revision=NULL WHERE id=1`,[updatedAt]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async health(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async getAttention(){
    const {counts,freshness,asOfDate,revision}=await getOperationsSummary(this.pool,true);
    return {revision,asOfDate,freshness,counts:{shortThroughToday:counts.overdueToPlan,stockShortages:counts.stockShortages,pendingImportReviews:counts.pendingImportReviews}};
  }
  async getOperationsSummary() { return getOperationsSummary(this.pool); }
  async previewDailyReports(reports: DailyReportInput[]) { return previewDailyReports(this.pool, reports); }
  async getSourceOrderObservations(id: string) { return listSourceOrderObservations(this.pool, id); }
  async getSapImportContext() { return readSapImportContext(this.pool); }
  async shiftReview(date:string,versions=false,target?:number,base?:number){
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const current=await loadWorkspace(client,false);
      const result=versions?(await versionReview(client,current,date,target,base)).preview:
        {revision:current.revision,items:await transferItems(client,current.state,date),transfers:await transfers(client,date)};
      await client.query('COMMIT');
      return result;
    }catch(e){await client.query('ROLLBACK').catch(()=>undefined);throw e;}finally{client.release();}
  }

  async listHandoverNotes(query:HandoverQuery) {
    const client=await this.pool.connect();
    try{await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');const current=await loadWorkspace(client,false);const result=await listHandoverNotes(client,current.revision,query);await client.query('COMMIT');return result;}
    catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }

  async previewSourceImport(input: SourceImportInput, _context?: SourceImportPreviewContext) { return previewNextDaySourceImport(this.pool, input); }
  async selectOrderIds(query:URLSearchParams){return selectOrderIds(this.pool,query);}
  async listSourceOrders(query: URLSearchParams) { return listSourceOrders(this.pool, query); }
  async getSourceOrder(id: string) { return getSourceOrder(this.pool, id); }
  async listSourceImportReviews(query: URLSearchParams) { return listSourceImportReviews(this.pool, query); }
  async getSourceImportReview(id: string) { return getSourceImportReview(this.pool, id); }
  async getInventory() { return getInventorySnapshot(this.pool); }
  async getInventoryProductionSummary(date: string) {
    const client = await this.pool.connect();
    let inTransaction = false;
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      inTransaction = true;
      const current = await loadWorkspace(client, false);
      const result = await getProductionSummary(client, date, current.revision);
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
  async getJobProduction(jobId:string) {
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const current=await loadWorkspace(client,false),job=current.state.jobs.find(row=>row.id===jobId);
      if(!job)throw new ApiError(404,"JOB_NOT_FOUND","Production card not found.");
      const total=await jobProductionTotal(client,jobId);
      const orderTotals=await jobProductionTotalsBySource(client,jobId);
      await client.query("COMMIT");
      return {total:job.mode==="bags"?total:total/1000,unit:job.mode==="bags"?"Bags":"MT",orderTotals:orderTotals.map(row=>({sourceOrderId:row.sourceOrderId,total:job.mode==="bags"?row.total:row.total/1000}))};
    }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
  }
  async readinessHistory(from:string,to:string) {
    // Only classify dates backed by the ledger. A late collection alone cannot establish late production.
    const result=await this.pool.query<{due:string;classification:string;count:number}>(`
      WITH receipts AS (
        SELECT m.source_order_id, m.movement_type, m.occurred_on,
          m.quantity_delta_scaled+coalesce(sum(r.quantity_delta_scaled),0) AS net
        FROM inventory_ledger m LEFT JOIN inventory_ledger r ON r.reverses_movement_id=m.id AND r.movement_type='reversal'
        WHERE m.workspace_id=1 AND m.source_order_id IS NOT NULL AND m.movement_type IN ('production','dispatch')
        GROUP BY m.id
      ), coverage AS (
        SELECT i.source_order_id, i.due_date AS due, i.ordered_quantity_scaled AS qty,
          i.use_existing_stock AS use_stock,
          coalesce(sum(a.net) FILTER(WHERE a.movement_type='production'),0) AS produced,
          coalesce(sum(a.net) FILTER(WHERE a.movement_type='production' AND a.occurred_on<=i.due_date),0) AS made,
          coalesce(-sum(a.net) FILTER(WHERE a.movement_type='dispatch' AND a.occurred_on<=i.due_date),0) AS collected,
          coalesce(-sum(a.net) FILTER(WHERE a.movement_type='dispatch'),0) AS dispatched,
          coalesce(r.quantity_scaled,0) AS reserved,
          (r.updated_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS last_change
        FROM inventory_orders i LEFT JOIN receipts a ON a.source_order_id=i.source_order_id
        LEFT JOIN inventory_reservations r ON r.source_order_id=i.source_order_id
        WHERE i.workspace_id=1 AND i.planning_control='active' AND i.historical_status='pending'
          AND i.due_date BETWEEN $1::date AND $2::date AND i.due_date < (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
        GROUP BY i.source_order_id,i.due_date,i.ordered_quantity_scaled,i.use_existing_stock,r.quantity_scaled,r.updated_at
      )
      SELECT due::text, CASE
        WHEN made>=qty OR collected+CASE WHEN last_change<=due THEN reserved ELSE 0 END>=qty THEN 'onTime'
        WHEN dispatched+reserved<qty THEN 'short'
        WHEN NOT use_stock AND produced>=qty AND made<qty THEN 'late'
        ELSE 'unknown' END AS classification, count(*)::integer AS count
      FROM coverage GROUP BY 1,2`,[from,to]);
    return result.rows;
  }

  async getOrderIndex() {return getOrderIndex(this.pool);}
  async collectionReport(from:string,to:string){return collectionReport(this.pool,from,to);}
  async getInventoryOrders() {
    const current = await this.getWorkspace();
    return getOrderProgress(this.pool, current.state);
  }
  async getInventoryDaily(date?: string) {
    return listDailyStock(this.pool,date);
  }
  async getInventoryOrderJournal(sourceOrderId: string) {
    return (await listOrderJournal(this.pool,sourceOrderId)).filter(row => row.sourceOrderId === sourceOrderId);
  }
  async getInventoryLedger(limit?: number, itemId?: string) { return listLedger(this.pool, limit, itemId); }
  async getProductionProgress(jobIds: string[]) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const loaded = await loadWorkspace(client, false);
      const result = await getProductionProgress(client, loaded.state, loaded.revision, jobIds);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
  async previewInventoryDraft(input: InventoryDraftRequest, compare = false) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const loaded = await loadWorkspace(client, false);
      const nowIso = new Date().toISOString();
      const demand = await buildPlanningDemand(client, loaded.state, input, nowIso);
      const carryover = await buildCarryoverPlanningContext(client,loaded.state,nowIso);
      // Leave a short, rounded review window before current-day work starts.
      // The commit path rejects drafts after that start instead of silently
      // shifting a full line beyond the end of its working day.
      // Compare the same read-only snapshot, including the release floor and carryover queue.
      const plan = (request: InventoryDraftRequest) => ({
        ...planInventoryDraft(loaded.state, demand, request, loaded.revision, draftPlanningFloor(nowIso), carryover),
        generatedAt: nowIso,
      });
      const result = compare ? (["orders-first", "preference", "balanced"] as const).map(planningMode => plan({ ...input, planningMode })) : plan(input);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
  async recentManualOrders(username: string) {
    // Use the original entry, even if a later SAP version has a different customer label.
    const {rows} = await this.pool.query<{customer:string;itemId:string}>(`
      SELECT v.fields->>'soldToParty' AS customer, i.item_id AS "itemId"
      FROM source_orders o JOIN inventory_orders i ON i.source_order_id=o.id
      JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=1
      WHERE o.workspace_id=1 AND o.order_context->>'origin' IN ('Manual','WhatsApp')
        AND o.order_context->>'enteredBy'=$1
      ORDER BY v.created_at DESC,o.id LIMIT 24`,[username]);
    return rows;
  }

  async previewReoptimisation(date:string){
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const current=await loadWorkspace(client,false);
      const {review}=await reviewPositions(client,current,date,new Date().toISOString());
      await client.query('COMMIT');
      return review;
    }catch(error){await client.query('ROLLBACK');throw error;}
    finally{client.release();}
  }

  async listSourceImports() {
    const result = await this.pool.query<{ id: string; file_name: string; as_of_date: string | Date; imported_at: string | Date; row_count: number }>(
      "SELECT id, file_name, as_of_date::text AS as_of_date, imported_at, row_count FROM source_imports WHERE workspace_id = 1 ORDER BY imported_at DESC",
    );
    return result.rows.map(row => ({ id: row.id, fileName: row.file_name, asOfDate: String(row.as_of_date).slice(0, 10), importedAt: new Date(row.imported_at).toISOString(), rowCount: row.row_count }));
  }

  async getPortableBackup(): Promise<PortableCurrentBackup> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const loaded = await loadWorkspace(client, false);
      const sourceData = await exportSourceData(client);
      const result = currentBackup(stripContinuationProjection(loaded.state), sourceData, await exportInventoryData(client), await exportProductionProgress(client), await exportBaselineHistory(client),await exportDailyPlanning(client),await exportHandoverData(client));
      assertPortableBackupSize(result);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async getPreviousPortableBackup(): Promise<PortableWorkspaceBackupV5 | PortableWorkspaceBackupV6 | PortableWorkspaceBackupV8 | PortableWorkspaceBackupV9|PortableCurrentBackup | null> {
    const current = await this.getWorkspaceWithPreviousSource();
    if (!current.previousBackup) return null;
    const result = current.previousBaselineHistoryBackup
      ? current.previousDailyPlanningBackup?(current.previousHandoverBackup?currentBackup(stripContinuationProjection(current.previousBackup), current.previousSourceBackup ?? emptySourceData(), current.previousInventoryBackup ?? emptyInventoryData(), current.previousProductionProgressBackup ?? emptyProductionProgress(), current.previousBaselineHistoryBackup,current.previousDailyPlanningBackup,current.previousHandoverBackup):portableBackupV8(stripContinuationProjection(current.previousBackup), current.previousSourceBackup ?? emptySourceData(), current.previousInventoryBackup ?? emptyInventoryData(), current.previousProductionProgressBackup ?? emptyProductionProgress(), current.previousBaselineHistoryBackup,current.previousDailyPlanningBackup))
      : portableBackupV6(current.previousBackup, current.previousSourceBackup ?? emptySourceData(), current.previousInventoryBackup ?? emptyInventoryData(), current.previousProductionProgressBackup ?? emptyProductionProgress(), current.previousBaselineHistoryBackup)
      : portableBackupV5(current.previousBackup, current.previousSourceBackup ?? emptySourceData(), current.previousInventoryBackup ?? emptyInventoryData(), current.previousProductionProgressBackup ?? emptyProductionProgress());
    assertPortableBackupSize(result);
    return result;
  }

  private async getWorkspaceWithPreviousSource(): Promise<LoadedWorkspace> {
    const client = await this.pool.connect();
    let inTransaction = false;
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      inTransaction = true;
      const loaded = await loadWorkspace(client, false);
      await client.query("COMMIT");
      inTransaction = false;
      return loaded;
    } catch (error) {
      if (inTransaction) await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async getWorkspace(): Promise<WorkspaceEnvelope> {
    const client = await this.pool.connect();
    let inTransaction = false;
    try {
      await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
      inTransaction = true;
      const result = envelope(await loadWorkspace(client, false));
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

  async execute(expectedRevision: number, commandId: string, command: Command, actor?: CommandActor): Promise<WorkspaceEnvelope> {
    const payloadHash = hashCommand(command);
    const client = await this.pool.connect();
    let inTransaction = false;
    try {
      await client.query("BEGIN");
      inTransaction = true;
      if (actor) {
        const authorization = await client.query<{ role: string; active: boolean; must_change_password: boolean }>(
          "SELECT role,active,must_change_password FROM auth_users WHERE id=$1 FOR SHARE",
          [actor.id],
        );
        const currentActor = authorization.rows[0];
        if (!currentActor?.active || currentActor.role !== "admin" || currentActor.must_change_password) {
          throw new ApiError(403, "ADMIN_REQUIRED", "Administrator access is required.");
        }
      }
      const current = await loadWorkspace(client, "update");
      const receipt = await client.query<{ payload_hash: string }>(
        "SELECT payload_hash FROM command_receipts WHERE command_id = $1",
        [commandId],
      );
      if (receipt.rowCount) {
        if (receipt.rows[0].payload_hash !== payloadHash) {
          throw new ApiError(409, "COMMAND_ID_CONFLICT", "This command ID was already used for different content.");
        }
        await client.query("COMMIT");
        inTransaction = false;
        return envelope(current);
      }
      if (expectedRevision !== current.revision) {
        throw new ApiError(409, "STALE_REVISION", "The workspace changed. Refresh it before making another change.", envelope(current));
      }

      const nowIso = new Date().toISOString();
      const nextRevision = current.revision + 1;
      let nextState: AppState;
      let isDemo = current.isDemo;
      let previousBackup = current.previousBackup;
      let previousSourceBackup = current.previousSourceBackup;
      let previousInventoryBackup = current.previousInventoryBackup;
      let previousProductionProgressBackup = current.previousProductionProgressBackup;
      let previousBaselineHistoryBackup = current.previousBaselineHistoryBackup;
      let previousDailyPlanningBackup=current.previousDailyPlanningBackup;
      let previousHandoverBackup=current.previousHandoverBackup;
      let productionProgressToRestore: PortableProductionProgress | null = null;
      let baselineHistoryToRestore: PortableBaselineHistory | null = null;
      let dailyPlanningToRestore:PortableDailyPlanning|null=null;
      let handoverToRestore:PortableHandoverData|null=null;
      let undoState: AppState | null = null;
      let undoRevision: number | null = null;
      let commandAuditDetails: Record<string, unknown> = {};

      try {
        switch (command.type) {
          case "workspace.restore":
            assertPortableBackupSize(command.backup);
            {
              const backup = "planning" in command.backup
                ? (command.backup.schemaVersion === 11 || command.backup.schemaVersion === 10 ? validateCurrentBackup(command.backup)
                  : command.backup.schemaVersion === 9 ? validatePortableBackupV9(command.backup)
                  : command.backup.schemaVersion === 8 ? validatePortableBackupV8(command.backup)
                  : command.backup.schemaVersion === 7 ? validatePortableBackupV7(command.backup)
                  : command.backup.schemaVersion === 6 ? validatePortableBackupV6(command.backup)
                  : command.backup.schemaVersion === 5 ? validatePortableBackupV5(command.backup)
                  : "inventory" in command.backup ? validatePortableBackupV4(command.backup) : validatePortableBackupV3(command.backup))
                : null;
              const restoredPlanning = backup?.planning ?? stripSourceLinks(validateWorkspaceBackup(command.backup));
              previousSourceBackup = await exportSourceData(client);
              previousInventoryBackup = await exportInventoryData(client);
              previousProductionProgressBackup = await exportProductionProgress(client);
              previousBaselineHistoryBackup = await exportBaselineHistory(client);
              previousDailyPlanningBackup=await exportDailyPlanning(client);
              previousHandoverBackup=await exportHandoverData(client);
              await clearHandoverData(client);
              await clearDailyPlanning(client);
              await clearProductionProgress(client);
              await clearInventoryData(client);
              await clearSourceData(client);
              previousBackup = current.state;
              if (backup) await restoreSourceData(client, backup.sourceData);
              if (backup && "inventory" in backup) await restoreInventoryData(client, backup.inventory);
              productionProgressToRestore = backup && "productionProgress" in backup ? backup.productionProgress : emptyProductionProgress();
              baselineHistoryToRestore = backup && "baselineHistory" in backup ? backup.baselineHistory : null;
              dailyPlanningToRestore=backup&&'dailyPlanning' in backup?backup.dailyPlanning:{admissionBatches:[],orderAdmissions:[],continuationReservations:[]};
              handoverToRestore=backup&&'handoverNotes' in backup?backup.handoverNotes:{notes:[]};
              nextState = appendEvent(restoredPlanning, {
                id: `event-${randomUUID()}`,
                at: nowIso,
                type: "workspace.restored",
                message: "Restored workspace from a validated JSON backup.",
              });
            }
            isDemo = false;
            break;
          case "workspace.resetDemo":
            previousSourceBackup = await exportSourceData(client);
            previousInventoryBackup = await exportInventoryData(client);
            previousProductionProgressBackup = await exportProductionProgress(client);
            previousBaselineHistoryBackup = await exportBaselineHistory(client);
            previousDailyPlanningBackup=await exportDailyPlanning(client);
            previousHandoverBackup=await exportHandoverData(client);
            await clearHandoverData(client);
            await clearDailyPlanning(client);
            await clearProductionProgress(client);
            await clearInventoryData(client);
            await clearSourceData(client);
            previousBackup = current.state;
            nextState = appendEvent(createSampleState(command.date), {
              id: `event-${randomUUID()}`,
              at: nowIso,
              type: "workspace.reset",
              message: "Reset workspace to the illustrative demo plan.",
            });
            isDemo = true;
            break;
          case "workspace.clearBusinessData": {
            const exists=await client.query(`SELECT EXISTS(
              SELECT 1 FROM jobs WHERE workspace_id=1 UNION ALL SELECT 1 FROM source_orders WHERE workspace_id=1
              UNION ALL SELECT 1 FROM source_imports WHERE workspace_id=1 UNION ALL SELECT 1 FROM inventory_orders WHERE workspace_id=1
              UNION ALL SELECT 1 FROM inventory_ledger WHERE workspace_id=1 UNION ALL SELECT 1 FROM inventory_imports WHERE workspace_id=1
              UNION ALL SELECT 1 FROM production_progress_samples WHERE workspace_id=1 UNION ALL SELECT 1 FROM production_progress_resets WHERE workspace_id=1
              UNION ALL SELECT 1 FROM order_admission_batches WHERE workspace_id=1 UNION ALL SELECT 1 FROM handover_notes WHERE workspace_id=1 UNION ALL SELECT 1 FROM shift_transfers WHERE workspace_id=1) AS present`);
            const stateHasBusinessData=current.state.jobs.length>0||current.state.events.some(event=>event.type!=="workspace.businessDataCleared");
            if(!exists.rows[0]?.present&&!stateHasBusinessData)throw new ApiError(409,"BUSINESS_DATA_ALREADY_EMPTY","Business data is already empty. The existing recovery copy was retained.");
            previousSourceBackup=await exportSourceData(client);previousInventoryBackup=await exportInventoryData(client);
            previousProductionProgressBackup=await exportProductionProgress(client);previousBaselineHistoryBackup=await exportBaselineHistory(client);
            previousDailyPlanningBackup=await exportDailyPlanning(client);previousHandoverBackup=await exportHandoverData(client);previousBackup=current.state;
            const recovery=currentBackup(stripContinuationProjection(current.state),previousSourceBackup,previousInventoryBackup,previousProductionProgressBackup,previousBaselineHistoryBackup,previousDailyPlanningBackup,previousHandoverBackup,nowIso);
            assertPortableBackupSize(recovery);validateCurrentBackup(recovery);
            await clearHandoverData(client);await clearDailyPlanning(client);await clearProductionProgress(client);await clearInventoryBusinessData(client);await clearSourceData(client);
            nextState={...current.state,jobs:[],events:[{id:`event-${randomUUID()}`,at:nowIso,type:"workspace.businessDataCleared",message:`Deleted existing business data: ${command.reason}.`}]};
            isDemo=false;undoState=null;undoRevision=null;
            break;
          }
          case "workspace.undoLastMove":
            if (!current.undoState || current.undoRevision !== current.revision) {
              throw new ApiError(409, "UNDO_NOT_AVAILABLE", "Only the most recent move can be undone before another change.");
            }
            {
              nextState = {
                ...current.undoState,
                events: [...current.state.events, createMoveUndoEvent(current.state, current.undoState, `event-${randomUUID()}`, nowIso)],
              };
            }
            break;
          case "data.import": {
            nextState = await importNextDaySourceBatch(client,current.state,[command.input],nowIso);
            break;
          }
          case "inventory.importStockReports":
          case "inventory.importDailyReports":
            nextState = await importDailyReports(client, current.state, command.reports, command.reconcile, command.reason, nowIso);
            isDemo = false;
            break;
          case 'data.pasteOrders':
            if(!actor)throw new ApiError(403,'ADMIN_REQUIRED','Administrator access is required.');
            nextState=await pasteOrders(client,current.state,command.rows,actor.username,nowIso);
            break;
          case "data.createManualOrder":
            if(!actor)throw new ApiError(403,"ADMIN_REQUIRED","Administrator access is required.");
            nextState=await createManualOrder(client,current.state,command,actor.username,nowIso);
            break;
          case 'data.editOrder':
          case 'data.quickEdit':
          case 'data.reviewSchedule': {
            if(!actor) throw new ApiError(403,'ADMIN_REQUIRED','Administrator access is required.');
            if(command.revision!==current.revision)throw new ApiError(409,'STALE_ORDER_EDIT','Orders or planning changed. Refresh and review the latest values before saving.');
            nextState=command.type==='data.editOrder' ? await editOrder(client,current.state,command,actor.username,nowIso) : command.type==='data.quickEdit'
              ? await quickEditOrders(client,current.state,command,actor.username,nowIso)
              : await reviewSchedule(client,current.state,command,actor.username,nowIso);
            break;
          }
          case "data.verifyOrder": {
            if(!actor)throw new ApiError(403,"ADMIN_REQUIRED","Administrator access is required.");
            const action=await verifyOrder(client,command.sourceOrderId,'Confirmed',command.reason,actor.username,nowIso,command.issueDate);
            nextState=appendOrderEvent(current.state,nowIso,'data.verified',actor.username+' verified '+command.sourceOrderId+' ('+action+'): '+command.reason);
            break;
          }
          case "data.importBatch":
            nextState = await importNextDaySourceBatch(client, current.state, command.inputs, nowIso, command.decisions);
            break;
          case "data.batchOrderAction":
          case "data.setPlanningControl": {
            const batch=command.type==='data.batchOrderAction';
            const ids=batch?command.sourceOrderIds:[command.sourceOrderId];
            if(batch){
              if(!actor)throw new ApiError(403,"ADMIN_REQUIRED","Administrator access is required.");
              const active=await client.query(`SELECT io.source_order_id FROM inventory_orders io JOIN source_orders o ON o.id=io.source_order_id
                WHERE io.source_order_id=ANY($1::text[]) AND io.planning_control='active' AND io.historical_status<>'out'
                AND o.delivery_status<>'delivered' FOR UPDATE OF io,o`,[ids]);
              if(active.rowCount!==ids.length)throw new ApiError(409,'ORDER_SELECTION_CHANGED','Select active, uncollected orders and try again.');
            }
            nextState=current.state;
            if(command.action==='hold'||command.action==='cancel'){
              const evidence=await client.query<{job_id:string}>(`SELECT DISTINCT job_id FROM inventory_ledger WHERE job_id IS NOT NULL
                UNION SELECT job_id FROM production_progress_samples UNION SELECT job_id FROM production_progress_resets`);
              nextState=applyOrderBatchImpact(nextState,ids,command,nowIso,new Set(evidence.rows.map(row=>row.job_id)));
            }
            for(const id of ids){
              if(command.action!=='verify')nextState=await setPlanningControl(client,nextState,id,command.action,command.reason,batch?undefined:command.stockAccounted,nowIso,true);
              if(actor)await verifyOrder(client,id,command.action==='verify'?'Confirmed':command.action,command.reason,actor.username,nowIso,null,true);
            }
            if(command.action!=='verify')await recalculateReservations(client,nowIso);
            if(batch||command.batchAction)nextState=appendOrderEvent(nextState,nowIso,'data.verified',
              (actor?.username??'Planner')+' · '+command.action+' · '+ids.length+' order(s)'+(command.batchAction?' · planning: '+command.batchAction:'')+' · '+command.reason);
            break;
          }
          case "data.applySourceCorrection":
          case "data.dismissSourceCorrection": {
            const result = await executeSourceImportReview(client, current.state, command, nowIso);
            if (result.inventoryChanged) await recalculateReservations(client, nowIso);
            nextState = result.state;
            break;
          }
          case "job.createFromSource": {
            const result = await createJobFromSource(client, current.state, command.input, nowIso);
            nextState = result.state;
            break;
          }
          case 'planning.fillGap': {
            const {input,start,end}=command;
            const {date,lineId}=input;
            const line=getBoard(current.state,date).lines.find(l=>l.lineId===lineId)!;
            const gap=freeSlots(current.state.settings,date,line,Date.parse(nowIso)).find(g=>g.start===start&&g.end===end);
            if(!gap)throw new ApiError(409,'GAP_CHANGED','This gap changed or time has passed. Reopen Fill gap to review available time.');
            const eligible=await client.query(`SELECT 1 FROM inventory_orders io JOIN inventory_items i ON i.id=io.item_id
              WHERE io.source_order_id=$1 AND io.workspace_id=1 AND io.planning_control='active'
              AND io.historical_status='pending' AND NOT io.needs_review AND io.admission_batch_id IS NOT NULL
              AND (i.unit='MT' OR i.bag_weight_kg IN (25,50))`,[input.orders[0].sourceOrderId]);
            if(!eligible.rowCount)throw new ApiError(409,'GAP_ORDER_BLOCKED','This order is no longer eligible. Review the order first.');
            nextState=(await createJobFromSources(client,current.state,input,nowIso,gap)).state;
            break;
          }
          case "job.createFromSources": {
            const result = await createJobFromSources(client, current.state, command.input, nowIso);
            nextState = result.state;
            break;
          }
          case "job.combinePending": {
            const posted=await client.query("SELECT 1 FROM inventory_ledger WHERE job_id=ANY($1::text[]) LIMIT 1",[command.jobIds]);
            if(posted.rowCount)throw new ApiError(409,"POSTED_JOB_IMMUTABLE","Cards with inventory movements cannot be combined. Correct or complete them separately.");
            nextState=executeCommand(current.state,command,{nowIso});
            break;
          }
          case "job.splitPending": {
            const posted=await client.query("SELECT 1 FROM inventory_ledger WHERE job_id=$1 LIMIT 1",[command.jobId]);
            if(posted.rowCount)throw new ApiError(409,"POSTED_JOB_IMMUTABLE","A card with recorded or corrected production cannot be split.");
            nextState=executeCommand(current.state,command,{nowIso});
            break;
          }
          case "job.transferOrder": {
            await validateOrderTransferPersistence(client, current.state, command);
            nextState=executeCommand(current.state,command,{nowIso});
            break;
          }
          case 'planning.reoptimise': {
            const age=Date.parse(nowIso)-Date.parse(command.asOf);
            if(age<0||age>600000)throw new ApiError(409,'STALE_PLAN','This preview expired. Generate it again.');
            const {jobs,review}=await reviewPositions(client,current,command.date,command.asOf);
            if(!review.changes.length||review.signature!==command.signature)throw new ApiError(409,'STALE_PLAN','The proposal changed. Preview again.');
            const moves=new Map(review.changes.map(m=>[m.id,m]));
            nextState={...current.state,jobs:jobs.map(j=>{
              const move=moves.get(j.id);
              return move?{...j,updatedAt:nowIso,binNeedsReview:move.from!==move.to||j.binNeedsReview}:j;
            }),events:[...current.state.events,...review.changes.map(m=>({
              id:'event-'+randomUUID(),at:nowIso,type:'job.reoptimised',jobId:m.id,
              message:'Re-optimised '+m.product+' · '+m.from+' → '+m.to+' on '+command.date,
              changes:[
                {field:'lineId',before:m.from,after:m.to},
                {field:'plannedStart',before:new Date(m.before).toISOString(),after:new Date(m.after).toISOString()},
                {field:'plannedEnd',before:new Date(m.previousEnd).toISOString(),after:new Date(m.end).toISOString()}
              ].filter(change=>change.before!==change.after)
            }))]};
            break;
          }
          case 'job.positionLock': {
            if(command.locked){
              const existing=await client.query('SELECT 1 FROM inventory_ledger WHERE job_id=$1 UNION SELECT 1 FROM production_progress_samples WHERE job_id=$1 UNION SELECT 1 FROM production_progress_resets WHERE job_id=$1',[command.jobId]);
              if(existing.rowCount)throw new ApiError(409,'BATCH_STARTED','This batch has production history.');
            }
            nextState=executeCommand(current.state,command,{nowIso});
            break;
          }
          case "job.clearPendingDay": {
            const pending = current.state.jobs.filter(job => job.date === command.date && job.status === "pending");
            const pendingIds = pending.map(job => job.id);
            const protectedIds = new Set(pending.filter(j=>j.positionLocked).map(j=>j.id));
            if (pendingIds.length) {
              const evidence = await client.query<{ job_id: string }>(
                `SELECT job_id FROM inventory_ledger WHERE workspace_id=1 AND job_id=ANY($1::text[])
                 UNION SELECT job_id FROM production_progress_samples WHERE workspace_id=1 AND job_id=ANY($1::text[])
                 UNION SELECT job_id FROM production_progress_resets WHERE workspace_id=1 AND job_id=ANY($1::text[])`,
                [pendingIds],
              );
              for (const row of evidence.rows) protectedIds.add(row.job_id);
            }
            const clearableIds = pendingIds.filter(jobId => !protectedIds.has(jobId));
            if (!clearableIds.length) {
              throw new ApiError(409, "NO_CLEARABLE_PENDING_JOBS", "There are no pending cards without production evidence to clear on this date.");
            }
            nextState = clearPendingJobsForDay(current.state, command.date, clearableIds, nowIso, protectedIds);
            for (const jobId of clearableIds) {
              nextState = await reconcileContinuationReservation(client, nextState, jobId, nowIso);
            }
            commandAuditDetails = { date: command.date, cancelledCount: clearableIds.length, protectedCount: protectedIds.size };
            break;
          }
          case "data.setDeliveryStatus": {
            const result = await setDeliveryStatus(client, current.state, command.sourceOrderId, command.delivered, command.reason, nowIso);
            nextState = result.state;
            break;
          }
          case "data.setOrderNotes": {
            const result = await setOrderNotes(client, current.state, command.sourceOrderId, command.notes, nowIso);
            nextState = result.state;
            break;
          }
          case 'planning.restoreVersion':{
            if(!actor)throw new ApiError(403,'ADMIN_REQUIRED','Administrator access is required.');
            const {preview,next}=await versionReview(client,current,command.date,command.revision,undefined,nowIso);
            if(!next)throw new ApiError(409,'RESTORE_BLOCKED',preview.blocked||'This plan cannot be restored.');
            nextState=appendOrderEvent(next,nowIso,command.type,actor.username+' restored unstarted work for '+command.date+' from revision '+command.revision+'.');
            break;
          }
          case 'handover.submit':
          case 'handover.acknowledge':
            if(!actor)throw new ApiError(403,'ADMIN_REQUIRED','Administrator access is required.');
            await signShift(client,current.state,command,actor.username,nowIso);
            nextState=appendOrderEvent(current.state,nowIso,command.type,actor.username+(command.type==='handover.submit'?' handed over '+command.date:' acknowledged handover '+command.transferId));
            break;
          case "handover.create":
            if(!actor)throw new ApiError(403,"ADMIN_REQUIRED","Administrator access is required.");
            await createHandoverNote(client,command,actor,nowIso);
            nextState=current.state;
            break;
          case "handover.resolve":
            if(!actor)throw new ApiError(403,"ADMIN_REQUIRED","Administrator access is required.");
            await resolveHandoverNote(client,command.handoverId,actor,nowIso);
            nextState=current.state;
            break;
          case "settings.activateCalendar":
            nextState = activateCalendar(current.state, command.effectiveFrom, command.dayStart, command.availableHours, nowIso);
            break;
          case "inventory.importBaseline":
          case "inventory.importWorkbook":
          case "inventory.adjust":
          case "inventory.receive":
          case "inventory.configure":
          case "production.recordReceipt":
          case "production.correct":
          case "production.correctJobTotal":
          case "delivery.collectBatch":
          case "delivery.record":
          case "delivery.reverse":
          case "planning.commitDraft":
          case "data.updateManualFields":
            if (command.type === "planning.commitDraft" && command.previewRevision !== current.revision) {
              throw new ApiError(409, "STALE_DRAFT", "Inventory or capacity changed after this draft was generated. Generate it again.");
            }
            nextState = await executeInventoryCommand(client, current.state, command as InventoryCommand, nowIso, { commandId });
            if((command.type==="inventory.importBaseline"||command.type==="inventory.importWorkbook")&&command.input.includeBaseline)isDemo=false;
            break;
          default:
            if(command.type==='job.move'){
              const fixed=await client.query(`SELECT 1 FROM inventory_ledger WHERE job_id=$1 LIMIT 1`,[command.jobId]);
              if(fixed.rowCount)throw new ApiError(409,'POSTED_JOB_IMMUTABLE','A card with production movement history must remain on its original PM and date. Correct its output instead of moving it.');
            }
            if(command.type==='job.update'){
              const posted=await client.query(`SELECT 1 FROM inventory_ledger WHERE job_id=$1 LIMIT 1`,[command.jobId]);
              if(posted.rowCount&&Object.keys(command.patch).some(key=>key!=='bin'&&key!=='remarks'))throw new ApiError(409,'POSTED_JOB_IMMUTABLE','Only bin and remarks can change after production has been posted.');
            }
            if (command.type === "job.start" || command.type === "job.startEarlier") {
              const blocked=await client.query(`SELECT 1 FROM job_source_allocations a JOIN inventory_orders io ON io.source_order_id=a.source_order_id WHERE a.job_id=$1 AND io.planning_control<>'active' LIMIT 1`,[command.jobId]);
              if(blocked.rowCount)throw new ApiError(409,"SOURCE_PLANNING_BLOCKED","This production card contains an order that is on hold, cancelled, or requires review.");
            }
            nextState = executeCommand(current.state, command, { nowIso });
            if(command.type==='job.cancel')nextState=await reconcileContinuationReservation(client,nextState,command.jobId,nowIso);
            if(command.type==='job.complete'||command.type==='job.recordActual')nextState=await reconcileContinuationReservation(client,nextState,command.jobId,nowIso);
            if ((command.type === "job.complete" || command.type === "job.recordActual")) {
              const job = nextState.jobs.find(candidate => candidate.id === command.jobId);
              if (job?.inventoryItemId && typeof job.actualQuantityMt === "number") {
                const totalActualQuantity = job.mode === "bags"
                  ? job.actualQuantityMt * 1_000 / (job.bagWeightKgSnapshot ?? current.state.settings.bagWeightKg)
                  : job.actualQuantityMt;
                nextState = await executeInventoryCommand(client, nextState, {
                  type: "production.recordReceipt", jobId: job.id, totalActualQuantity,
                }, nowIso, { commandId, receiptSource: "completion" });
              }
            }
            if (command.type === "job.move") {
              undoState = current.state;
              undoRevision = nextRevision;
            }
        }
        nextState = validateWorkspaceBackup(nextState);
        await validateInventoryJobs(client,nextState);
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(400, "INVALID_COMMAND", error instanceof Error ? error.message : "Command is invalid.");
      }
      await recordVersions(client,current.state,nextState,nextRevision,actor?.username??'System',command.type,nowIso);
      await persistWorkspace(client, {
        state: nextState,
        revision: nextRevision,
        isDemo,
        previousBackup,
        previousSourceBackup,
        previousInventoryBackup,
        previousProductionProgressBackup,
        previousBaselineHistoryBackup,
        previousDailyPlanningBackup,
        previousHandoverBackup,
        undoState,
        undoRevision,
        updatedAt: nowIso,
      });
      if (productionProgressToRestore) await restoreProductionProgress(client, productionProgressToRestore);
      if (baselineHistoryToRestore) await restoreBaselineHistory(client, baselineHistoryToRestore);
      if (dailyPlanningToRestore) {
        await restoreDailyPlanning(client,dailyPlanningToRestore);
        await refreshLinkedReservations(client,nowIso);
        nextState=(await loadWorkspace(client,false)).state;
      }
      if(handoverToRestore)await restoreHandoverData(client,handoverToRestore);
      await client.query(
        `INSERT INTO command_receipts(command_id, payload_hash, applied_revision, created_at)
         VALUES ($1, $2, $3, $4::timestamptz)`,
        [commandId, payloadHash, nextRevision, nowIso],
      );
      if (actor) {
        await client.query(
          `INSERT INTO security_audit(id, actor_user_id, action, details, occurred_at)
           VALUES ($1, $2, 'business.command', $3::jsonb, $4::timestamptz)`,
          [randomUUID(), actor.id, JSON.stringify({
            commandId,
            commandType: command.type,
            actorUsername: actor.username,
            actorRole: actor.role,
            appliedRevision: nextRevision,
            ...commandAuditDetails,
            ...(('reason' in command&&typeof command.reason==='string')?{reason:command.reason}:{}),
          }), nowIso],
        );
      }
      await client.query("COMMIT");
      inTransaction = false;
      return {
        state: nextState,
        revision: nextRevision,
        isDemo,
        previousBackup,
        updatedAt: nowIso,
        canUndo: undoState !== null && undoRevision === nextRevision,
      };
    } catch (error) {
      if (inTransaction) await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

async function reviewPositions(client:pg.PoolClient,current:LoadedWorkspace,date:string,asOf:string){
  const ids=current.state.jobs.filter(j=>j.date===date&&j.status==='pending').map(j=>j.id);
  const evidence=await client.query<{job_id:string}>(`SELECT job_id FROM inventory_ledger WHERE job_id=ANY($1::text[])
    UNION SELECT job_id FROM production_progress_samples WHERE job_id=ANY($1::text[])
    UNION SELECT job_id FROM production_progress_resets WHERE job_id=ANY($1::text[])`,[ids]);
  const protectedIds=new Set(evidence.rows.map(r=>r.job_id));
  const links=await client.query<{job_id:string;source_order_id:string;due:string;planning_control:string}>(`
    SELECT a.job_id,a.source_order_id,i.due_date::text AS due,
      CASE WHEN i.needs_review OR i.historical_status<>'pending' THEN 'review' ELSE i.planning_control END AS planning_control FROM job_source_allocations a
    LEFT JOIN inventory_orders i ON i.source_order_id=a.source_order_id WHERE a.job_id=ANY($1::text[])`,[ids]);
  const dates=new Map<string,string>();
  for(const link of links.rows){
    if(link.planning_control!=='active')protectedIds.add(link.job_id);
    if(link.due)dates.set(link.source_order_id,link.due);
  }
  const {jobs,...proposal}=optimise(current.state,date,asOf,protectedIds,dates);
  const payload={date,asOf,revision:current.revision,...proposal};
  const signature=createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return {jobs,review:{...payload,signature}};
}

async function loadWorkspace(client: pg.PoolClient, lock: false | "update"): Promise<LoadedWorkspace> {
  const lockClause = lock === "update" ? " FOR UPDATE" : "";
  const workspace = await client.query<WorkspaceRow>(
    `SELECT revision, is_demo, settings, catalog, previous_backup, previous_source_backup, previous_inventory_backup,
       previous_production_progress_backup, previous_baseline_history_backup,previous_daily_planning_backup,previous_handover_backup, undo_state, undo_revision, updated_at
     FROM workspace WHERE id = 1${lockClause}`,
  );
  if (!workspace.rowCount) throw new Error("Workspace has not been initialized.");
  const row = workspace.rows[0];
  const jobs = await client.query<{ payload: any }>("SELECT payload FROM jobs WHERE workspace_id = 1 ORDER BY ordinal");
  const events = await client.query<{ payload: unknown }>("SELECT payload FROM history_events WHERE workspace_id = 1 ORDER BY ordinal");
  const baseState=validateWorkspaceBackup({schemaVersion:2,catalog:row.catalog,jobs:jobs.rows.map(item=>item.payload),settings:row.settings,events:events.rows.map(item=>item.payload)});
  interface ContinuationRow{job_id:string;remaining_quantity_scaled:string;unit:'Bags'|'MT';segments:unknown;planned_at:string|Date}
  const continuations=await client.query<ContinuationRow>('SELECT job_id,remaining_quantity_scaled::text,unit,segments,planned_at FROM job_continuation_reservations WHERE workspace_id=1');
  const continuationByJob=new Map<string,ContinuationRow>(continuations.rows.map((item:ContinuationRow)=>[item.job_id,item]));
  const movementHistory=await client.query<{job_id:string;last_recorded_at:string|Date}>(`SELECT l.job_id,max(l.recorded_at) last_recorded_at FROM inventory_ledger l LEFT JOIN inventory_ledger original ON original.id=l.reverses_movement_id WHERE l.job_id IS NOT NULL AND (l.movement_type='production' OR (l.movement_type='reversal' AND original.movement_type='production')) GROUP BY l.job_id`);
  const historyByJob=new Map(movementHistory.rows.map(item=>[item.job_id,new Date(item.last_recorded_at).toISOString()]));
  const virtualIds=new Set(baseState.jobs.filter(job=>job.status==='pending'&&!continuationByJob.has(job.id)&&historyByJob.has(job.id)).map(job=>job.id));
  const scheduledBefore=new Map(getScheduledJobs(baseState).map(job=>[job.id,job])),cutoff=Math.min(...[...virtualIds].map(id=>Date.parse(historyByJob.get(id)!)));
  const hydratedJobs=baseState.jobs.map(job=>{let current=job;if(virtualIds.size&&!virtualIds.has(job.id)){const schedule=scheduledBefore.get(job.id);if(schedule?.status==='pending'&&schedule.plannedStart!==null&&(schedule.plannedEnd??0)>cutoff)current={...current,notBefore:new Date(Math.max(schedule.plannedStart,Date.parse(current.notBefore??'1970-01-01T00:00:00Z'))).toISOString()};}const plan=continuationByJob.get(job.id);if(plan){const native=Number(plan.remaining_quantity_scaled)/(plan.unit==='MT'?1_000:1),remainingQuantityMt=plan.unit==='Bags'?native*(job.bagWeightKgSnapshot??baseState.settings.bagWeightKg)/1_000:native;return{...current,continuationPlan:{remainingQuantityMt,plannedAt:new Date(plan.planned_at).toISOString(),segments:plan.segments}};}const plannedAt=historyByJob.get(job.id);return virtualIds.has(job.id)&&plannedAt?{...current,continuationPlan:{remainingQuantityMt:0,plannedAt,segments:[]}}:current;});
  const state = validateWorkspaceBackup({
    schemaVersion: 2,
    catalog: baseState.catalog,
    jobs: hydratedJobs,
    settings: baseState.settings,
    events: baseState.events,
  });
  return {
    state,
    revision: safeRevision(row.revision),
    isDemo: row.is_demo,
    previousBackup: row.previous_backup === null ? null : validateWorkspaceBackup(row.previous_backup),
    previousSourceBackup: row.previous_source_backup === null ? null : normalizePreviousSourceData(row.previous_source_backup),
    previousInventoryBackup: row.previous_inventory_backup === null ? null : row.previous_inventory_backup as PortableInventoryData,
    previousProductionProgressBackup: row.previous_production_progress_backup === null ? null : row.previous_production_progress_backup as PortableProductionProgress,
    previousBaselineHistoryBackup: row.previous_baseline_history_backup === null ? null : row.previous_baseline_history_backup as PortableBaselineHistory,
    previousDailyPlanningBackup:row.previous_daily_planning_backup===null?null:row.previous_daily_planning_backup as PortableDailyPlanning,
    previousHandoverBackup:row.previous_handover_backup===null?null:row.previous_handover_backup as PortableHandoverData,
    undoState: row.undo_state === null ? null : validateWorkspaceBackup(row.undo_state),
    undoRevision: row.undo_revision === null ? null : safeRevision(row.undo_revision),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function persistWorkspace(client: pg.PoolClient, value: LoadedWorkspace): Promise<void> {
  await client.query(
    `UPDATE workspace SET revision = $1, is_demo = $2, settings = $3::jsonb,
       catalog = $4::jsonb, previous_backup = $5::jsonb, previous_source_backup = $6::jsonb,
       previous_inventory_backup = $7::jsonb, previous_production_progress_backup=$8::jsonb,
       previous_baseline_history_backup=$9::jsonb,previous_daily_planning_backup=$10::jsonb,previous_handover_backup=$11::jsonb, undo_state = $12::jsonb, undo_revision = $13, updated_at = $14::timestamptz WHERE id = 1`,
    [
      value.revision,
      value.isDemo,
      JSON.stringify(value.state.settings),
      JSON.stringify(value.state.catalog),
      value.previousBackup === null ? null : JSON.stringify(value.previousBackup),
      value.previousSourceBackup === null ? null : JSON.stringify(value.previousSourceBackup),
      value.previousInventoryBackup === null ? null : JSON.stringify(value.previousInventoryBackup),
      value.previousProductionProgressBackup === null ? null : JSON.stringify(value.previousProductionProgressBackup),
      value.previousBaselineHistoryBackup === null ? null : JSON.stringify(value.previousBaselineHistoryBackup),
      value.previousDailyPlanningBackup===null?null:JSON.stringify(value.previousDailyPlanningBackup),
      value.previousHandoverBackup===null?null:JSON.stringify(value.previousHandoverBackup),
      value.undoState === null ? null : JSON.stringify(value.undoState),
      value.undoRevision,
      value.updatedAt,
    ],
  );
  // Preserve row identities and dependent records. Ordinals move out of the way first so swaps
  // cannot violate the workspace/ordinal unique constraint during the upsert.
  await client.query("UPDATE jobs SET ordinal = ordinal + 1000000000 WHERE workspace_id = 1");
  if (value.state.jobs.length) {
    await client.query(
      `INSERT INTO jobs(workspace_id, id, ordinal, planning_date, line_id, sequence, status, source_order_id, payload)
       SELECT 1, item->>'id', ordinality - 1, (item->>'date')::date,
              item->>'lineId', (item->>'sequence')::integer, item->>'status', NULLIF(item->>'sourceOrderId', ''), item
       FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS source(item, ordinality)
       ON CONFLICT (id) DO UPDATE SET ordinal=EXCLUDED.ordinal,planning_date=EXCLUDED.planning_date,
         line_id=EXCLUDED.line_id,sequence=EXCLUDED.sequence,status=EXCLUDED.status,
         source_order_id=EXCLUDED.source_order_id,payload=EXCLUDED.payload`,
      [JSON.stringify(value.state.jobs.map(job=>{const{continuationPlan:_continuationPlan,...persisted}=job;return persisted;}))],
    );
  }
  await client.query("DELETE FROM jobs WHERE workspace_id=1 AND ordinal >= 1000000000");
  const sourceAllocations = value.state.jobs.flatMap(job => getJobSourceAllocations(job).map((allocation, ordinal) => ({
    job_id: job.id,
    source_order_id: allocation.sourceOrderId,
    ordinal,
    planned_quantity_scaled: Math.round(allocation.plannedQuantity * (allocation.sourceSnapshot.unit === "MT" ? 1_000 : 1)),
    source_order_version: allocation.sourceOrderVersion,
    source_snapshot: allocation.sourceSnapshot,
  })));
  await client.query("DELETE FROM job_source_allocations WHERE job_id IN (SELECT id FROM jobs WHERE workspace_id=1)");
  for (let offset = 0; offset < sourceAllocations.length; offset += 1_000) {
    await client.query(
      `INSERT INTO job_source_allocations(job_id,source_order_id,ordinal,planned_quantity_scaled,source_order_version,source_snapshot)
       SELECT job_id,source_order_id,ordinal,planned_quantity_scaled,source_order_version,source_snapshot
       FROM jsonb_to_recordset($1::jsonb) AS x(job_id text,source_order_id text,ordinal integer,planned_quantity_scaled bigint,source_order_version integer,source_snapshot jsonb)`,
      [JSON.stringify(sourceAllocations.slice(offset, offset + 1_000))],
    );
  }
  await client.query("UPDATE history_events SET ordinal = ordinal + 1000000000 WHERE workspace_id = 1");
  if (value.state.events.length) {
    await client.query(
      `INSERT INTO history_events(workspace_id, id, ordinal, occurred_at, event_type, job_id, payload)
       SELECT 1, item->>'id', ordinality - 1, (item->>'at')::timestamptz,
              item->>'type', item->>'jobId', item
       FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS source(item, ordinality)
       ON CONFLICT (id) DO UPDATE SET ordinal=EXCLUDED.ordinal,occurred_at=EXCLUDED.occurred_at,
         event_type=EXCLUDED.event_type,job_id=EXCLUDED.job_id,payload=EXCLUDED.payload`,
      [JSON.stringify(value.state.events)],
    );
  }
  await client.query("DELETE FROM history_events WHERE workspace_id=1 AND ordinal >= 1000000000");
}

function emptySourceData(): PortableSourceDataWithReviews { return { imports: [], orders: [], versions: [], discrepancies: [] }; }
function emptyInventoryData(): PortableInventoryData { return { items: [], imports: [], baselineReports: [], orders: [], ledger: [], reservations: [] }; }
function emptyProductionProgress(): PortableProductionProgress { return { samples: [], resets: [] }; }
function normalizePreviousSourceData(value: unknown): PortableSourceDataWithReviews {
  const source = value as PortableSourceData & { discrepancies?: PortableSourceDataWithReviews["discrepancies"] };
  return { imports: source.imports ?? [], orders: source.orders ?? [], versions: source.versions ?? [], discrepancies: source.discrepancies ?? [] };
}

function activateCalendar(state: AppState, effectiveFrom: string, dayStart: string, availableHours: number, nowIso: string): AppState {
  if (availableHours <= 0 || availableHours > 24) throw new Error("Available hours must be greater than zero and no more than 24.");
  if (effectiveFrom !== malaysiaDateAt(nowIso)) throw new Error("The production calendar must take effect on the current Malaysia date.");
  if (state.settings.calendarHistory) throw new Error("The legacy calendar activation command is unavailable after editable production hours are saved.");
  const existing = state.settings.calendarCutover;
  const cutover = existing ?? {
    effectiveFrom,
    priorDayStart: state.settings.dayStart,
    priorAvailableHours: state.settings.availableHours,
    activatedAt: nowIso,
  };
  if (existing && (existing.effectiveFrom !== effectiveFrom || state.settings.dayStart !== dayStart || state.settings.availableHours !== availableHours)) {
    throw new Error("The production calendar cutover has already been activated and cannot be changed.");
  }
  const oldSchedule = new Map(getScheduledJobs(state).map(job => [job.id, job]));
  const jobs = state.jobs.map(job => {
    if ((job.status !== "running" && job.status !== "completed") || job.lockedSegments?.length || job.quantityMt <= 0) return job;
    const segments = oldSchedule.get(job.id)?.segments;
    if (!segments?.length) throw new Error(`Cannot activate the calendar until the legacy plan for order ${job.orderNo} can be frozen.`);
    return { ...job, lockedSegments: segments.map(segment => ({ ...segment })) };
  });
  return appendEvent({
    ...state,
    jobs,
    settings: { ...state.settings, dayStart, availableHours, calendarCutover: cutover },
  }, {
    id: `event-${randomUUID()}`,
    at: nowIso,
    type: "settings.calendar.activated",
    message: `Activated production hours ${dayStart} for ${availableHours} hours from ${effectiveFrom}.`,
  });
}

function malaysiaDateAt(nowIso: string): string {
  const shifted = new Date(Date.parse(nowIso) + 8 * 60 * 60_000);
  return shifted.toISOString().slice(0, 10);
}

function stripSourceLinks(state: AppState): AppState {
  return {
    ...state,
    jobs: state.jobs.map(job => {
      const { sourceOrderId: _sourceOrderId, sourceOrderVersion: _sourceOrderVersion, sourceSnapshot: _sourceSnapshot, sourceAllocations: _sourceAllocations, bagWeightKgSnapshot: _bagWeightKgSnapshot, ...plain } = job;
      return plain;
    }),
  };
}

function stripContinuationProjection(state:AppState):AppState{return{...state,jobs:state.jobs.map(job=>{const{continuationPlan:_projection,...stored}=job;return stored;})}}

function assertPortableBackupSize(backup: unknown): void {
  if (Buffer.byteLength(JSON.stringify(backup), "utf8") > 64 * 1024 * 1024) {
    throw new ApiError(413, "BACKUP_TOO_LARGE", "Portable backup exceeds 64 MB. Use the PostgreSQL backup script for this workspace.");
  }
}

function envelope(value: LoadedWorkspace): WorkspaceEnvelope {
  return {
    state: value.state,
    revision: value.revision,
    isDemo: value.isDemo,
    previousBackup: value.previousBackup,
    updatedAt: value.updatedAt,
    canUndo: value.undoState !== null && value.undoRevision === value.revision,
  };
}

function appendEvent(state: AppState, historyEvent: HistoryEvent): AppState {
  return { ...state, events: [...state.events, historyEvent] };
}

function hashCommand(command: Command): string {
  return createHash("sha256").update(canonicalJson(command)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const source = value as Record<string, unknown>;
  return `{${Object.keys(source).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(source[key])}`).join(",")}}`;
}

async function validateOrderTransferPersistence(
  client: pg.PoolClient,
  state: AppState,
  command: Extract<Command, { type: "job.transferOrder" }>,
): Promise<void> {
  const jobIds = command.targetJobId ? [command.jobId, command.targetJobId] : [command.jobId];
  const storedJobs = await client.query<{ id: string; status: string }>(
    "SELECT id,status FROM jobs WHERE workspace_id=1 AND id=ANY($1::text[]) FOR UPDATE",
    [jobIds],
  );
  if (storedJobs.rowCount !== jobIds.length) throw new ApiError(409, "TRANSFER_BATCH_CHANGED", "The source or destination batch no longer exists. Refresh the plan.");
  if (storedJobs.rows.some(row => row.status !== "pending")) {
    throw new ApiError(409, "TRANSFER_BATCH_STARTED", "Only pending production batches can transfer an order.");
  }
  const posted = await client.query(
    "SELECT 1 FROM inventory_ledger WHERE job_id=ANY($1::text[]) LIMIT 1",
    [jobIds],
  );
  if (posted.rowCount) {
    throw new ApiError(409, "POSTED_JOB_IMMUTABLE", "A batch with production movement history cannot transfer an order.");
  }

  const storedAllocations = await client.query<{
    job_id: string; source_order_id: string; ordinal: number; planned_quantity_scaled: string;
    source_order_version: number; source_snapshot: unknown;
  }>(
    `SELECT job_id,source_order_id,ordinal,planned_quantity_scaled::text,source_order_version,source_snapshot
       FROM job_source_allocations WHERE job_id=ANY($1::text[]) ORDER BY job_id,ordinal`,
    [jobIds],
  );
  const expectedAllocations = jobIds.flatMap(jobId => {
    const job = state.jobs.find(candidate => candidate.id === jobId);
    if (!job) return [];
    return getJobSourceAllocations(job).map((allocation, ordinal) => ({
      job_id: jobId,
      source_order_id: allocation.sourceOrderId,
      ordinal,
      planned_quantity_scaled: String(Math.round(allocation.plannedQuantity * (allocation.sourceSnapshot.unit === "MT" ? 1_000 : 1))),
      source_order_version: allocation.sourceOrderVersion,
      source_snapshot: allocation.sourceSnapshot,
    }));
  }).sort((left, right) => left.job_id < right.job_id ? -1 : left.job_id > right.job_id ? 1 : left.ordinal - right.ordinal);
  if (canonicalJson(storedAllocations.rows) !== canonicalJson(expectedAllocations)) {
    throw new ApiError(409, "SOURCE_ALLOCATION_CHANGED", "The saved order allocations changed. Refresh the plan before transferring.");
  }
  if (!storedAllocations.rows.some(row => row.job_id === command.jobId && row.source_order_id === command.sourceOrderId)) {
    throw new ApiError(409, "SOURCE_ALLOCATION_CHANGED", "The selected order is no longer allocated to the source batch.");
  }

  const source = await client.query<{
    delivery_status: string; needs_review: boolean; has_pending_review: boolean;
    planning_control: string | null; historical_status: string | null;
  }>(
    `SELECT o.delivery_status,o.needs_review,
       EXISTS(SELECT 1 FROM source_order_discrepancies d WHERE d.source_order_id=o.id AND d.status='pending') has_pending_review,
       io.planning_control,io.historical_status
       FROM source_orders o LEFT JOIN inventory_orders io ON io.source_order_id=o.id
      WHERE o.workspace_id=1 AND o.id=$1 FOR UPDATE OF o`,
    [command.sourceOrderId],
  );
  if (!source.rowCount) throw new ApiError(409, "SOURCE_NOT_FOUND", "The selected source order no longer exists.");
  const eligibility = source.rows[0];
  if (eligibility.planning_control && eligibility.planning_control !== "active") {
    throw new ApiError(409, "SOURCE_PLANNING_BLOCKED", "This order is on hold, cancelled, or requires review before it can move.");
  }
  if (eligibility.needs_review || eligibility.has_pending_review) {
    throw new ApiError(409, "SOURCE_REVIEW_REQUIRED", "Resolve the source-order review before moving this order between batches.");
  }
  if (eligibility.delivery_status === "delivered") {
    throw new ApiError(409, "SOURCE_DELIVERED", "A delivered order cannot move between production batches.");
  }
  if (eligibility.historical_status === "done" || eligibility.historical_status === "out") {
    throw new ApiError(409, "SOURCE_PRODUCTION_COMPLETE", "An order marked production complete cannot move between batches.");
  }
}

function safeRevision(value: string): number {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("Stored workspace revision is invalid.");
  return revision;
}
