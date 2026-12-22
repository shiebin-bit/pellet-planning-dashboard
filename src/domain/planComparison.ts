import { projectInventoryDraft } from './draftBulkAdjustment';
import { getJobSourceAllocations } from './jobSources';
import type { InventoryDraftPreview, InventoryOrderProgress } from './inventoryTypes';
import type { AppState } from './types';

export function compareMetrics(state: AppState, plan: InventoryDraftPreview, orders: InventoryOrderProgress[]) {
  const {byId, utilization, invalid} = projectInventoryDraft(state, plan, plan.jobs);
  const dates = new Map(plan.demand.map(d=>[d.sourceOrderId,d.dueDate]));
  orders.forEach(o=>dates.set(o.sourceOrderId,o.dueDate));
  const missing = new Set(plan.backlog.flatMap(d=>d.sourceOrderId && (d.sourceAllocationQuantity ?? d.quantity)>0 ? [d.sourceOrderId] : []));
  const late = new Set<string>();
  let finish=0, changes=0;
  function record(end:number | null, ids:string[], change:boolean) {
    if(change) changes++;
    if(!end) return;
    finish=Math.max(finish,end);
    for(const id of ids) {
      const due=dates.get(id);
      if(due && end >= Date.parse(due+'T00:00:00+08:00')+86400000) late.add(id);
    }
  }
  for(const row of plan.jobs) {
    const job=byId.get(row.draftId)!;
    record(job.plannedEnd, row.sourceAllocations?.map(a=>a.sourceOrderId) ?? (row.sourceOrderId?[row.sourceOrderId]:[]), job.changeoverMinutes>0);
  }
  for(const row of [...plan.carryovers,...plan.carryoverBacklog]) {
    const job=byId.get(row.jobId);
    if(!job)continue;
    const ids=getJobSourceAllocations(job).map(a=>a.sourceOrderId);
    if(!('segments' in row) || !Array.isArray(row.segments)) { ids.forEach(id=>missing.add(id)); continue; }
    const end=row.segments.reduce((n,s)=>Math.max(s.end,n),0);
    record(end||job.plannedEnd,ids,row.segments.some(s=>s.kind==='changeover')||row.kind==='reschedule'&&job.changeoverMinutes>0);
  }
  missing.forEach(id=>late.delete(id));
  const available=utilization.reduce((n,r)=>n+r.available,0);
  const hours=utilization.reduce((n,r)=>n+r.hours,0);
  return {utilisation:available?Math.round(100*hours/available):null, late:late.size, unplanned:missing.size, changes, finish, invalid};
}
