import { randomUUID, createHash } from 'node:crypto';
import type pg from 'pg';
import type { DailyImportCommand, MatchDecision } from '../src/domain/dailyImport';
import type { OrderContext, SourceImportInput, SourceOrderFields, ManualMatch } from '../src/domain/sourceTypes';
import { ApiError } from './errors';
import { fieldsHash, insertVersion } from './sourceData';
import { recalculateReservations } from './inventory';

type ManualCommand = Extract<DailyImportCommand,{type:'data.createManualOrder'}>;
type OrderRow = {
  id:string; latest_version:number; latest_import_id:string; fields:SourceOrderFields;
  order_context:OrderContext | null; delivery_status:string;
};
const currentOrders = `SELECT o.id,o.latest_version,o.latest_import_id,o.order_context,o.delivery_status,v.fields
  FROM source_orders o JOIN source_order_versions v ON v.source_order_id=o.id AND v.version=o.latest_version
  WHERE o.workspace_id=1`;
const norm = (s:string) => s.trim().toUpperCase();
export const orderKey = (row:{doNo:string;materialCode:string}) => JSON.stringify([norm(row.doNo),norm(row.materialCode)]);

export async function manualInput(client:pg.PoolClient, command:ManualCommand, today:string):Promise<SourceImportInput> {
  const item = (await client.query(`SELECT material_code,description,unit,bag_weight_kg FROM inventory_items
    WHERE workspace_id=1 AND id=$1`,[command.itemId])).rows[0];
  if(!item) throw new ApiError(400,'UNKNOWN_PRODUCT','Select an existing stock product.');
  if(item.material_code.length>80 || item.description.length>200)
    throw new ApiError(400,'INVALID_PRODUCT','The stock code or description exceeds the order limits (80 / 200 characters).');
  if(command.issueDate<today) throw new ApiError(400,'PAST_ISSUE_DATE','Choose today or a future Issue Date.');
  const bags=item.unit==='Bags';
  const q=command.quantity;
  if(q<=0 || q>1e8 || (bags ? !Number.isSafeInteger(q) : Number(q.toFixed(3))!==q))
    throw new ApiError(400,'INVALID_QUANTITY','Enter positive whole Bags or MT to three decimal places.');
  if(bags && ![25,50].includes(Number(item.bag_weight_kg))) throw new ApiError(400,'BAG_WEIGHT',"Configure this product's bag weight in Stock first.");
  const doNo=command.doNo || (command.origin==='WhatsApp'?'WA-':'MAN-')+randomUUID().slice(0,8).toUpperCase();
  const duplicate=await client.query(`SELECT 1 FROM source_orders WHERE workspace_id=1 AND
    lower(btrim(material_code))=lower(btrim($2)) AND (lower(btrim(do_no))=lower($1) OR lower(order_context->>'originalDo')=lower($1))`,[doNo,item.material_code]);
  if(duplicate.rowCount) throw new ApiError(409,'DUPLICATE_ORDER','That DO and material already exist. Open the existing order.');
  const row:SourceOrderFields={doNo,materialCode:item.material_code,description:item.description,unit:item.unit,
    soldToParty:command.customer,shipToParty:command.customer,quantity:q,deliveryDate:command.issueDate,
    medication:command.medication,fmrOmed:command.fmrOmed,deliveryLeadDays:null,daysOutstanding:null,remark:''};
  return {fileName:command.origin+' order '+doNo,sheetName:command.origin,asOfDate:today,
    digest:createHash('sha256').update(randomUUID()).digest('hex'),rows:[row],useExistingStock:command.useExistingStock};
}

export async function recordManualOrigin(client:pg.PoolClient,command:ManualCommand,row:SourceOrderFields,username:string){
  const result=await client.query(`UPDATE source_orders SET order_context=$3::jsonb, manual_notes=$4
    WHERE workspace_id=1 AND do_no=$1 AND material_code=$2 AND order_context IS NULL RETURNING id`,
    [row.doNo,row.materialCode,JSON.stringify({origin:command.origin,enteredBy:username,originalDo:row.doNo}),command.notes]);
  if(result.rowCount!==1) throw new ApiError(409,'DUPLICATE_ORDER','Check the existing order before saving.');
  await client.query('UPDATE inventory_orders SET manual_medication=$2,manual_fmr_omed=$3 WHERE source_order_id=$1',
    [result.rows[0].id,!!row.medication,!!row.fmrOmed]);
}

async function revise(client:pg.PoolClient,order:OrderRow,fields:SourceOrderFields,now:string){
  const version=order.latest_version+1;
  await insertVersion(client,order.id,version,order.latest_import_id,fields,fieldsHash(fields),now);
  await client.query('UPDATE source_orders SET do_no=$2,latest_version=$3,updated_at=$4 WHERE id=$1',[order.id,fields.doNo,version,now]);
}

export async function verifyOrder(client:pg.PoolClient,id:string,action:string,reason:string,by:string,now:string,issueDate?:string|null,deferReservations=false){
  const order=(await client.query<OrderRow>(currentOrders+' AND o.id=$1 FOR UPDATE OF o',[id])).rows[0];
  if(!order) throw new ApiError(404,'ORDER_NOT_FOUND','Order no longer exists.');
  if(issueDate && issueDate!==order.fields.deliveryDate){
    if((await client.query(`SELECT 1 FROM inventory_ledger WHERE source_order_id=$1
       UNION ALL SELECT 1 FROM job_source_allocations a JOIN jobs j ON a.job_id=j.id WHERE a.source_order_id=$1 AND j.status='completed'
       UNION ALL SELECT 1 FROM inventory_orders WHERE source_order_id=$1 AND historical_status IN ('done','out') LIMIT 1`,[id])).rowCount)
      throw new ApiError(409,'ORDER_EXECUTED','Completed production and collection dates are locked.');
    if(order.delivery_status==='delivered') throw new ApiError(409,'ALREADY_DELIVERED','Collected orders cannot be rescheduled.');
    const changed=await client.query(`UPDATE inventory_orders SET due_date=$2, manual_due_date=true, updated_at=$3
      WHERE source_order_id=$1 AND historical_status<>'out' AND planning_control<>'cancel'`,[id,issueDate,now]);
    if(!changed.rowCount) throw new ApiError(409,'ORDER_NOT_ACTIVE','This order cannot be rescheduled.');
    await revise(client,order,{...order.fields,deliveryDate:issueDate},now);
    action='Issue Date '+order.fields.deliveryDate+' to '+issueDate;
    if(!deferReservations)await recalculateReservations(client,now);
  }
  const context:OrderContext={...(order.order_context??{origin:'SAP'}),verified:{action,by,at:now,reason}};
  await client.query(`UPDATE source_orders SET order_context=$2::jsonb,updated_at=$3,
    sap_presence=CASE WHEN (sap_presence->>'misses')::int>0 AND $4='Confirmed'
      THEN jsonb_set(sap_presence,'{verifiedAt}',to_jsonb($3::timestamptz)) ELSE sap_presence END
    WHERE id=$1`,[id,JSON.stringify(context),now,action]);
  return action;
}

export async function matchManualOrders(db:pg.Pool|pg.PoolClient,inputs:SourceImportInput[]){
  const manual=(await db.query<OrderRow>(currentOrders+` AND o.order_context->>'origin' IN ('Manual','WhatsApp')
    AND o.order_context->>'sapDo' IS NULL ORDER BY o.updated_at DESC,o.id`)).rows;
  const matches=new Map<string,ManualMatch[]>();
  const exact=new Map<string,OrderRow>();
  if(!manual.length) return {matches,exact,manual};
  const existing=new Set((await db.query('SELECT do_no,material_code FROM source_orders WHERE workspace_id=1')).rows
    .map(row=>orderKey({doNo:row.do_no,materialCode:row.material_code})));
  const incoming=inputs.flatMap(input=>input.rows);
  const keys=new Set(incoming.map(orderKey));
  for(const order of manual) if(keys.has(orderKey(order.fields))) exact.set(orderKey(order.fields),order);
  for(const row of incoming){
    const key=orderKey(row);
    if(existing.has(key)) continue;
    const candidates:ManualMatch[]=[];
    const customers=[row.soldToParty,row.shipToParty].map(norm).filter(Boolean);
    for(const order of manual){
      const f=order.fields;
      if(exact.has(orderKey(f)) || norm(row.materialCode)!==norm(f.materialCode) || f.unit!==row.unit) continue;
      if(!customers.includes(norm(f.soldToParty)) && !(row.quantity===f.quantity && row.deliveryDate===f.deliveryDate)) continue;
      candidates.push({sourceOrderId:order.id,doNo:f.doNo,customer:f.soldToParty,issueDate:f.deliveryDate,
        quantity:f.quantity,origin:order.order_context!.origin});
    }
    if(candidates.length) matches.set(key,candidates);
  }
  return {matches,exact,manual};
}

export async function resolveMatches(client:pg.PoolClient,inputs:SourceImportInput[],decisions:MatchDecision[],now:string){
  const {matches,exact,manual}=await matchManualOrders(client,inputs);
  const choices=new Map(decisions.map(row=>[orderKey(row),row.sourceOrderId]));
  const used=new Set<string>();
  const conflict=()=>new ApiError(409,'CHECK_MANUAL_ORDERS','Review possible manual orders. Choose a separate order or link each existing order only once.');
  if(choices.size!==decisions.length || choices.size!==matches.size) throw conflict();
  for(const row of inputs.flatMap(input=>input.rows)){
    const key=orderKey(row);
    let order=exact.get(key);
    if(matches.has(key)){
      const id=choices.get(key);
      if(id===null) continue;
      if(!id || used.has(id) || !matches.get(key)!.some(candidate=>candidate.sourceOrderId===id)) throw conflict();
      order=manual.find(entry=>entry.id===id)!;
      await revise(client,order,{...order.fields,doNo:row.doNo},now);
    }
    if(!order) continue;
    used.add(order.id);
    await client.query('UPDATE source_orders SET order_context=$2::jsonb,updated_at=$3 WHERE id=$1',
      [order.id,JSON.stringify({...order.order_context,sapDo:row.doNo}),now]);
  }
  return used.size;
}
