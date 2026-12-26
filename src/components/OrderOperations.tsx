import {useEffect,useState,useRef} from 'react';
import {useWorkspace} from '../lib/workspace';
import {dateLabel,localDate,quantityLabel as qty} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import {readInventoryOrders} from '../lib/inventoryApi';
import type {InventoryOrderProgress as Row,InventoryOrderProgressSnapshot} from '../domain/inventoryTypes';
import {quantityToScaled} from '../domain/inventory';
import {DetailDialog} from './DetailDialog';
import {CollectionRecords} from './CollectionRecords';
import './DailyTools.css';

function useRows(){
  const {revision,refresh}=useWorkspace();
  const [snapshot,set]=useState<InventoryOrderProgressSnapshot>();
  const [error,fail]=useState(''),[attempt,retry]=useState(0);
  useEffect(()=>{
    let active=true;fail('');
    readInventoryOrders().then(data=>{
      if(!active)return;
      if(data.revision!==revision)throw Error('The workspace changed. Refresh before continuing.');
      set(data);
    }).catch(e=>{if(active)fail(e.message);});
    return ()=>{active=false;};
  },[revision,attempt]);
  const current=snapshot&&snapshot.revision===revision;
  const status=error?<p className="notice warning">{error} <button onClick={()=>{void refresh();retry(n=>n+1);}}>Refresh</button></p>:!current?<p role="status">Loading orders…</p>:null;
  return {rows:current?snapshot.orders.filter(o=>o.planningControl==='active'&&o.historicalStatus!=='out'&&o.ordered>o.delivered):[],status};
}
function matches(o:Row,q:string){
  return [o.customer,o.soldTo,o.doNo,o.description,o.materialCode].join(' ').toLowerCase().includes(q.trim().toLowerCase());
}

export function SapFollowUp(){
  const {canEdit,commit,mutationLocked,hasConflict,revision}=useWorkspace();
  const {rows,status}=useRows();
  const [minimum,threshold]=useState(1),[query,search]=useState(''),[reason,note]=useState('');
  const [ids,select]=useState<string[]>([]),[verified,show]=useState(false);
  useEffect(()=>{select([]);note('');},[minimum,verified,query,revision]);
  const pending=rows.filter(o=>o.sapPresence&&o.sapPresence.misses>=minimum&&(verified||!o.sapPresence.verifiedAt)&&matches(o,query))
    .sort((a,b)=>b.sapPresence!.misses-a.sapPresence!.misses||a.dueDate.localeCompare(b.dueDate));
  return <section className="daily-tools"><div className="daily-bar"><h2>SAP follow-up · {pending.length}</h2>
    <input type="search" aria-label="Search missing orders" placeholder="DO, customer or product" value={query} onChange={e=>search(e.target.value)}/>
    <select aria-label="Minimum consecutive misses" value={minimum} onChange={e=>threshold(+e.target.value)}>{[1,2,3,5].map(n=><option value={n} key={n}>Missing {n}+ times</option>)}</select>
    <label><input type="checkbox" checked={verified} onChange={e=>show(e.target.checked)}/> Include verified</label></div>
    <p>Only comparable SAP exports count. Missing orders remain active. Verification records a check and leaves quantities, dates and planning unchanged.</p>
    {status??(!pending.length?<p>No missing orders match.</p>:<>
      <div className="daily-scroll"><table><thead><tr><th>{canEdit&&<input type="checkbox" aria-label="Select matching orders to verify" disabled={pending.length>2000} checked={ids.length===pending.length} onChange={e=>select(e.target.checked?pending.map(o=>o.sourceOrderId):[])}/>} DO / Customer</th><th>Product</th><th>Issue Date</th><th>Last seen</th><th>Compared</th><th>Consecutive misses</th></tr></thead>
      <tbody>{pending.map(o=><tr key={o.sourceOrderId}><td>{canEdit&&<input type="checkbox" aria-label={'Verify '+o.doNo} checked={ids.includes(o.sourceOrderId)} onChange={e=>select(e.target.checked?[...ids,o.sourceOrderId]:ids.filter(i=>i!==o.sourceOrderId))}/>} {o.doNo}<small>{o.customer}</small></td>
        <td>{productLabel(o)} · {qty(o.ordered)} {o.unit}<small>{o.materialCode}</small></td><td>{o.dueDate}</td><td>{o.sapPresence!.lastSeen}</td><td>{o.sapPresence!.comparedOn}</td><td>{o.sapPresence!.misses}{o.sapPresence!.verifiedAt?' · Verified':''}</td></tr>)}</tbody></table></div>
      {canEdit&&<form className="daily-bar" onSubmit={async e=>{e.preventDefault();
        if(await commit({type:'data.batchOrderAction',action:'verify',sourceOrderIds:ids,reason},'SAP follow-up verified.')){select([]);note('');}
      }}><label>Verification reason <input required maxLength={1000} value={reason} onChange={e=>note(e.target.value)}/></label>
      <button className="button primary" disabled={!reason.trim()||!ids.length||ids.length>2000||mutationLocked||hasConflict}>Verify selected ({ids.length})</button></form>}
    </>)}
  </section>;
}

const group=(o:Row)=>JSON.stringify([o.soldTo??'',o.customer]);
export function CollectionCentre(){
  const {canEdit,commit,mutationLocked,hasConflict,revision,confirmedRetry}=useWorkspace();
  const {rows,status}=useRows();
  const [query,search]=useState(''),[customer,pick]=useState(''),[vehicle,plate]=useState(''),[remarks,note]=useState('');
  const [amounts,enter]=useState<Record<string,string>>({}),[day,date]=useState(localDate);
  const [review,confirm]=useState(false),[records,history]=useState(!canEdit);
  const [change,warning]=useState(false);
  const retry=useRef(confirmedRetry?.nonce);
  const previous=useRef(revision);
  const available=rows.filter(o=>o.reserved>0&&o.customer?.trim());
  const groups=new Map(available.filter(o=>matches(o,query)).map(o=>[group(o),o]));
  const key=groups.has(customer)?customer:groups.keys().next().value;
  const orders=available.filter(o=>group(o)===key).sort((a,b)=>a.dueDate.localeCompare(b.dueDate));
  const selected=orders.filter(o=>+amounts[o.sourceOrderId]>0);
  const invalid=orders.some(o=>{const amount=amounts[o.sourceOrderId];if(!amount)return false;
    try{return quantityToScaled(o.unit,+amount)>quantityToScaled(o.unit,o.reserved);}catch{return true;}
  });
  function clear(){enter({});confirm(false);plate('');note('');}
  useEffect(()=>{
    if(previous.current!==revision){
      previous.current=revision;
      if(Object.keys(amounts).length){clear();warning(true);}
    }
    if(confirmedRetry?.type==='delivery.collectBatch'&&confirmedRetry.nonce!==retry.current){
      retry.current=confirmedRetry.nonce;clear();warning(false);history(true);
    }
  },[revision,confirmedRetry]);
  const label=(o:Row)=>o.customer+(o.soldTo&&o.soldTo!==o.customer?' · '+o.soldTo:'');
  const totals=(unit:Row['unit'])=>qty(Number(selected.filter(o=>o.unit===unit).reduce((sum,o)=>sum+Number(amounts[o.sourceOrderId]),0).toFixed(3)));
  const save=async()=>{
    if(invalid||!selected.length||change||hasConflict||mutationLocked)return;
    if(await commit({type:'delivery.collectBatch',rows:selected.map(o=>({sourceOrderId:o.sourceOrderId,quantity:+amounts[o.sourceOrderId]})),
      occurredOn:day,vehicle,remarks,postingKey:crypto.randomUUID()},'Customer collection saved.')){
      clear();warning(false);history(true);
    }
  };
  return <section className="daily-tools" aria-label="Collection centre"><div className="daily-bar"><h2>Collection centre</h2>
    {canEdit&&<button className="button secondary" onClick={()=>history(!records)}>{records?'Record collection':'Collection records'}</button>}</div>
    {records?<CollectionRecords key={day} day={day}/>:status??<>
      <div className="daily-bar"><input type="search" aria-label="Find collection customer" placeholder="Find customer, DO or product" value={query} onChange={e=>{search(e.target.value);clear();pick('');}}/>
      <label>Customer <select value={key??''} onChange={e=>{pick(e.target.value);clear();}}>{[...groups].map(([id,o])=><option key={id} value={id}>{label(o)}</option>)}</select></label>
      <button type="button" className="button secondary" disabled={!orders.length} onClick={()=>{enter(Object.fromEntries(orders.map(o=>[o.sourceOrderId,String(o.reserved)])));warning(false);}}>Collect all available</button></div>
      {change&&<p role="alert" className="notice warning">Stock changed. Check the latest reserved amounts and enter the collection again.</p>}
      {!orders.length?<p>No matching active orders with reserved stock.</p>:<form className="daily-tools" onSubmit={e=>{e.preventDefault();confirm(true);}}>
      <div className="daily-scroll"><table><thead><tr><th>DO / Issue Date</th><th>Product / variant</th><th>Outstanding</th><th>Ready</th><th>Collect now</th></tr></thead>
      <tbody>{orders.map(o=><tr key={o.sourceOrderId}><td><strong>{o.doNo}</strong><small>{dateLabel(o.dueDate,true)}</small></td><td>{productLabel(o)} · {o.unit}<small>{[o.materialCode,o.medication,o.fmrOmed].filter(Boolean).join(' · ')}</small></td><td>{qty(o.ordered-o.delivered)}</td><td>{qty(o.reserved)} {o.unit}</td>
        <td><input type="number" aria-label={'Collect '+o.doNo+' '+o.unit} min="0" max={o.reserved} step={o.unit==='Bags'?1:0.001} value={amounts[o.sourceOrderId]??''} onChange={e=>{enter({...amounts,[o.sourceOrderId]:e.target.value});warning(false);}}/></td></tr>)}</tbody></table></div>
      <div className="daily-bar"><label>Collection date <input type="date" max={localDate()} required value={day} onChange={e=>date(e.target.value)}/></label>
        <label>Vehicle number <input maxLength={80} value={vehicle} onChange={e=>plate(e.target.value)}/></label>
        <label>Remarks <input maxLength={500} value={remarks} onChange={e=>note(e.target.value)}/></label></div>
      <div className="daily-bar"><strong>{selected.length} orders · {totals('Bags')} Bags · {totals('MT')} MT bulk</strong>
        <button className="button primary" disabled={invalid||!selected.length||selected.length>500||mutationLocked||hasConflict||change}>Review collection</button></div>
      {invalid&&<p role="alert">Use whole bags or up to three MT decimals within the ready quantity.</p>}
      {selected.length>500&&<p role="alert">Select up to 500 orders per collection.</p>}
      </form>}
      {review&&!!selected.length&&<DetailDialog title="Confirm collection" subtitle={label(selected[0])+' · '+day+' · '+(vehicle||'No vehicle entered')} closeLabel="Close collection" onClose={()=>confirm(false)}>
        <div className="daily-tools"><p>{remarks}</p>{selected.map(o=><div key={o.sourceOrderId}>{o.doNo} · {productLabel(o)} · {o.materialCode} · <strong>{qty(+amounts[o.sourceOrderId])} {o.unit}</strong></div>)}
        <p>Confirm only quantities physically collected. This deducts stock from all listed orders together.</p>
        <button className="button primary" disabled={mutationLocked||hasConflict||change} onClick={save}>Confirm collection</button></div>
      </DetailDialog>}
    </>}
  </section>;
}
