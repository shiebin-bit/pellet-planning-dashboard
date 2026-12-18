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
    return {...a,sourceOrderVersion:current.latest_version,sourceSnapshot:{doNo:f.doNo,quantity:f.quantity,materialCode:f.materialCode,unit:f.unit,
      description:f.description,soldToParty:f.soldToParty,shipToParty:f.shipToParty,deliveryDate:current.due}};
  });
  const result=reviewPlacement(state,job,command.date,command.lineId,Date.parse(now));
  const updated={...result.state,jobs:result.state.jobs.map(j=>j.id!==job.id?j:{...j,updatedAt:now,
    ...(j.sourceAllocations?.length?{sourceAllocations:refreshed}:{sourceSnapshot:refreshed[0].sourceSnapshot,sourceOrderVersion:refreshed[0].sourceOrderVersion})})};
  const summary=changes.map(c=>c.doNo+' '+c.before+' → '+c.after).join(', ');
  return appendEvent(updated,now,'data.reviewSchedule',actor+' reviewed '+job.lineId+' '+job.date+' → '+command.lineId+' '+command.date+' · '+summary.slice(0,800));
}
