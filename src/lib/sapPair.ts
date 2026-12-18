import type { ImportBook } from './excelImport';
import { parseSapNextDayWorkbook, type SapNextDayCounts } from './feedWorkbook';
import type { SourceImportInput } from '../domain/sourceTypes';

type Selection = {book:ImportBook; name:string};
export function parseSapSelection(files:Selection[], today:string, minimum:string) {
  const seen=new Map<string,{value:string;file:string}>();
  const counts:SapNextDayCounts={bag:0,bulk:0,matched:0,old:0,invalidDate:0,future:0};
  const inputs:SourceImportInput[]=[];
  const excluded={Bags:0,MT:0,unknown:0};
  const duplicates={Bags:0,MT:0};
  const summaries=files.map(({book,name})=>{
    let parsed;
    try { parsed=parseSapNextDayWorkbook(book,name,today,minimum,excluded); }
    catch(error){throw new Error(name+' · '+(error instanceof Error?error.message:'Cannot parse file.'));}
    counts.old+=parsed.counts.old;
    counts.invalidDate+=parsed.counts.invalidDate;
    for(const input of parsed.inputs){
      const rows=input.rows.filter(row=>{
        const {sourceSheet,sourceRow,...fields}=row;
        const key=JSON.stringify([row.doNo.trim().toUpperCase(),row.materialCode.trim().toUpperCase()]);
        const value=JSON.stringify({...fields,doNo:undefined,materialCode:undefined});
        const file=name+' / '+sourceSheet+' / row '+sourceRow;
        const prior=seen.get(key);
        if(prior){
          if(prior.value!==value)throw new Error('Conflicting DO '+row.doNo+' / '+row.materialCode+' in '+prior.file+' and '+file+'. Check both files before importing.');
          duplicates[row.unit]++;
          return false;
        }
        seen.set(key,{file,value});
        counts.matched++;
        if(row.unit==='Bags')counts.bag++;else counts.bulk++;
        return true;
      });
      if(rows.length)inputs.push({...input,rows});
    }
    return {name,...parsed.counts};
  });
  if(inputs.length>10 || inputs.some(input=>input.rows.length>2000))throw new Error('Choose at most 10 SAP sheets with up to 2,000 future orders per sheet.');
  return {inputs,counts,excluded,duplicates,summaries};
}
