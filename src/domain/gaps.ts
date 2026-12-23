import {getAvailableIntervals,getRate,getScheduledJobs} from './engine';
import {preferredLinesForProduct} from './linePreferences';
import type {AppState,Job,LineId,LineSchedule,Settings} from './types';
import type {InventoryOrderProgress} from './inventoryTypes';

export type Gap={date:string;lineId:LineId;start:number;end:number};

export function freeSlots(settings:Settings,date:string,line:LineSchedule,now:number):Gap[]{
  const result:Gap[]=[];
  const occupied=line.jobs.flatMap(j=>j.segments).sort((a,b)=>a.start-b.start);
  for(const period of getAvailableIntervals(settings,line.lineId,date)){
    let cursor=Math.max(period.start,Math.ceil(now/60000)*60000);
    const add=(until:number)=>{
      const start=Math.ceil(cursor),end=Math.floor(until);
      if(end-start>=60000)result.push({lineId:line.lineId,date,start,end});
    };
    for(const s of occupied){
      if(s.end<=cursor)continue;
      if(s.start>=period.end)break;
      add(s.start);
      cursor=Math.max(cursor,s.end);
    }
    add(period.end);
  }
  return result;
}

// Both preview and commit run the production scheduler. Never displace another card,
// including its clean-up windows, a locked batch or a later planning date.
export function gapPlacement(state:AppState,gap:Gap){
  const existing=getScheduledJobs(state);
  const before=new Map(existing.map(j=>[j.id,j]));
  const next=existing.find(j=>j.date===gap.date&&j.lineId===gap.lineId&&j.plannedStart!==null&&j.plannedStart>=gap.end);
  const day=state.jobs.filter(j=>j.date===gap.date&&j.lineId===gap.lineId).sort((a,b)=>a.sequence-b.sequence||a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));
  const at=next?day.findIndex(j=>j.id===next.id):day.length;
  return (job:Job)=>{
    const line=day.slice();
    line.splice(at,0,{...job,notBefore:new Date(gap.start).toISOString()});
    const numbered=new Map(line.map((j,i)=>[j.id,{...j,sequence:i+1}]));
    const jobs=[...state.jobs.map(j=>numbered.get(j.id)??j),numbered.get(job.id)!];
    const scheduled=getScheduledJobs({...state,jobs});
    const placed=scheduled.find(j=>j.id===job.id);
    if(!placed?.plannedStart||!placed.plannedEnd||placed.plannedStart!==gap.start||placed.plannedEnd>gap.end+.001||
      placed.segments.some((s,i)=>i>0&&s.start>placed.segments[i-1].end+.001))return null;
    for(const j of scheduled){
      if(j.id===job.id||j.lineId!==gap.lineId)continue;
      const old=before.get(j.id);
      if(!old||j.segments.length!==old.segments.length||j.segments.some((s,i)=>{
        const prev=old.segments[i];
        return s.kind!==prev.kind||s.start!==prev.start||s.end!==prev.end;
      }))return null;
    }
    return {jobs,placed};
  };
}

export function gapOptions(state:AppState,gap:Gap,orders:InventoryOrderProgress[]){
  const place=gapPlacement({...state,jobs:state.jobs.filter(j=>j.lineId===gap.lineId)},gap);
  const cache=new Map<string,{end:number;cleanup:number}|null>();
  const rows=[];
  for(const o of orders){
    if(!o.planningEligible||!o.version||o.netToPlan<=0||o.needsReview||o.planningControl!=='active'||o.historicalStatus!=='pending')continue;
    const bags=o.unit==='Bags';
    if(bags&&(!o.bagWeightKg||!Number.isInteger(o.netToPlan)))continue;
    const quantityMt=bags?o.netToPlan*o.bagWeightKg!/1000:o.netToPlan;
    if(quantityMt/getRate(state.settings,gap.lineId,o.materialCode)*3600000>gap.end-gap.start+.001)continue;
    const key=JSON.stringify([o.itemId,o.medication,o.fmrOmed,quantityMt]);
    if(!cache.has(key)){
      const stamp=new Date(gap.start).toISOString();
      const job:Job={id:'preview-'+o.sourceOrderId,date:gap.date,lineId:gap.lineId,sequence:1,
        productCode:o.materialCode,description:o.description,inventoryItemId:o.itemId,medication:o.medication,fmrOmed:o.fmrOmed,
        orderNo:o.doNo,mode:bags?'bags':'bulk',quantityMt,bagCount:bags?o.netToPlan:null,
        status:'pending',actualStart:null,actualEnd:null,bin:'',binNeedsReview:false,remarks:'',createdAt:stamp,updatedAt:stamp};
      try{
        const slot=place(job)?.placed;
        cache.set(key,slot?{end:slot.plannedEnd!,cleanup:slot.changeoverMinutes}:null);
      }catch{cache.set(key,null);}
    }
    const timing=cache.get(key);
    if(timing)rows.push({order:o,...timing,preferred:state.settings.linePreferences?.enabled!==false&&preferredLinesForProduct(state.settings,o).includes(gap.lineId)});
  }
  return rows.sort((a,b)=>a.order.dueDate.localeCompare(b.order.dueDate)||Number(b.preferred)-Number(a.preferred)||a.cleanup-b.cleanup||a.end-b.end);
}
