import type pg from 'pg';
import type { AppState, JobSourceAllocation } from '../src/domain/types';
import type { DailyImportCommand } from '../src/domain/dailyImport';
import type { SourceOrderFields } from '../src/domain/sourceTypes';
import { getJobSourceAllocations } from '../src/domain/jobSources';
import { issueChanges, reviewPlacement } from '../src/domain/orderSchedule';
import { ApiError } from './errors';
import { verifyOrder } from './manualOrders';
import { appendEvent, setOrderNotes } from './sourceData';
import { recalculateReservations } from './inventory';

import { fieldsHash, insertSourceImportReview, insertVersion, reviewFieldsHash } from './sourceData';
import type { OrderContext } from '../src/domain/sourceTypes';

export async function editOrder(client:pg.PoolClient,state:AppState,cmd:Extract<DailyImportCommand,{type:'data.editOrder'}>,actor:string,now:string){
  const id=cmd.sourceOrderId;
  const result=await client.query(`SELECT o.*,v.fields,i.due_date::text due,i.historical_status,i.planning_control,
    i.planning_control_reason,COALESCE(r.quantity_scaled,0) reserved,
    EXISTS(SELECT 1 FROM inventory_ledger WHERE source_order_id=o.id) posted
    FROM source_orders o JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version
    JOIN inventory_orders i ON i.source_order_id=o.id LEFT JOIN inventory_reservations r ON r.source_order_id=o.id
    WHERE o.id=$1 AND o.workspace_id=1 FOR UPDATE OF o,i`,[id]);
  const row=result.rows[0];
  if(!row||row.latest_version!==cmd.version)throw new ApiError(409,'STALE_ORDER_EDIT','Order changed. Reopen the order and review the latest values.');
  const old:SourceOrderFields=row.fields;
  const ctx:OrderContext=row.order_context??{origin:'SAP'};
  const bulk=old.unit==='MT' && ctx.origin==='SAP';
  if(!cmd.confirmed)throw new ApiError(409,'ORDER_CONFIRM','Confirm the changes and reservation impact first.');
  if(!bulk&&cmd.actualMt!==null)throw new ApiError(400,'NOT_SAP_BULK','Actual Quantity is only available for SAP Bulk.');
  if(ctx.actualMt!=null&&cmd.actualMt===null)throw new ApiError(400,'ACTUAL_REQUIRED','A confirmed quantity cannot be cleared.');
  const sapBags=old.unit==='Bags' && ctx.origin==='SAP';
  if(bulk && cmd.quantity!==undefined)throw new ApiError(400,'BULK_CONFIRMATION','Use Actual Quantity for SAP Bulk.');
  if(old.unit==='Bags' && cmd.quantity!==undefined && !Number.isSafeInteger(cmd.quantity))
    throw new ApiError(400,'WHOLE_BAGS','Enter a positive whole number of bags.');
  const previous=bulk ? ctx.actualMt??null : ctx.actualBags??old.quantity;
  const demand=bulk ? cmd.actualMt : cmd.quantity??previous;
  const qtyChanged=demand!==previous;
  const dateChanged=cmd.issueDate!==row.due;
  const partiesChanged=cmd.sold!==old.soldToParty||cmd.ship!==old.shipToParty;
  if(partiesChanged&&(!cmd.sold||!cmd.ship))throw new ApiError(400,'PARTIES_REQUIRED','Enter both parties.');
  if(!qtyChanged&&!dateChanged&&!partiesChanged&&cmd.notes===row.manual_notes)throw new ApiError(400,'NO_CHANGE','No change to save.');
  const linked=state.jobs.filter(j=>j.status!=='cancelled'&&getJobSourceAllocations(j).some(a=>a.sourceOrderId===id));
  if(row.posted||row.delivery_status==='delivered'||row.historical_status!=='pending'||row.planning_control==='cancel'||linked.some(j=>j.status!=='pending'||j.actualStart))
    throw new ApiError(409,'ORDER_EXECUTED','Order locked by production, collection or closure. Review the journal before correcting an execution record.');
  const over=cmd.actualMt!==null&&cmd.actualMt>old.quantity;
  if(qtyChanged&&linked.length&&!over)throw new ApiError(409,'ORDER_SCHEDULED','Review and remove the unstarted allocations before changing demand. Existing cards were not changed.');
  const before={sold:old.soldToParty,ship:old.shipToParty,issueDate:row.due,notes:row.manual_notes,...(bulk?{actualMt:previous}:sapBags?{actualBags:previous}:{quantity:previous})};
  const after=over?{proposedMt:cmd.actualMt,decision:'Above SAP maximum. Sent for review only.'}:
    {sold:cmd.sold,ship:cmd.ship,issueDate:cmd.issueDate,notes:cmd.notes,...(bulk?{actualMt:demand}:sapBags?{actualBags:demand}:{quantity:demand})};
  ctx.edits=[...(ctx.edits??[]),{by:actor,at:now,reason:cmd.reason,before:JSON.stringify(before),after:JSON.stringify(after)}];
  if(over){
    const proposal={...old,quantity:cmd.actualMt!};
    const created=await insertSourceImportReview(client,{id,latest_version:row.latest_version,fields:old},row.latest_import_id,proposal,reviewFieldsHash(proposal),now,'actual');
    if(!created)throw new ApiError(409,'PROPOSAL_EXISTS','This amount has already been submitted. Check pending and resolved reviews before entering a corrected amount.');
    await client.query('UPDATE source_orders SET order_context=$2,updated_at=$3 WHERE id=$1',[id,ctx,now]);
    return appendEvent(state,now,'data.editOrder',actor+' · '+old.doNo+' · Actual above maximum sent for review. No order fields applied.');
  }
  if(qtyChanged){
    if(demand===null || demand<=0)throw new ApiError(400,'INVALID_QUANTITY','Quantity must be positive.');
    if(bulk)ctx.actualMt=demand;
    if(sapBags)ctx.actualBags=demand;
    const pending=bulk && row.planning_control==='review'&&row.planning_control_reason==='Pending Confirmation';
    const unresolved=await client.query("SELECT 1 FROM source_order_discrepancies WHERE source_order_id=$1 AND status='pending' LIMIT 1",[id]);
    if(unresolved.rowCount)throw new ApiError(409,'ORDER_REVIEW','Resolve pending discrepancies in Import review queue before confirming demand.');
    await client.query(`UPDATE inventory_orders SET ordered_quantity_scaled=$2,
      planning_control=CASE WHEN $3 THEN 'active' ELSE planning_control END,
      needs_review=CASE WHEN $3 THEN false ELSE needs_review END,
      planning_control_reason=CASE WHEN $3 THEN NULL ELSE planning_control_reason END,
      updated_at=$4 WHERE source_order_id=$1`,[id,old.unit==='Bags'?demand:Math.round(demand*1000),pending,now]);
  }
  if(dateChanged)await client.query('UPDATE inventory_orders SET due_date=$2,manual_due_date=true,updated_at=$3 WHERE source_order_id=$1',[id,cmd.issueDate,now]);
  const fields={...old,quantity:ctx.origin==='SAP'?old.quantity:demand??old.quantity,soldToParty:cmd.sold,shipToParty:cmd.ship,deliveryDate:cmd.issueDate};
  const version=row.latest_version+1;
  await insertVersion(client,id,version,row.latest_import_id,fields,fieldsHash(fields),now);
  await client.query('UPDATE source_orders SET latest_version=$2,order_context=$3,manual_notes=$4,updated_at=$5 WHERE id=$1',[id,version,ctx,cmd.notes,now]);
  if(qtyChanged||dateChanged)await recalculateReservations(client,now);
  return appendEvent(state,now,'data.editOrder',actor+' · '+old.doNo+' · v'+version+' · '+cmd.reason.slice(0,400));
}

type EditCommand = Extract<DailyImportCommand,{type:'data.quickEdit'}>;
type ReviewCommand = Extract<DailyImportCommand,{type:'data.reviewSchedule'}>;

// The workspace transaction owns the lock, audit events and command id for the whole page.
export async function quickEditOrders(client:pg.PoolClient,state:AppState,command:EditCommand,actor:string,now:string) {
  let next=state, recalculate=false;
  const linked=new Set(state.jobs.flatMap(job=>getJobSourceAllocations(job).map(a=>a.sourceOrderId)));
  for(const patch of command.changes){
    const id=patch.sourceOrderId;
    const row=(await client.query(`SELECT o.do_no, o.delivery_status, i.due_date::text AS due, i.medication, i.fmr_omed,
      i.planning_control, i.historical_status, i.needs_review, EXISTS(SELECT 1 FROM inventory_ledger l WHERE l.source_order_id=o.id) AS posted
      FROM source_orders o LEFT JOIN inventory_orders i ON i.source_order_id=o.id
      WHERE o.workspace_id=1 AND o.id=$1 FOR UPDATE OF o`,[id])).rows[0];
    if(!row)throw new ApiError(409,'ORDER_NOT_FOUND','One order was removed. Reload the order list.');
    const variant=patch.medication!==undefined||patch.fmrOmed!==undefined;
    const changes:string[]=[];
    if(patch.issueDate||variant){
      if(!row.due||row.delivery_status==='delivered'||row.historical_status==='out'||row.planning_control==='cancel')
        throw new ApiError(409,'ORDER_NOT_ACTIVE',row.do_no+' cannot be rescheduled or reassigned to another stock variant.');
      if(patch.issueDate && (row.posted||row.historical_status==='done'||state.jobs.some(j=>j.status==='completed'&&getJobSourceAllocations(j).some(a=>a.sourceOrderId===id))))
        throw new ApiError(409,'ORDER_EXECUTED','Cannot change the Issue Date after production or collection.');
      if(variant&&(row.posted||linked.has(id)||row.needs_review||row.planning_control==='review'))
        throw new ApiError(409,'ORDER_VARIANT_LOCKED',row.do_no+' has linked production, movements or unresolved issues. Its stock variant cannot be changed here.');
      if(variant){
        await client.query(`UPDATE inventory_orders SET medication=COALESCE($2,medication),fmr_omed=COALESCE($3,fmr_omed),
          manual_medication=manual_medication OR $2 IS NOT NULL, manual_fmr_omed=manual_fmr_omed OR $3 IS NOT NULL,updated_at=$4
          WHERE source_order_id=$1`,[id,patch.medication??null,patch.fmrOmed??null,now]);
        if(patch.medication!==undefined)changes.push('Medication '+(row.medication||'—')+' → '+(patch.medication||'—'));
        if(patch.fmrOmed!==undefined)changes.push('FMR/OMED '+(row.fmr_omed||'—')+' → '+(patch.fmrOmed||'—'));
      }
      if(patch.issueDate){
        await verifyOrder(client,id,'Confirmed',command.reason,actor,now,patch.issueDate,true);
        changes.push('Issue Date '+row.due+' → '+patch.issueDate);
      }
      recalculate=true;
    }
    if(patch.notes!==undefined){
      await setOrderNotes(client,next,id,patch.notes,now);
      changes.push(patch.notes?'order notes edited':'order notes cleared');
    }
    next=appendEvent(next,now,'data.quickEdit',actor+' · '+row.do_no+' · '+changes.join(' · '));
  }
  if(recalculate)await recalculateReservations(client,now);
  return next;
}

export async function reviewSchedule(client:pg.PoolClient,state:AppState,command:ReviewCommand,actor:string,now:string){
  const job=state.jobs.find(j=>j.id===command.jobId);
  if(!job)throw new ApiError(409,'UNKNOWN_JOB','This batch no longer exists.');
  const posted=await client.query('SELECT 1 FROM inventory_ledger WHERE job_id=$1 LIMIT 1',[job.id]);
  if(posted.rowCount)throw new ApiError(409,'POSTED_JOB_IMMUTABLE','A batch with recorded movements cannot be changed.');
  const links=getJobSourceAllocations(job);
  const rows=await client.query<{id:string;due:string;latest_version:number;fields:SourceOrderFields;planning_control:string}>(
    `SELECT o.id,i.due_date::text AS due,o.latest_version,v.fields,i.planning_control
     FROM source_orders o JOIN inventory_orders i ON o.id=i.source_order_id
     JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version
     WHERE o.workspace_id=1 AND o.id=ANY($1::text[])`,[links.map(a=>a.sourceOrderId)]);
  const byId=new Map(rows.rows.map(r=>[r.id,r]));
  const changes=issueChanges(job,new Map(rows.rows.map(r=>[r.id,r.due])));
  if(!changes.length)throw new ApiError(409,'NO_DATE_CHANGE','No outstanding Issue Date change remains.');
  const refreshed=links.map((a):JobSourceAllocation=>{
    const current=byId.get(a.sourceOrderId);
    if(!current||current.planning_control!=='active')throw new ApiError(409,'ORDER_BLOCKED','Review held, cancelled or blocked orders first.');
    if(current.due===a.sourceSnapshot.deliveryDate)return a;
    const f=current.fields;
    if(f.unit!==a.sourceSnapshot.unit||f.materialCode!==a.sourceSnapshot.materialCode||f.quantity!==a.sourceSnapshot.quantity)
      throw new ApiError(409,'ORDER_CHANGED','Other order details changed. Review the allocation separately.');
    return {...a,sourceOrderVersion:current.latest_version,sourceSnapshot:{...a.sourceSnapshot,doNo:f.doNo,quantity:f.quantity,materialCode:f.materialCode,unit:f.unit,
      description:f.description,soldToParty:f.soldToParty,shipToParty:f.shipToParty,deliveryDate:current.due}};
  });
  const result=reviewPlacement(state,job,command.date,command.lineId,Date.parse(now));
  const updated={...result.state,jobs:result.state.jobs.map(j=>j.id!==job.id?j:{...j,updatedAt:now,
    ...(j.sourceAllocations?.length?{sourceAllocations:refreshed}:{sourceSnapshot:refreshed[0].sourceSnapshot,sourceOrderVersion:refreshed[0].sourceOrderVersion})})};
  const summary=changes.map(c=>c.doNo+' '+c.before+' → '+c.after).join(', ');
  return appendEvent(updated,now,'data.reviewSchedule',actor+' reviewed '+job.lineId+' '+job.date+' → '+command.lineId+' '+command.date+' · '+summary.slice(0,800));
}
