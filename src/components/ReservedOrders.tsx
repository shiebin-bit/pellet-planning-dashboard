import {useState} from 'react';
import {bucketIdentity} from '../domain/inventory';
import type {InventoryItemSnapshot} from '../domain/inventoryTypes';
import {useOrderIndex} from '../lib/orderIndex';
import {dateLabel,quantityLabel,relativeDay} from '../lib/format';
import {productLabel,packagingLabel} from '../lib/productLabel';
import {SourceOrderDetails} from '../pages/Data';
import {DetailDialog} from './DetailDialog';

type Selection={item:InventoryItemSnapshot;medication:string;fmrOmed:string};
export function ReservedOrders({selection,close}:{selection:Selection;close:()=>void}) {
  const {item,medication,fmrOmed}=selection;
  const {orders,error,retry}=useOrderIndex(true);
  const [orderId,setOrder]=useState('');
  const rows=orders?.filter(o=>o.itemId===item.itemId&&o.unit===item.unit&&o.reserved>0&&
    bucketIdentity(o.medication,o.fmrOmed)===bucketIdentity(medication,fmrOmed));
  const total=rows?.reduce((n,o)=>n+Math.round(o.reserved*1000),0)??0;
  if(orderId)return <SourceOrderDetails orderId={orderId} onClose={()=>setOrder('')} returnLabel="Back to reservations"/>;
  return <DetailDialog title="Reserved stock" subtitle={[productLabel(item),packagingLabel(item),medication||'Standard',fmrOmed||'No FMR / OMED'].join(' · ')} onClose={close} closeLabel="Close reservations">
    {error?<p role="alert">{error} <button className="text-link" onClick={retry}>Refresh</button></p>:!rows?<p role="status">Checking reservations…</p>:<>
      <h3>{quantityLabel(total/1000)} {item.unit} reserved · {rows.length} {rows.length===1?'order':'orders'}</h3>
      <p className="data-note">{item.description} · {item.materialCode}</p>
      {rows.length>0&&<ul className="reserved-orders">{rows.map(o=><li key={o.id}>
        <div><button className="text-link" onClick={()=>setOrder(o.id)}>{o.doNo}</button><small>{o.shipToParty||o.soldToParty||'Customer unavailable'}</small></div>
        <span>Issue {dateLabel(o.deliveryDate,true)} {relativeDay(o.deliveryDate)}</span>
        <strong>{quantityLabel(o.reserved)} {o.unit}</strong>
      </li>)}</ul>}
    </>}
  </DetailDialog>;
}
