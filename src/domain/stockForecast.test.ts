import {describe,expect,it} from 'vitest';
import type {InventoryOrderProgress,InventorySnapshot} from './inventoryTypes';
import type {ScheduledJob} from './types';
import {forecastStock} from './stockForecast';

const day=(n:number)=>'2026-12-'+n;
function stock(unit:'Bags'|'MT'='Bags'){
  return {asOfDate:day(24),postedByJob:{a:50},items:[{
    itemId:'feed',description:'5220',unit,strategy:'mts',targetQuantity:unit==='Bags'?150:0,
    buckets:[{medication:'',fmrOmed:'',onHand:unit==='Bags'?500:0.101,reserved:400}]
  }]} as unknown as InventorySnapshot;
}
function pickup(n:number,ordered:number,options:Partial<InventoryOrderProgress>={}){
  return {itemId:'feed',dueDate:day(n),ordered,delivered:0,...options} as InventoryOrderProgress;
}
function card(id:string,n:number,bagCount:number){
  return {id,inventoryItemId:'feed',status:'pending',plannedEnd:Date.parse(day(n)+'T12:00:00+08:00'),bagCount} as ScheduledJob;
}
describe('Stock forecast',()=>{
  it('distinguishes the physical shortage from the MTS target without changing stock',()=>{
    const snapshot=stock();
    snapshot.items[0].buckets[0].onHand=30;
    snapshot.items[0].buckets[0].reserved=30;
    snapshot.items[0].targetQuantity=20;
    const orders=[pickup(24,100),pickup(24,12,{planningControl:'hold'}),pickup(24,11,{planningControl:'review'})];
    const [mts]=forecastStock(snapshot,orders,[],1);
    expect(mts.worst).toMatchObject({opening:30,collection:100,closing:-70,gap:90});
    snapshot.items[0].strategy='mto';
    const [mto]=forecastStock(snapshot,orders,[],1);
    expect(mto.worst).toMatchObject({opening:30,closing:-70,gap:70});
    expect(snapshot.items[0].buckets[0].onHand).toBe(30);
  });
  it('does not credit cancelled, paused, flagged or fully received jobs',()=>{
    const jobs:ScheduledJob[]=[{...card('cancel',24,300),status:'cancelled'},
      {...card('pause',24,300),pauseIntervals:[{pausedAt:'2026-12-24T03:00Z',resumedAt:null,reason:'test'}]},
      {...card('issue',24,300),issue:{reason:'blocked',reportedAt:'2026-12-24T03:00Z'}},card('a',24,50)];
    const [result]=forecastStock(stock(),[],jobs,1);
    expect(result.worst.production).toBe(0);
    expect(result.unconfirmed).toBe(2);
  });
  it('counts physical opening and only unposted output, then covers the worst safety gap',()=>{
    const [result]=forecastStock(stock(),[pickup(24,400),pickup(25,500),pickup(26,300)],
      [card('a',24,350),card('b',25,200),card('old',23,100)],3);
    expect(result.rows.map(r=>r.closing)).toEqual([400,100,-200]);
    expect(result.first?.date).toBe(day(25));
    expect(result.worst.gap).toBe(350);
    expect(result.unconfirmed).toBe(1);
  });
  it('keeps variants separate, ignores cancellations and brings overdue open quantities forward',()=>{
    const results=forecastStock(stock(),[pickup(23,600,{delivered:150}),pickup(24,200,{planningControl:'cancel'}),
      pickup(25,20,{medication:'X'})],[],2);
    expect(results.find(r=>!r.medication)?.worst.closing).toBe(50);
    expect(results.find(r=>r.medication==='X')?.worst.gap).toBe(20);
  });
  it('keeps MT to three decimals and uses the local finish day across midnight',()=>{
    const bulk={...card('c',24,0),quantityMt:0.002,plannedEnd:Date.parse(day(24)+'T16:01:00Z')};
    const [result]=forecastStock(stock('MT'),[pickup(24,0.102)],[bulk],2);
    expect(result.rows.map(r=>r.closing)).toEqual([-0.001,0.001]);
  });
});
