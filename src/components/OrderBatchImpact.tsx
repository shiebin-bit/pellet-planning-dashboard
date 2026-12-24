import {useId} from 'react';
import {orderBatchImpact} from '../domain/engine';
import type {ImpactOptions} from '../domain/dailyImport';
import {dateLabel,durationLabel,quantityLabel} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import {useWorkspace} from '../lib/workspace';

export function OrderBatchImpact({ids,value,onChange}:{ids:string[];value:ImpactOptions;onChange:(value:ImpactOptions)=>void}){
  const {state}=useWorkspace();
  const name=useId();
  const items=orderBatchImpact(state,ids);
  if(!items.length)return null;
  const editable=items.filter(item=>!item.protectedCard);
  const options=[
    ['remove','Remove from planning','Keep other orders and any original extra quantity. Empty cards are cancelled.'],
    ['stock','Convert to stock','Keep the batch size. The released share becomes stock when production is recorded.'],
    ['review','Review later','Keep the links. Start remains blocked until the affected orders are resolved.']
  ] as const;
  return <fieldset className="order-impact">
    <legend>Planning impact · {items.length} {items.length===1?'card':'cards'}</legend>
    <div className="impact-list">{items.map(({job,unit,original,next,minutes,protectedCard,affected})=>
      <div key={job.id}><strong>{job.lineId} · {productLabel(job)} · {dateLabel(job.date,true)}</strong>
        <small>{affected.map(row=>row.sourceSnapshot.doNo+' · '+quantityLabel(row.plannedQuantity)+' '+unit).join(' / ')}</small>
        {quantityLabel(original)} {unit}{protectedCard?' · Protected, unchanged':value.batchAction==='stock'?' · '+quantityLabel(original-next)+' '+unit+' for stock':value.batchAction==='review'?' · Awaiting review':' → '+quantityLabel(next)+' '+unit+' if removed · saves ~'+durationLabel(minutes)}
      </div>)}</div>
    {!!editable.length&&options.map(([action,label,help])=><label key={action}>
      <input type="radio" required name={name} checked={value.batchAction===action} onChange={()=>onChange({...value,batchAction:action})}/>
      <span><strong>{label}</strong><small>{help}</small></span></label>)}
    {editable.length<items.length&&<label><input type="checkbox" required checked={!!value.acknowledgeProtected} onChange={event=>onChange({...value,acknowledgeProtected:event.target.checked})}/>
      <span>I understand that started, locked, flagged or recorded cards stay unchanged and require separate review. Actuals and stock entries are kept.</span></label>}
  </fieldset>;
}
