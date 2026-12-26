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
