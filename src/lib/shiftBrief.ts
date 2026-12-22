import {getBoard, getCalendarForDate} from '../domain/engine';
import {getJobSourceAllocations} from '../domain/jobSources';
import {isJobPaused} from '../domain/production-results';
import type {AppState} from '../domain/types';
import type {InventorySnapshot,InventoryOrderProgressSnapshot,InventoryProductionSummary} from '../domain/inventoryTypes';
import {replenishmentShortage} from './stockPresentation';
import {productLabel,packagingLabel} from './productLabel';
import {addDays,dateLabel,fullDateTime,numberLabel,stopDurationLabel,downtimeRange} from './format';

export function shiftBrief(state:AppState,stock:InventorySnapshot,progress:InventoryOrderProgressSnapshot,
    actual:InventoryProductionSummary,now:number,full=false) {
  const day=actual.date, tomorrow=addDays(day,1);
  const board=getBoard(state,day);
  const planned=board.lines.reduce((sum,line)=>sum+line.plannedMt,0);
  const assigned=new Set(board.lines.flatMap(line=>line.jobs.flatMap(job=>getJobSourceAllocations(job).map(a=>a.sourceOrderId))));
  const lines=['Shift handover · '+dateLabel(day,true),'Updated '+fullDateTime(now)+' MYT',
    'Planned '+numberLabel(planned,3)+' MT · Actual posted to stock '+numberLabel(actual.netQuantityMt,3)+' MT',
    'Actual includes partial receipts and corrections by posting date.'];
  if(actual.unconvertedCount)lines.push(actual.unconvertedCount+' entries excluded due to missing bag weights.');
  const empty:string[]=[];
  function section(title:string, items:string[]) {
    if(!items.length){empty.push(title);return;}
    const limit=full?items.length:6;
    lines.push('',title+' ('+items.length+')',...items.slice(0,limit).map(x=>'• '+x));
    if(items.length>limit)lines.push('+ '+(items.length-limit)+' more');
  }
  const untracked=state.jobs.filter(j=>!j.inventoryItemId && j.status==='completed' && j.date===day);
  if(untracked.length) {
    const missing=untracked.filter(j=>j.actualQuantityMt==null).length;
    lines.push('Separate non-stock batches · '+numberLabel(untracked.reduce((n,j)=>n+(j.actualQuantityMt??0),0),3)+' MT recorded'+(missing?' · '+missing+' missing output':''));
  }
  section('Live PMs now',state.jobs.filter(j=>j.status==='running').map(j=>
    j.lineId+' · '+productLabel(j)+' · '+(isJobPaused(j)?'Paused':'Running')+(j.issue?' · '+j.issue.reason:'')));
  const pauses:string[]=[];
  for(const job of state.jobs) {
    const window=board.lines.find(l=>l.lineId===job.lineId)!.workingWindow;
    for(const p of job.pauseIntervals??[]) {
      const start=Math.max(window.start,Date.parse(p.pausedAt));
      const end=Math.min(window.end,p.resumedAt?Date.parse(p.resumedAt):now,now);
      if(end>start)pauses.push(job.lineId+' · '+stopDurationLabel((end-start)/60000)+' · '+p.reason);
    }
  }
  section('Recorded pauses',pauses);
  section('Planned downtime',state.settings.downtime.filter(d=>d.date===day).map(d=>{
    const r=downtimeRange(d,getCalendarForDate(state.settings,day).dayStart);
    return (d.lineId==='all'?'All PMs':d.lineId)+' · '+d.start+'–'+d.end+' · '+stopDurationLabel((r.end-r.start)/60000)+' · '+d.reason;
  }));
  const open=progress.orders.filter(o=>o.orderNeed>0 && o.historicalStatus!=='out' && o.historicalStatus!=='done' && o.planningControl!=='cancel')
    .sort((a,b)=>a.dueDate.localeCompare(b.dueDate)||a.doNo.localeCompare(b.doNo));
  const describe=(o:typeof open[number])=>o.doNo+' · '+productLabel(o)+' · '+numberLabel(o.orderNeed,o.unit==='Bags'?0:3)+' '+o.unit+' remaining · '+dateLabel(o.dueDate);
  const actionable=(o:typeof open[number])=>!o.needsReview&&(!o.planningControl||o.planningControl==='active');
  const active=open.filter(actionable);
  section('Unfinished · due through '+dateLabel(day)+' or on this board',active.filter(o=>o.dueDate<=day||assigned.has(o.sourceOrderId)&&o.dueDate!==tomorrow).map(describe));
  section('Next day · '+dateLabel(tomorrow)+' issue',active.filter(o=>o.dueDate===tomorrow).map(describe));
  section('Check before planning',open.filter(o=>!actionable(o)&&(o.dueDate<=tomorrow||assigned.has(o.sourceOrderId))).map(o=>describe(o)+(o.planningControl==='hold'?' · Hold':' · Review')));
  const gaps:string[]=[],reviews:string[]=[];
  for(const item of stock.items) {
    const name=productLabel(item)+' '+packagingLabel(item);
    if(item.needsReview||!item.strategy)reviews.push(name);
    const normal=item.buckets.find(b=>!b.medication&&!b.fmrOmed)??{medication:'',fmrOmed:'',reserved:0,available:0,onHand:0};
    const gap=replenishmentShortage(item,normal);
    if(gap)gaps.push(name+' · short '+numberLabel(gap,item.unit==='Bags'?0:3)+' '+item.unit);
  }
  if(!stock.baselineDate)lines.push('','Stock baseline missing.');
  section('Below safety stock now',gaps);
  section('Stock policies to verify',reviews);
  if(empty.length)lines.push('','None reported · '+empty.join(' / '));
  return lines.join('\n');
}
