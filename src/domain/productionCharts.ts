import {getAvailableIntervals,getScheduledJobs} from './engine';
import {LINE_IDS,type AppState} from './types';
import {addDays} from '../lib/format';
import type {performanceReport} from './performance';

export type Summary=ReturnType<typeof performanceReport>;
export function pareto(stops:Summary['reasons']){
  const sorted=stops.filter(r=>r.minutes>0).sort((a,b)=>b.minutes-a.minutes);
  const total=sorted.reduce((n,r)=>n+r.minutes,0);
  let running=0;
  return sorted.map(row=>({...row,cumulative:(running+=row.minutes)/total}));
}

export function dailyPerformance(state:AppState,from:string,to:string){
  const segments=getScheduledJobs(state).flatMap(j=>j.segments.filter(s=>s.kind==='production'));
  const actuals=new Map<string,number>();
  for(const j of state.jobs)if(j.status==='completed'&&j.actualQuantityMt!=null)actuals.set(j.date,(actuals.get(j.date)??0)+j.actualQuantityMt);
  const result=[];
  // Keep the final 30 days continuous. For long historical queries only expand
  // earlier dates that contain activity instead of iterating empty calendar years.
  const first=Date.parse(to)-Date.parse(from)>365*86400000?addDays(to,-29):from;
  const dates=new Set<string>();
  if(first!==from){
    for(const j of state.jobs)if(j.date>=from&&j.date<first&&j.status!=='cancelled')dates.add(j.date);
    for(const s of segments){
      const day=new Date(s.start+8*3600000).toISOString().slice(0,10);
      for(const key of [addDays(day,-1),day])if(key>=from&&key<first)dates.add(key);
    }
  }
  for(let day=first;day<=to;day=addDays(day,1)){
    dates.add(day);if(day===to)break;
  }
  for(const day of [...dates].sort()){
    const utilisation=LINE_IDS.map(line=>{
      const shifts=getAvailableIntervals(state.settings,line,day);
      let available=0,planned=0;
      for(const w of shifts){
        available+=w.end-w.start;
        for(const s of segments)if(s.lineId===line&&s.end>w.start&&s.start<w.end)
          planned+=Math.min(s.end,w.end)-Math.max(s.start,w.start);
      }
      return available?planned/available:null;
    });
    result.push({day,actual:actuals.get(day)??null,utilisation});
  }
  return result;
}
export type Daily=ReturnType<typeof dailyPerformance>;
export type ReportData={site:string;from:string;to:string;summary:Summary;daily:Daily;readiness:string};
export function sheets({summary,daily,readiness}:ReportData){
  return [
    {title:'Production',headers:['PM','Plan MT','Actual MT','Recorded batches','MT per net hour','Stop minutes'],rows:summary.lines.map(l=>[l.line,l.planned,l.actual,l.known,l.rate,l.downtime])},
    {title:'Daily output and utilisation',headers:['Planning date','Actual MT',...LINE_IDS.map(l=>l+' planned %')],rows:daily.map(d=>[d.day,d.actual,...d.utilisation.map(u=>u===null?null:u*100)])},
    {title:'Stop Pareto',headers:['Stop reason','PM stops','Lost minutes','Cumulative %'],rows:pareto(summary.reasons).map(s=>[s.reason,s.count,s.minutes,s.cumulative*100])},
    {title:'Product rates',headers:['Product','Material','Pack','Timed batches','Net MT per hour'],rows:summary.products.map(p=>[p.code,p.material,p.mode==='bags'?(p.weight?p.weight+'kg':'Bags'):'Bulk',p.runs,p.rate])},
    {title:'Order readiness',headers:['Evidence by Goods Issue Date'],rows:[[readiness]]},
  ];
}
