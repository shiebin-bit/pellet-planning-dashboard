import {bucketIdentity,quantityToScaled,signedQuantityToScaled,scaledToQuantity} from './inventory';
import type {InventoryItemSnapshot, InventoryOrderProgress,InventorySnapshot} from './inventoryTypes';
import type {ScheduledJob} from './types';
import {addDays,localDate} from '../lib/format';

interface Variant {
  item:InventoryItemSnapshot;medication:string;fmrOmed:string;opening:number;target:number;
  demand:Map<string,number>;production:Map<string,number>;unconfirmed:number;
}

/** Physical forecast. A reservation is still in Opening until it leaves the plant. */
export function forecastStock(stock:InventorySnapshot,orders:InventoryOrderProgress[],jobs:ScheduledJob[],days:number){
  const start=stock.asOfDate;
  const variants=new Map<string,Variant>();
  const items=new Map(stock.items.map(item=>[item.itemId,item]));
  function bucket(item:InventoryItemSnapshot,medication='',fmrOmed=''){
    const key=JSON.stringify([item.itemId,bucketIdentity(medication,fmrOmed)]);
    let v=variants.get(key);
    if(!v){
      const target=!medication&&!fmrOmed&&item.strategy==='mts'?item.targetQuantity??0:0;
      v={item,medication,fmrOmed,opening:0,target:quantityToScaled(item.unit,target),demand:new Map(),production:new Map(),unconfirmed:0};
      variants.set(key,v);
    }
    return v;
  }
  for(const item of stock.items){
    bucket(item);
    for(const b of item.buckets)bucket(item,b.medication,b.fmrOmed).opening=signedQuantityToScaled(item.unit,b.onHand);
  }
  for(const row of orders){
    const item=items.get(row.itemId);
    if(!item||row.historicalStatus==='out'||(row.planningControl&&row.planningControl!=='active'))continue;
    const v=bucket(item,row.medication,row.fmrOmed);
    const day=row.dueDate<start?start:row.dueDate;
    const remaining=quantityToScaled(item.unit,row.ordered)-quantityToScaled(item.unit,row.delivered);
    v.demand.set(day,(v.demand.get(day)??0)+Math.max(0,remaining));
  }
  for(const job of jobs){
    const item=items.get(job.inventoryItemId??'');
    if(!item||!['pending','running'].includes(job.status))continue;
    const v=bucket(item,job.medication,job.fmrOmed);
    const target=quantityToScaled(item.unit,item.unit==='Bags'?job.bagCount??0:job.quantityMt);
    const remaining=target-quantityToScaled(item.unit,stock.postedByJob?.[job.id]??0);
    if(remaining<=0)continue;
    const finish=job.continuationPlan?.segments.at(-1)?.end??job.plannedEnd;
    const day=finish?localDate(new Date(finish)):'';
    if(day<start||job.issue||job.pauseIntervals?.some(p=>!p.resumedAt)){v.unconfirmed++;continue;}
    v.production.set(day,(v.production.get(day)??0)+remaining);
  }
  return [...variants].map(([key,v])=>{
    let balance=v.opening;
    const native=(n:number)=>scaledToQuantity(v.item.unit,n);
    const rows=Array.from({length:days},(_,i)=>{
      const date=addDays(start,i);
      const opening=balance,production=v.production.get(date)??0,collection=v.demand.get(date)??0;
      balance+=production-collection;
      return {date,opening:native(opening),production:native(production),collection:native(collection),closing:native(balance),gap:native(Math.max(0,v.target-balance))};
    });
    const worst=rows.reduce((a,b)=>b.closing<a.closing?b:a);
    return {key,item:v.item,medication:v.medication,fmrOmed:v.fmrOmed,target:native(v.target),unconfirmed:v.unconfirmed,rows,worst,first:rows.find(r=>r.gap>0)};
  }).sort((a,b)=>(a.first?.date??'z').localeCompare(b.first?.date??'z')||a.item.description.localeCompare(b.item.description));
}
