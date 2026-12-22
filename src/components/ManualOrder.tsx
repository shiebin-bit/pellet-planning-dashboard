import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import type { SourceOrderDetail } from '../domain/sourceTypes';
import type { InventoryItemSnapshot } from '../domain/inventoryTypes';
import { productLabel, packagingLabel } from '../lib/productLabel';
import { inventoryRequest, readInventory } from '../lib/inventoryApi';
import { readSapImportContext } from '../lib/dataApi';
import { fullDateTime } from '../lib/format';
import { useWorkspace } from '../lib/workspace';
import { DetailDialog } from './DetailDialog';
import './ManualOrder.css';

export function ManualOrderButton() {
  const {mutationLocked,hasConflict,storageMode}=useWorkspace();
  const [open,setOpen]=useState(false);
  return <><button className="button secondary" disabled={mutationLocked||hasConflict||storageMode!=='database'} onClick={()=>setOpen(true)}><Plus size={16}/>Add order</button>
    {open&&<ManualOrderDialog close={()=>setOpen(false)}/>}</>;
}

function ManualOrderDialog({close}:{close:()=>void}) {
  const {commit,mutationLocked,hasConflict}=useWorkspace();
  const [recent,setRecent]=useState<{customer:string;itemId:string}[]>([]);
  const [items,setItems]=useState<InventoryItemSnapshot[]>([]);
  const [today,setToday]=useState('');
  const [error,setError]=useState('');
  const [origin,setOrigin]=useState<'WhatsApp'|'Manual'>('WhatsApp');
  const [issueDate,setIssueDate]=useState('');
  const [product,setProduct]=useState('');
  const [quantity,setQuantity]=useState('');
  const [useStock,setUseStock]=useState(true);
  const [customer,setCustomer]=useState('');
  const [reference,setReference]=useState('');
  const [notes,setNotes]=useState('');
  const [medication,setMedication]=useState('');
  const [fmr,setFmr]=useState('');
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true;
    setError('');
    void inventoryRequest<typeof recent>('/api/orders/recent-manual').then(rows=>{if(active)setRecent(rows);}).catch(()=>{});
    Promise.all([readInventory(),readSapImportContext()]).then(([stock,context])=>{
      if(!active)return;
      setItems(stock.items);
      setToday(context.asOfDate);
      setIssueDate(context.targetIssueDate);
    }).catch(err=>{if(active)setError(err.message);});
    return ()=>{active=false;};
  },[attempt]);
  const itemLabel=(item:InventoryItemSnapshot)=>[item.description,item.materialCode,item.unit==='MT'?'Bulk':(item.bagWeightKg??'?')+' kg Bags'].join(' / ');
  const item=items.find(row=>itemLabel(row)===product);
  const customers=[...new Set(recent.map(row=>row.customer).filter(Boolean))].slice(0,3);
  const products=[...new Set(recent.map(row=>items.find(i=>i.itemId===row.itemId)).filter((i):i is InventoryItemSnapshot=>!!i))].slice(0,3);
  const bags=item?.unit==='Bags';
  const blocked=mutationLocked||hasConflict;
  return <DetailDialog title="Add order" subtitle="Record a customer request before it appears in SAP." closeLabel="Close new order" onClose={close}>
    {error?<p role="alert">{error} <button className="text-link" onClick={()=>setAttempt(n=>n+1)}>Retry</button></p>
      : !today?<p>Loading stock products...</p>: !items.length?<p>Import a stock baseline to make products available.</p>:
      <form className="manual-order-form" onSubmit={async event=>{
        event.preventDefault();
        if(!item||blocked)return;
        if(await commit({type:'data.createManualOrder',origin,customer,doNo:reference,itemId:item.itemId,
          quantity:Number(quantity),issueDate,notes,useExistingStock:useStock,medication,fmrOmed:fmr},origin+' order added for '+customer+'.'))close();
      }}>
        <label className="field">Source<select value={origin} onChange={e=>setOrigin(e.target.value as typeof origin)}><option>WhatsApp</option><option>Manual</option></select></label>
        <label className="field">DO number (optional)<input value={reference} maxLength={120} placeholder="Auto-generate if unknown" onChange={e=>setReference(e.target.value)}/></label>
        <label className="field full">Customer<input required value={customer} maxLength={500} onChange={e=>setCustomer(e.target.value)}/></label>
        {!!customers.length&&<div className="full recent-order" aria-label="Recent customers"><small>Recent customers</small>{customers.map(name=><button key={name} type="button" title={name} onClick={()=>setCustomer(name)}>{name}</button>)}</div>}
        <label className="field full">Stock product<input type="search" required list="manual-products" placeholder="Search by product or material code" value={product} onChange={e=>{setProduct(e.target.value);setQuantity('');}}/>
          <datalist id="manual-products">{items.map(row=><option key={row.itemId} value={itemLabel(row)}/>)}</datalist>
          {product&&!item&&<small>Select a matching stock product from the list.</small>}
          {item&&<small>{item.materialCode} / {item.unit==='MT'?'Bulk':item.bagWeightKg+' kg per bag'}</small>}</label>
        {!!products.length&&<div className="full recent-order" aria-label="Recent products"><small>Recent products</small>{products.map(row=><button key={row.itemId} type="button" title={itemLabel(row)} onClick={()=>{if(product!==itemLabel(row)){setProduct(itemLabel(row));setQuantity('');}}}>{productLabel(row)} · {packagingLabel(row)}</button>)}</div>}
        <label className="field">Quantity {item&&'('+item.unit+')'}<input required disabled={!item} min={bags?1:0.001} step={bags?1:0.001} type="number" value={quantity} onChange={e=>setQuantity(e.target.value)}/></label>
        <label className="field">Goods Issue Date<input required type="date" min={today} value={issueDate} onChange={e=>setIssueDate(e.target.value)}/></label>
        <details className="full"><summary>Medication and FMR / OMED</summary>
          <label className="field">Medication<input value={medication} maxLength={200} onChange={e=>setMedication(e.target.value)}/></label>
          <label className="field">FMR / OMED<input value={fmr} maxLength={200} onChange={e=>setFmr(e.target.value)}/></label>
        </details>
        <label className="field full">Order notes<textarea rows={1} maxLength={2000} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
        <label className="checkbox-label full"><input type="checkbox" checked={useStock} onChange={e=>setUseStock(e.target.checked)}/>Reserve compatible existing stock for this order</label>
        <div className="full manual-actions"><button type="button" className="button secondary" disabled={mutationLocked} onClick={close}>Cancel</button>
          <button className="button primary" disabled={blocked||!item||!customer.trim()||!quantity}>Save order</button></div>
      </form>}
  </DetailDialog>;
}

const actions:Record<string,string>={hold:'On hold',release:'Released',cancel:'Cancelled',historicalDone:'Historical DONE',historicalOut:'Historical OUT'};
export function OrderVerification({order,onReload}:{order:SourceOrderDetail;onReload:()=>void}){
  const {canEdit,commit,mutationLocked,hasConflict}=useWorkspace();
  const [open,setOpen]=useState(false);
  const [date,setDate]=useState(order.deliveryDate);
  const [reason,setReason]=useState('');
  const ctx=order.orderContext;
  const check=ctx?.verified;
  const change=date!==order.deliveryDate;
  return <section className="order-verification">
    <div><strong>{ctx?.origin??'SAP'}{ctx?.enteredBy&&' / '+ctx.enteredBy}</strong>
      {ctx?.originalDo&&<span> {ctx.sapDo?'Linked to SAP / original '+ctx.originalDo:' / Awaiting SAP'}</span>}
      {canEdit&&<button className="text-link" aria-expanded={open} onClick={()=>{setOpen(!open);setDate(order.deliveryDate);setReason('');}}>{open?'Close verification':'Verify order'}</button>}</div>
    {check?<><small>Last verified by {check.by} / {fullDateTime(check.at)}</small>
      <p><strong>{actions[check.action]??check.action}</strong> / {check.reason}</p></>:<small>No manual verification recorded</small>}
    {open&&<form onSubmit={async event=>{
      event.preventDefault();
      if(await commit({type:'data.verifyOrder',sourceOrderId:order.id,issueDate:change?date:null,reason},'Order verification saved.')){
        setOpen(false);onReload();
      }
    }}>
      <label className="field">Goods Issue Date<input type="date" required disabled={order.deliveryStatus==='delivered'||order.planningControl==='cancel'} value={date} onChange={e=>setDate(e.target.value)}/></label>
      {change&&<p>Updates the Issue Date used by planning. Review existing cards separately. Later SAP differences will need review.</p>}
      <label className="field">Verification reason<textarea required rows={2} maxLength={1000} placeholder="Who confirmed this order and what changed?" value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <button className="button secondary" disabled={mutationLocked||hasConflict||!reason.trim()}>{change?'Save revised date and verification':'Confirm verification'}</button>
    </form>}
  </section>;
}
