import {useEffect,useState} from 'react';
import {createPortal} from 'react-dom';
import type {CollectionEntry} from '../domain/inventoryTypes';
import {inventoryRequest} from '../lib/inventoryApi';
import {useWorkspace} from '../lib/workspace';
import {quantityLabel} from '../lib/format';

const headers=['Date','Customer','DO','Material','Description','Unit','Collected','Reversed','Net','Vehicle','Remarks'];
const cells=(r:CollectionEntry)=>[r.date,r.customer,r.doNo,r.material,r.product,r.unit,r.quantity,r.reversed,Number((r.quantity-r.reversed).toFixed(3)),r.vehicle,r.remarks];

async function excel(rows:CollectionEntry[],from:string,to:string){
  const {default:Excel}=await import('exceljs');
  const book=new Excel.Workbook(),sheet=book.addWorksheet('Collections',{views:[{state:'frozen',ySplit:1}]});
  sheet.addRow(headers);sheet.addRows(rows.map(cells));
  sheet.columns.forEach((column,i)=>{column.width=[16,34,20,24,44,10,15,14,14,18,48][i];column.alignment={vertical:'top',wrapText:true};});
  sheet.getRow(1).eachCell(c=>{c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF204359'}};c.font={bold:true,color:{argb:'FFFFFFFF'}};});
  sheet.autoFilter='A1:K1';
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  a.download='Collections-'+from+'-'+to+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),3000);
}

export function CollectionRecords({day}:{day:string}){
  const {revision,state}=useWorkspace();
  const [from,start]=useState(day),[to,end]=useState(day),[query,find]=useState('');
  const [data,load]=useState<CollectionEntry[]>([]),[error,fail]=useState(''),[busy,setBusy]=useState(false);
  const [printing,print]=useState(false);
  useEffect(()=>{
    if(!printing)return;
    const done=()=>print(false);
    window.addEventListener('afterprint',done);
    const id=requestAnimationFrame(()=>window.print());
    return ()=>{cancelAnimationFrame(id);window.removeEventListener('afterprint',done);};
  },[printing]);
  useEffect(()=>{
    let active=true;fail('');load([]);
    if(!from||!to||to<from){fail('Select a valid collection period.');return;}
    setBusy(true);
    inventoryRequest<CollectionEntry[]>('/api/inventory/collections?from='+from+'&to='+to).then(result=>{if(active)load(result);})
      .catch(e=>{if(active)fail(e.message);}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[from,to,revision]);
  const rows=data.filter(row=>cells(row).join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const table=<table><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map(row=>
    <tr key={row.id}>{cells(row).map((value,i)=><td key={i} className={[1,4,10].includes(i)?'wrap':''}>{typeof value==='number'?quantityLabel(value):value}</td>)}</tr>)}</tbody></table>;
  return <><div className="daily-bar"><label>From <input type="date" value={from} onChange={e=>start(e.target.value)}/></label>
    <label>Through <input type="date" value={to} onChange={e=>end(e.target.value)}/></label>
    <input type="search" aria-label="Search collection records" placeholder="Customer, DO or vehicle" value={query} onChange={e=>find(e.target.value)}/>
    <button className="button secondary" disabled={!rows.length} onClick={()=>void excel(rows,from,to).catch(e=>fail(e.message))}>Excel</button>
    <button className="button secondary" disabled={!rows.length} onClick={()=>print(true)}>Print / PDF</button></div>
    {error&&<p role="alert">{error}</p>}
    <p>{busy?'Loading…':rows.length+' collection records'} · Dispatch dates with all corrections to date.</p>
    {!!rows.length&&<div className="daily-scroll">{table}</div>}
    {printing&&createPortal(<article className="collection-print"><h1>{state.settings.siteName} · Customer collections</h1>
      <p>{from} – {to} · {rows.length} records · Dispatch dates, net of corrections to date {query&&'· Filter '+query}</p>{table}</article>,document.body)}
  </>;
}
