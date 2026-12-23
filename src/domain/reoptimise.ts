import {getBoard,getScheduledJobs} from './engine';
import {getJobSourceAllocations} from './jobSources';
import {getLinePreferenceTier} from './linePreferences';
import {LINE_IDS,type AppState,type Job,type ScheduledJob,type LineId} from './types';

export type Metrics={utilisation:number|null;late:number;changes:number;finish:number|null;spill:number};
export type PlanChange={reason:string;id:string;reference:string;product:string;description:string;from:LineId;to:LineId;before:number;previousEnd:number;after:number;end:number;overflow:boolean};
export type PlanReview={shiftStart:number;shiftEnd:number;date:string;asOf:string;revision:number;signature:string;before:Metrics;after:Metrics;changes:PlanChange[];protectedCount:number;message:string};
const byTime=(a:Job,b:Job)=>a.sequence-b.sequence||a.id.localeCompare(b.id);
const sameTime=(a:ScheduledJob,b:ScheduledJob)=>a.lineId===b.lineId&&a.plannedStart===b.plannedStart&&a.plannedEnd===b.plannedEnd;
function better(a:number[],b:number[]){
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return a[i]<b[i];
  return false;
}

// Local improvement search. Try moving one complete batch into a free gap or to the end of a PM.
// Every candidate is timed by the same scheduler that renders the board.
export function optimise(state:AppState,date:string,asOf:string,protectedIds:Set<string>,dates:Map<string,string>){
  const now=Date.parse(asOf),board=getBoard(state,date);
  const original=getScheduledJobs(state);
  const before=new Map(original.map(j=>[j.id,j]));
  const day=state.jobs.filter(j=>j.date===date&&j.status!=='cancelled'&&j.quantityMt>0);
  const movable=day.filter(j=>j.status==='pending'&&!j.issue&&!j.actualStart&&!j.actualEnd&&j.actualQuantityMt==null&&
    !j.lockedSegments?.length&&!j.continuationPlan&&!protectedIds.has(j.id));
  const ids=new Set(movable.map(j=>j.id));
  const windows=new Map(board.lines.map(l=>[l.lineId,l.workingWindow]));
  const capacity=board.lines.reduce((sum,l)=>sum+l.availableMinutes,0);
  const due=new Map(day.map(j=>[j.id,getJobSourceAllocations(j).map(a=>({
    id:a.sourceOrderId,deadline:Date.parse((dates.get(a.sourceOrderId)||a.sourceSnapshot.deliveryDate)+'T00:00:00+08:00')+86400000
  })).filter(a=>Number.isFinite(a.deadline))]));
  const firstDue=(j:Job)=>Math.min(...(due.get(j.id)??[]).map(a=>a.deadline),Infinity);
  const score=(schedule:ScheduledJob[])=>{
    let finish=0,changes=0,spill=0,minutes=0,tardy=0,preference=0,customerFinish=0,customerSpill=0;
    const late=new Set<string>();
    for(const j of schedule){
      const w=windows.get(j.lineId)!;
      for(const s of j.segments)if(s.kind==='production')minutes+=Math.max(0,Math.min(s.end,w.end)-Math.max(s.start,w.start))/60000;
      if(j.date!==date)continue;
      const end=j.plannedEnd??0;
      if(j.changeoverMinutes>0)changes++;
      finish=Math.max(end,finish);
      if(end>w.end)spill++;
      for(const a of due.get(j.id)??[])if(end>a.deadline){late.add(a.id);tardy+=(end-a.deadline)/60000;}
      if(!ids.has(j.id))continue;
      preference+=getLinePreferenceTier(state.settings,j,j.lineId);
      if(j.productionPurpose!=='mts'){
        if(end>w.end)customerSpill++;
        customerFinish+=Math.round((end-board.start)/60000);
      }
    }
    const metrics:Metrics={finish:finish||null,late:late.size,changes,spill,utilisation:capacity>0?Math.round(minutes/capacity*1000)/10:null};
    return {metrics,rank:[late.size,Math.round(tardy),customerSpill,spill,Math.round(finish/60000),changes,preference,customerFinish]};
  };
  const baseline=score(original);
  const axis={shiftStart:board.start,shiftEnd:board.end};
  const unchanged=(message:string)=>({...axis,jobs:state.jobs,before:baseline.metrics,after:baseline.metrics,changes:[] as PlanChange[],protectedCount:day.length-movable.length,message});
  if(!movable.length)return unchanged('No eligible unstarted batches on this date.');
  if(now>=board.end)return unchanged('This shift has ended. Use Generate planning to review carryovers.');
  const floor=Math.ceil(now/60000)*60000;
  const current=day.map(j=>ids.has(j.id)&&floor>board.start&&(!j.notBefore||Date.parse(j.notBefore)<floor)?
    {...j,notBefore:new Date(floor).toISOString(),calendarManagedRelease:true}:j);
  // Retain only the last predecessor and historical segments still occupying this shift for search.
  // Verify the full workspace including future dates before returning a proposal.
  const prefix=LINE_IDS.flatMap(line=>{
    const prev=original.filter(j=>j.date<date&&j.lineId===line);
    return prev.filter((j,i)=>i===prev.length-1||(j.plannedEnd??0)>board.start)
      .map(j=>({...j,lockedSegments:j.segments,continuationPlan:undefined}));
  });
  function evaluate(jobs:Job[]){
    try{
      const schedule=getScheduledJobs({...state,jobs:[...prefix,...jobs]});
      for(const j of schedule){
        if(j.date!==date)continue;
        if(!ids.has(j.id)){if(!sameTime(j,before.get(j.id)!))return null;continue;}
        if(j.plannedStart===null||j.plannedEnd===null||j.plannedStart<now)return null;
        if(j.lineId!==before.get(j.id)!.lineId&&j.plannedStart>=windows.get(j.lineId)!.end)return null;
      }
      return {jobs,...score(schedule)};
    }catch{return null;}
  }
  let best=evaluate(current);
  const queue=movable.sort((a,b)=>Number(a.productionPurpose==='mts')-Number(b.productionPurpose==='mts')||
    firstDue(a)-firstDue(b)||b.quantityMt-a.quantityMt||byTime(a,b));
  const budget=Math.max(20,Math.floor(30000/Math.max(1,day.length)));
  let trials=0;
  search:for(const source of queue){
    const rows:Job[]=best?.jobs??current;
    const job=rows.find(j=>j.id===source.id)!;
    for(const lineId of LINE_IDS){
      if(windows.get(lineId)!.end<=now)continue;
      const dest=rows.filter(j=>j.id!==job.id&&j.lineId===lineId).sort(byTime);
      const positions=new Set([dest.length,...dest.flatMap((j,i)=>
        j.positionLocked||ids.has(j.id)&&(firstDue(job)<firstDue(j)||job.productCode===j.productCode||j.productionPurpose==='mts')?[i]:[])]);
      for(const index of positions){
        if(++trials>budget)break search;
        const line=[...dest];
        line.splice(index,0,{...job,lineId});
        const candidate=evaluate([...rows.filter(j=>j.id!==job.id&&j.lineId!==lineId),...line.map((j,i)=>({...j,sequence:i+1}))]);
        if(candidate&&(!best||better(candidate.rank,best.rank)))best=candidate;
      }
    }
  }
  if(!best)return unchanged('No safe fit around fixed production. Check locks, downtime and the remaining shift.');
  const replacements=new Map(best.jobs.map(j=>[j.id,j]));
  const jobs=state.jobs.map(j=>replacements.get(j.id)??j);
  let final:ScheduledJob[];
  try{final=getScheduledJobs({...state,jobs});}
  catch{return unchanged('The proposed moves conflict with a fixed time on another shift. Review the affected PM first.');}
  const changes:PlanChange[]=[];
  for(const j of final){
    const old=before.get(j.id)!;
    if(!ids.has(j.id)){
      if(!sameTime(j,old)||JSON.stringify(j.segments)!==JSON.stringify(old.segments))
        return unchanged('The proposed moves would shift a protected batch or another day. Review the affected PM first.');
      continue;
    }
    if(sameTime(j,old))continue;
    const reasons:string[]=[];
    const deadlines=due.get(j.id)??[];
    const recovered=deadlines.filter(d=>old.plannedEnd!>d.deadline&&j.plannedEnd!<=d.deadline);
    const newLate=deadlines.filter(d=>old.plannedEnd!<=d.deadline&&j.plannedEnd!>d.deadline);
    if(recovered.length)reasons.push('Back within Issue Date for '+recovered.length+' order(s)');
    if(newLate.length)reasons.push('Past Issue Date for '+newLate.length+' additional order(s)');
    if(old.overflow&&!j.overflow)reasons.push('Fits inside the shift');
    if(!old.overflow&&j.overflow)reasons.push('Now extends beyond the shift');
    if(old.changeoverMinutes>j.changeoverMinutes)reasons.push('Saves '+(old.changeoverMinutes-j.changeoverMinutes)+' min of changeover');
    if(getLinePreferenceTier(state.settings,j,old.lineId)>getLinePreferenceTier(state.settings,j,j.lineId))reasons.push('Moves to a preferred PM');
    const saved=Math.round((old.plannedEnd!-j.plannedEnd!)/60000);
    if(old.plannedStart!<now)reasons.push('Uses remaining shift time');
    if(saved>0)reasons.push('Finishes '+saved+' min earlier');
    if(saved<0)reasons.push('Finishes '+(-saved)+' min later');
    if(!reasons.length)reasons.push(j.lineId===old.lineId?'Follows the revised line sequence':'Rebalances work across PMs');
    changes.push({reason:reasons.join(' · '),id:j.id,reference:j.orderNo||getJobSourceAllocations(j).map(a=>a.sourceSnapshot.doNo).join(', ')||j.bin,product:j.productCode,description:j.description,from:old.lineId,to:j.lineId,
      before:old.plannedStart!,previousEnd:old.plannedEnd!,after:j.plannedStart!,end:j.plannedEnd!,overflow:j.overflow});
  }
  if(!changes.length)return unchanged('No better placement found for the remaining batches.');
  return {...axis,jobs,before:baseline.metrics,after:score(final).metrics,changes,protectedCount:day.length-movable.length,
    message:trials>budget?'Search limit reached. Review this partial improvement before saving.':''};
}
