import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { HandoverCategory, HandoverListResponse, HandoverNote, PortableHandoverData } from '../src/domain/handover';
import { validatePortableHandoverData } from '../src/domain/handover';
import type { LineId } from '../src/domain/types';
import { productLabel } from '../src/lib/productLabel';
import type { CommandActor } from './store';
import { ApiError } from './errors';

interface HandoverRow {
  id:string; shift_date:string|Date; category:HandoverCategory; note:string; line_id:LineId|null;
  job_id:string|null; source_order_id:string|null; job_label_snapshot:string|null; order_label_snapshot:string|null;
  created_at:string|Date; created_by_username:string; resolved_at:string|Date|null; resolved_by_username:string|null;
}

export interface HandoverQuery { shiftDate?:string; status:'open'|'resolved'|'all'; lineId?:LineId; page:number; search?:string }
export interface CreateHandoverInput { shiftDate:string; category:HandoverCategory; note:string; lineId?:LineId; jobId?:string; sourceOrderId?:string }

export async function listHandoverNotes(client:pg.Pool|pg.PoolClient, revision:number, input:HandoverQuery):Promise<HandoverListResponse>{
  const where=['workspace_id=1']; const values:unknown[]=[];
  if(input.shiftDate){values.push(input.shiftDate);where.push(`shift_date=$${values.length}::date`);}
  if(input.status==='open')where.push('resolved_at IS NULL');
  else if(input.status==='resolved')where.push('resolved_at IS NOT NULL');
  if(input.lineId){values.push(input.lineId);where.push(`line_id=$${values.length}`);}
  if(input.search){values.push(`%${escapeLike(input.search)}%`);where.push(`(note ILIKE $${values.length} ESCAPE '!' OR COALESCE(job_label_snapshot,'') ILIKE $${values.length} ESCAPE '!' OR COALESCE(order_label_snapshot,'') ILIKE $${values.length} ESCAPE '!' OR created_by_username ILIKE $${values.length} ESCAPE '!' OR COALESCE(resolved_by_username,'') ILIKE $${values.length} ESCAPE '!')`);}
  const clause=where.join(' AND '),pageSize=50,offset=(input.page-1)*pageSize;
  const count=await client.query<{total:string}>(`SELECT count(*)::text total FROM handover_notes WHERE ${clause}`,values);
  values.push(pageSize,offset);
  const rows=await client.query<HandoverRow>(`SELECT id,shift_date::text,category,note,line_id,job_id,source_order_id,job_label_snapshot,order_label_snapshot,created_at,created_by_username,resolved_at,resolved_by_username FROM handover_notes WHERE ${clause} ORDER BY (resolved_at IS NULL) DESC,shift_date DESC,created_at DESC,id LIMIT $${values.length-1} OFFSET $${values.length}`,values);
  return{revision,notes:rows.rows.map(note),total:Number(count.rows[0]?.total??0),page:input.page,pageSize};
}

export async function createHandoverNote(client:pg.PoolClient,input:CreateHandoverInput,actor:CommandActor,nowIso:string):Promise<void>{
  let lineId=input.lineId??null,jobLabel:string|null=null,orderLabel:string|null=null;
  if(input.jobId){
    const result=await client.query<{line_id:LineId;payload:any}>('SELECT line_id,payload FROM jobs WHERE workspace_id=1 AND id=$1',[input.jobId]);
    const job=result.rows[0];if(!job)throw new ApiError(404,'JOB_NOT_FOUND','Linked production card not found.');
    if(lineId&&lineId!==job.line_id)throw new ApiError(400,'HANDOVER_LINK_MISMATCH','The selected PM does not match the production card.');
    lineId=lineId??job.line_id;jobLabel=[productLabel({productCode:job.payload?.productCode,description:job.payload?.description??''}),job.payload?.orderNo].filter(Boolean).join(' · ').slice(0,500)||input.jobId;
  }
  if(input.sourceOrderId){
    const result=await client.query<{do_no:string;fields:any}>(`SELECT o.do_no,v.fields FROM source_orders o JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version WHERE o.workspace_id=1 AND o.id=$1`,[input.sourceOrderId]);
    const order=result.rows[0];if(!order)throw new ApiError(404,'SOURCE_NOT_FOUND','Linked customer order not found.');
    orderLabel=[`DO ${order.do_no}`,productLabel(order.fields??{}),order.fields?.soldToParty].filter(Boolean).join(' · ').slice(0,500);
    if(input.jobId){const allocation=await client.query('SELECT 1 FROM job_source_allocations WHERE job_id=$1 AND source_order_id=$2',[input.jobId,input.sourceOrderId]);if(!allocation.rowCount)throw new ApiError(400,'HANDOVER_LINK_MISMATCH','The selected order is not allocated to the production card.');}
  }
  await client.query(`INSERT INTO handover_notes(id,workspace_id,shift_date,category,note,line_id,job_id,source_order_id,job_label_snapshot,order_label_snapshot,created_at,created_by_user_id,created_by_username) VALUES($1,1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$11::uuid,$12)`,[randomUUID(),input.shiftDate,input.category,input.note,lineId,input.jobId??null,input.sourceOrderId??null,jobLabel,orderLabel,nowIso,actor.id,actor.username]);
}

export async function resolveHandoverNote(client:pg.PoolClient,id:string,actor:CommandActor,nowIso:string):Promise<void>{
  const result=await client.query(`UPDATE handover_notes SET resolved_at=$2::timestamptz,resolved_by_user_id=$3::uuid,resolved_by_username=$4 WHERE workspace_id=1 AND id=$1 AND resolved_at IS NULL RETURNING id`,[id,nowIso,actor.id,actor.username]);
  if(result.rowCount)return;
  const existing=await client.query<{resolved_at:string|Date|null}>('SELECT resolved_at FROM handover_notes WHERE workspace_id=1 AND id=$1',[id]);
  if(!existing.rowCount)throw new ApiError(404,'HANDOVER_NOT_FOUND','Handover note not found.');
  throw new ApiError(409,'HANDOVER_ALREADY_RESOLVED','This handover note was already resolved.');
}

export async function transfers(client:pg.Pool|pg.PoolClient,date?:string){
  const result=await client.query<import('../src/domain/handover').Transfer>(`SELECT id,shift_date::text AS date,
    submitted_at AS "submittedAt",submitted_by AS "submittedBy",items,acknowledged_at AS "acknowledgedAt",acknowledged_by AS "acknowledgedBy"
    FROM shift_transfers WHERE workspace_id=1 AND ($1::date IS NULL OR shift_date=$1 OR acknowledged_at IS NULL)
    ORDER BY submitted_at DESC`,[date??null]);
  return result.rows.map(r=>({...r,submittedAt:new Date(r.submittedAt).toISOString(),acknowledgedAt:r.acknowledgedAt?new Date(r.acknowledgedAt).toISOString():null}));
}

export async function transferItems(client:pg.PoolClient,state:import('../src/domain/types').AppState,date:string){
  const notes=await client.query<{id:string;note:string;line_id:string}>(`SELECT id,note,line_id FROM handover_notes WHERE workspace_id=1
    AND resolved_at IS NULL AND shift_date<=$1 ORDER BY shift_date,created_at`,[date]);
  const cards=state.jobs.filter(j=>j.date<=date&&(j.status==='running'||j.status==='pending')).sort((a,b)=>a.date.localeCompare(b.date)||a.lineId.localeCompare(b.lineId)||a.sequence-b.sequence);
  return [...cards.map(j=>({kind:'card' as const,id:j.id,label:[j.date,j.lineId,productLabel(j),j.orderNo,
    j.mode==='bags'?j.bagCount+' Bags':j.quantityMt+' MT',j.status,j.issue?.reason,j.pauseIntervals?.find(p=>!p.resumedAt)?.reason,j.binNeedsReview?'Check bin':''].filter(Boolean).join(' · ').slice(0,3000)})),
    ...notes.rows.map(n=>({kind:'note' as const,id:n.id,label:(n.line_id||'All PMs')+' · '+n.note}))];
}

export async function signShift(client:pg.PoolClient,state:import('../src/domain/types').AppState,action:{date:string}|{transferId:string},username:string,now:string){
  if('date' in action){
    const items=await transferItems(client,state,action.date);
    const saved=await client.query('INSERT INTO shift_transfers(id,workspace_id,shift_date,submitted_at,submitted_by,items) VALUES ($1,1,$2,$3,$4,$5::jsonb) ON CONFLICT DO NOTHING',[randomUUID(),action.date,now,username,JSON.stringify(items)]);
    if(!saved.rowCount)throw new ApiError(409,'SHIFT_PENDING','Acknowledge the outstanding handover for this date first.');
  }else{
    const saved=await client.query('UPDATE shift_transfers SET acknowledged_at=$2,acknowledged_by=$3 WHERE workspace_id=1 AND id=$1 AND acknowledged_at IS NULL',[action.transferId,now,username]);
    if(!saved.rowCount)throw new ApiError(409,'SHIFT_CHANGED','This handover has already been acknowledged or removed.');
  }
}

export async function exportHandoverData(client:pg.Pool|pg.PoolClient):Promise<PortableHandoverData>{
  const result=await client.query<HandoverRow>('SELECT id,shift_date::text,category,note,line_id,job_id,source_order_id,job_label_snapshot,order_label_snapshot,created_at,created_by_username,resolved_at,resolved_by_username FROM handover_notes WHERE workspace_id=1 ORDER BY shift_date,created_at,id');
  const history=await transfers(client);
  return{notes:result.rows.map(note),...(history.length?{transfers:history}:{})};
}
export async function clearHandoverData(client:pg.PoolClient){await client.query('DELETE FROM shift_transfers WHERE workspace_id=1');await client.query('DELETE FROM handover_notes WHERE workspace_id=1');}
export async function restoreHandoverData(client:pg.PoolClient,value:PortableHandoverData){
  const data=validatePortableHandoverData(value);
  for(const t of data.transfers??[])await client.query('INSERT INTO shift_transfers(id,workspace_id,shift_date,submitted_at,submitted_by,items,acknowledged_at,acknowledged_by) VALUES ($1,1,$2,$3,$4,$5::jsonb,$6,$7)',[t.id,t.date,t.submittedAt,t.submittedBy,JSON.stringify(t.items),t.acknowledgedAt,t.acknowledgedBy]);
  for(let offset=0;offset<data.notes.length;offset+=1000){const rows=data.notes.slice(offset,offset+1000);await client.query(`INSERT INTO handover_notes(id,workspace_id,shift_date,category,note,line_id,job_id,source_order_id,job_label_snapshot,order_label_snapshot,created_at,created_by_username,resolved_at,resolved_by_username) SELECT id,1,shift_date::date,category,note,line_id,job_id,source_order_id,job_label_snapshot,order_label_snapshot,created_at::timestamptz,created_by_username,resolved_at::timestamptz,resolved_by_username FROM jsonb_to_recordset($1::jsonb) x(id text,shift_date text,category text,note text,line_id text,job_id text,source_order_id text,job_label_snapshot text,order_label_snapshot text,created_at text,created_by_username text,resolved_at text,resolved_by_username text)`,[JSON.stringify(rows.map(row=>({id:row.id,shift_date:row.shiftDate,category:row.category,note:row.note,line_id:row.lineId,job_id:row.jobId,source_order_id:row.sourceOrderId,job_label_snapshot:row.jobLabelSnapshot,order_label_snapshot:row.orderLabelSnapshot,created_at:row.createdAt,created_by_username:row.createdByUsername,resolved_at:row.resolvedAt,resolved_by_username:row.resolvedByUsername})))]);}
}

function note(row:HandoverRow):HandoverNote{return{id:row.id,shiftDate:String(row.shift_date).slice(0,10),category:row.category,note:row.note,lineId:row.line_id,jobId:row.job_id,sourceOrderId:row.source_order_id,jobLabelSnapshot:row.job_label_snapshot,orderLabelSnapshot:row.order_label_snapshot,createdAt:new Date(row.created_at).toISOString(),createdByUsername:row.created_by_username,resolvedAt:row.resolved_at?new Date(row.resolved_at).toISOString():null,resolvedByUsername:row.resolved_by_username};}
function escapeLike(value:string){return value.replace(/[!%_]/g,match=>'!'+match);}
