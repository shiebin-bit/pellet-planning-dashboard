import {productLabel} from '../lib/productLabel';
import type {InventoryItemConfiguration} from './inventoryTypes';
import type {IndexOrder} from '../lib/orderIndex';
import type {DailyImportCommand} from './dailyImport';

export const columns=['Customer','Product','Quantity','Unit','Issue Date','DO','Notes','Medication','FMR / OMED'];
const norm=(s:string)=>s.trim().toUpperCase();
type Manual=Extract<DailyImportCommand,{type:'data.createManualOrder'}>;
type Match=Pick<IndexOrder,'itemId'|'doNo'|'originalDo'|'soldToParty'|'quantity'|'deliveryDate'|'medication'|'fmrOmed'>;
function parseDay(input:string,today:string){
  let date=input;
  const numeric=input.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  const named=input.match(/^(\d{1,2})[ -]([a-z]{3})(?:[ -](\d{4}))?$/i);
  if(numeric)date=numeric[3]+'-'+numeric[2].padStart(2,'0')+'-'+numeric[1].padStart(2,'0');
  if(named){
    const m='JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(norm(named[2]))+1;
    date=(named[3]||today.slice(0,4))+'-'+String(m).padStart(2,'0')+'-'+named[1].padStart(2,'0');
  }
  const t=Date.parse(date+'T00:00:00Z');
  return /^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===date?date:'';
}

export function pasteCells(raw:string){
  const rows=raw.split(/\r?\n/).map(s=>s.split('\t').map(c=>c.trim())).filter(r=>r.some(Boolean));
  if(norm(rows[0]?.[0]??'')==='CUSTOMER'&&norm(rows[0]?.[1]??'')==='PRODUCT')rows.shift();
  return rows;
}

export function parsePaste(raw:string|string[][],items:InventoryItemConfiguration[],orders:Match[],today:string,origin:Manual['origin'],useExistingStock:boolean){
  const rows=typeof raw==='string'?pasteCells(raw):raw.map(row=>row.map(c=>c.trim()));
  const seen=new Set<string>();
  return rows.slice(0,201).map(cells=>{
    const [customer='',product='',amount='',pack='',day='',doNo='',notes='',medication='',fmrOmed='']=cells;
    const errors:Record<number,string>={};
    if(cells.length>columns.length)errors[0]='Extra columns. Check the paste order.';
    if(!customer||customer.length>500)errors[0]='Enter a customer (1–500 characters).';
    const unit=/^bags?$/i.test(pack)?'Bags':/^(bulk|mt)$/i.test(pack)?'MT':null;
    if(!unit)errors[3]='Use Bags or MT.';
    const candidates=items.filter(i=>i.unit===unit&&product&&(norm(i.materialCode)===norm(product)||norm(productLabel(i))===norm(product)));
    const item=candidates.length===1?candidates[0]:undefined;
    if(!item)errors[1]=candidates.length?'Ambiguous. Paste the full material code.':'No stock product for this code and unit.';
    else if(unit==='Bags'&&!item.bagWeightKg)errors[1]='Set the bag weight in Stock first.';
    const quantity=Number(amount.replaceAll(',',''));
    if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,3})?$/.test(amount)||quantity<=0||quantity>1e8||(unit==='Bags'&&!Number.isInteger(quantity)))
      errors[2]=unit==='Bags'?'Use positive whole bags.':'Use MT with up to 3 decimals.';
    const issueDate=parseDay(day,today);
    if(!issueDate||issueDate<today)errors[4]='Enter today or later (DD/MM/YYYY).';
    if(doNo.length>120)errors[5]='Max 120 characters.';
    if(notes.length>2000)errors[6]='Max 2,000 characters.';
    if(medication.length>200)errors[7]='Max 200 characters.';
    if(fmrOmed.length>200)errors[8]='Max 200 characters.';
    const key=JSON.stringify([item?.itemId,...(doNo?[norm(doNo)]:[norm(customer),quantity,issueDate,norm(medication),norm(fmrOmed)])]);
    if(item&&issueDate&&quantity>0){
      if(seen.has(key)||orders.some(o=>o.itemId===item.itemId&&(doNo?[o.doNo,o.originalDo??''].map(norm).includes(norm(doNo)):
        norm(o.soldToParty)===norm(customer)&&o.quantity===quantity&&o.deliveryDate===issueDate&&norm(o.medication)===norm(medication)&&norm(o.fmrOmed)===norm(fmrOmed))))
        errors[5]=doNo?'Duplicate DO and product.':'Possible duplicate. Use a distinct DO for a separate order.';
      seen.add(key);
    }
    const command:Manual={type:'data.createManualOrder',origin,useExistingStock,doNo,customer,itemId:item?.itemId??'',quantity,issueDate,notes,medication,fmrOmed};
    return {cells,errors,item,command};
  });
}
