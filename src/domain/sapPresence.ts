import type {SourceImportInput} from './sourceTypes';

/** Check obvious spreadsheet errors without requiring a numeric or catalogued SAP code. */
export function validSapMaterial(code:string):boolean {
  const value=code.trim();
  return value.length>0 && value.length<=80 &&
    !/^(?:#(?:N\/A|REF!|VALUE!|DIV\/0!|NUM!|NAME\?|NULL!|CALC!|SPILL!)|true|false|-\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2})$/i.test(value);
}

export interface SapPresence {
  lastSeen:string; issueDate:string; unit:'Bags'|'MT'; misses:number;
  comparedOn:string; fileKey:string; verifiedAt?:string;
}
export type SapEntry={id:string;doNo:string;materialCode:string;presence?:SapPresence|null;active:boolean};
const identity=(row:{doNo:string;materialCode:string})=>JSON.stringify([row.doNo.trim().toUpperCase(),row.materialCode.trim().toUpperCase()]);

/** Union worksheets first. Never compare a bag order against a bulk-only export. */
export function compareSap(inputs:SourceImportInput[],orders:SapEntry[]){
  const seen=new Map<string,SourceImportInput['rows'][number]>();
  const scopes=new Map<string,{from:string;to:string;digests:Set<string>}>();
  for(const input of inputs)for(const row of input.rows){
    seen.set(identity(row),row);
    const scope=scopes.get(row.unit)??{from:row.deliveryDate,to:row.deliveryDate,digests:new Set<string>()};
    if(row.deliveryDate<scope.from)scope.from=row.deliveryDate;
    if(row.deliveryDate>scope.to)scope.to=row.deliveryDate;
    scope.digests.add(input.digest);
    scopes.set(row.unit,scope);
  }
  const updates=new Map<string,SapPresence>();
  const missing:SapEntry[]=[];
  const day=inputs[0]?.asOfDate;
  for(const order of orders){
    const row=seen.get(identity(order)),old=order.presence;
    const scope=scopes.get(row?.unit??old?.unit??'');
    if(!scope)continue;
    const fileKey=day+'|'+[...scope.digests].sort().join('|');
    if(row){
      updates.set(order.id,{lastSeen:day,issueDate:row.deliveryDate,unit:row.unit,misses:0,comparedOn:day,fileKey});
    }else if(old&&order.active&&old.issueDate>=scope.from&&old.issueDate<=scope.to){
      const presence=old.fileKey===fileKey?old:{...old,fileKey,misses:old.misses+1,comparedOn:day,verifiedAt:undefined};
      missing.push({...order,presence});
      if(presence!==old)updates.set(order.id,presence);
    }
  }
  return {missing,updates,scopes};
}
