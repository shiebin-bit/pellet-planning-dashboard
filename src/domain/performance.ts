import {getProductionResult} from './production-results';
import {LINE_IDS,type Job,type Settings} from './types';
import {addDays} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import {lineStops} from './startReminder';

function totals(jobs:Job[]){
  let planned=0,actual=0,known=0,minutes=0,timedMt=0,runs=0;
  for(const j of jobs){
    if(j.status==='cancelled')continue;
    planned+=j.quantityMt;
    if(j.status!=='completed')continue;
    const r=getProductionResult(j);
    if(r.actualQuantityMt==null)continue;
    known++;actual+=r.actualQuantityMt;
    if(r.netProductionMinutes!==null&&r.netProductionMinutes>=1){
      minutes+=r.netProductionMinutes;timedMt+=r.actualQuantityMt;runs++;
    }
  }
  return {planned,actual:known?actual:null,known,minutes,runs,rate:minutes?timedMt*60/minutes:null};
}

export function performanceReport(jobs:Job[],settings:Settings,from:string,to:string,today:string,now:number){
  const records=jobs.filter(j=>j.date>=from&&j.date<=to&&j.status!=='cancelled');
  const reasons=new Map<string,{reason:string;count:number;minutes:number}>();
  const products=new Map<string,Job[]>();
  const days=[...new Set(records.map(j=>j.date))].sort();
  const sampleFrom=addDays(today,-29);
  const lines=LINE_IDS.map(line=>{
    const group=records.filter(j=>j.lineId===line);
    const stops:{start:number;end:number;reason:string}[]=[];
    for(const j of group){
      const key=JSON.stringify([j.productCode,j.mode,j.bagWeightKgSnapshot??null]);
      if(!products.has(key))products.set(key,[]);
      products.get(key)!.push(j);
      for(const p of j.pauseIntervals??[])stops.push({start:Date.parse(p.pausedAt),end:Math.min(now,p.resumedAt?Date.parse(p.resumedAt):now),reason:p.reason});
    }
    const stopDays=new Set(settings.downtime.filter(d=>d.date>=from&&d.date<=to&&(d.lineId==='all'||d.lineId===line)).map(d=>d.date));
    for(const day of stopDays)for(const s of lineStops(settings,day,line))stops.push({...s,end:Math.min(now,s.end)});
    let downtime=0,lastEnd=-Infinity;
    for(const s of stops.sort((a,b)=>a.start-b.start)){
      if(s.end<=s.start)continue;
      const minutes=Math.max(0,s.end-Math.max(lastEnd,s.start))/60000;
      lastEnd=Math.max(s.end,lastEnd);
      downtime+=minutes;
      const key=s.reason.trim().toLowerCase();
      const row=reasons.get(key)??{reason:s.reason,count:0,minutes:0};
      row.count++;row.minutes+=minutes;reasons.set(key,row);
    }
    const sample=totals(jobs.filter(j=>j.lineId===line&&j.date>=sampleFrom&&j.date<=today&&
      !(line==='PM2'&&settings.slowProductPrefixes.some(p=>p.trim()&&j.productCode.trim().startsWith(p.trim())))));
    const series=new Map<string,Job[]>();
    for(const j of group){
      if(!series.has(j.date))series.set(j.date,[]);
      series.get(j.date)!.push(j);
    }
    return {line,...totals(group),downtime,trend:days.map(day=>({day,rate:totals(series.get(day)??[]).rate})),
      current:settings.rates[line],sample,suggestion:sample.runs>=3&&sample.minutes>=180&&sample.rate&&sample.rate>0?Number(sample.rate.toFixed(2)):null};
  });
  return {lines,reasons:[...reasons.values()].sort((a,b)=>b.count-a.count||b.minutes-a.minutes),
    products:[...products.values()].map(group=>({code:productLabel(group[0]),material:group[0].productCode,
      mode:group[0].mode,weight:group[0].bagWeightKgSnapshot,...totals(group)})).filter(r=>r.runs).sort((a,b)=>b.runs-a.runs)};
}
