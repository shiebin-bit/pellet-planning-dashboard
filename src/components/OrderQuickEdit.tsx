import { useEffect, useRef, useState } from 'react';
import type { InventoryOrderProgress } from '../domain/inventoryTypes';
import type { SourceOrderSummary } from '../domain/sourceTypes';
import type { OrderEdit } from '../domain/dailyImport';
import { getJobSourceAllocations } from '../domain/jobSources';
import { useWorkspace } from '../lib/workspace';
import { DetailDialog } from './DetailDialog';
import './OrderEdits.css';

const fields=['issueDate','notes','medication','fmrOmed'] as const;
const labels={issueDate:'Goods Issue Date',notes:'Remark',medication:'Medication',fmrOmed:'FMR / OMED'};
type Field=typeof fields[number];
type Values=Record<Field,string>;
export function OrderQuickEdit({orders,progress,close}:{orders:SourceOrderSummary[];progress:InventoryOrderProgress[];close:()=>void}) {
  const {state,commit,revision,hasConflict,mutationLocked,confirmedRetry}=useWorkspace();
  const initial=useRef({revision,retry:confirmedRetry?.nonce});
  const [rows]=useState(()=>{
    const linked=new Set(state.jobs.flatMap(j=>getJobSourceAllocations(j).map(a=>a.sourceOrderId)));
    return orders.map(order=>{
      const p=progress.find(r=>r.sourceOrderId===order.id);
      const inactive=!p||p.historicalStatus==='out'||order.deliveryStatus==='delivered'||p.planningControl==='cancel';
      const fixed=inactive||linked.has(order.id)||!!p?.produced||!!p?.delivered||p?.needsReview||p?.planningControl==='review';
      const baseline:Values={issueDate:p?.dueDate??order.deliveryDate,notes:order.manualNotes??'',medication:p?.medication??order.medication,fmrOmed:p?.fmrOmed??order.fmrOmed};
      return {order,baseline,inactive,fixed};
    });
  });
  const [draft,setDraft]=useState(()=>rows.map(r=>r.baseline));
  const [reason,setReason]=useState('');
  const changed:OrderEdit[]=[];
  rows.forEach(({order,baseline},i)=>{
    const patch:OrderEdit={sourceOrderId:order.id};
    for(const key of fields)if(baseline[key]!==draft[i][key])patch[key]=draft[i][key];
    if(Object.keys(patch).length>1)changed.push(patch);
  });
  const dated=changed.some(p=>p.issueDate!==undefined);
  const stale=initial.current.revision!==revision;
  const discard=()=>{if(!changed.length||window.confirm('Discard all unsaved edits on this page?'))close();};
  useEffect(()=>{if(confirmedRetry?.type==='data.quickEdit'&&confirmedRetry.nonce!==initial.current.retry)close();},[confirmedRetry,close]);
  const save=async()=>{
    if(stale||mutationLocked||hasConflict||!changed.length||revision==null)return;
    if(await commit({type:'data.quickEdit',revision,changes:changed,reason},changed.length+' orders updated.'))close();
  };
  return <DetailDialog title="Quick edit" subtitle={rows.length+' orders on this page · Tab moves across fields. Enter moves down.'} closeLabel="Close quick edit" onClose={discard}>
    <form className="order-edits" onSubmit={e=>{e.preventDefault();void save();}}>
      <p>Remark saves to internal order notes. SAP status stays unchanged. Locked variants have linked production, stock movements or require review.</p>
      {stale&&<p role="alert" className="data-error">Orders changed while you were editing. Nothing more can be saved from this copy. Check your highlighted values and reopen Quick edit.</p>}
      <div className="edit-scroll"><table><thead><tr><th>DO / Customer</th><th>Product</th>{fields.map(f=><th key={f}>{labels[f]}</th>)}</tr></thead>
        <tbody>{rows.map(({order,baseline,fixed,inactive},i)=><tr key={order.id}>
          <th scope="row">{order.doNo}<small>{order.shipToParty||order.soldToParty}</small></th>
          <td>{order.description}<small>{order.quantity} {order.unit}</small></td>
          {fields.map(field=>{
            const locked=field==='issueDate'?inactive:field==='notes'?false:fixed;
            const modified=baseline[field]!==draft[i][field];
            const props={
              disabled:!!locked||mutationLocked, value:draft[i][field], 'aria-label':labels[field]+' for '+order.doNo+' '+order.materialCode,
              'data-field':field, title:locked?'Locked for this order':modified?'Original: '+(baseline[field]||'empty'):undefined,
              onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>{
                const value=e.target.value;
                setDraft(values=>values.map((r,index)=>index===i?{...r,[field]:value}:r));
              },
              onDoubleClick:(e:React.MouseEvent<HTMLInputElement|HTMLTextAreaElement>)=>{if(field!=='issueDate')e.currentTarget.select();},
              onKeyDown:(e:React.KeyboardEvent<HTMLElement>)=>{
                if(e.key!=='Enter'||e.nativeEvent.isComposing||e.altKey)return;
                e.preventDefault();
                const cells=Array.from(e.currentTarget.closest('table')!.querySelectorAll<HTMLElement>('[data-field="'+field+'"]:enabled'));
                cells[cells.indexOf(e.currentTarget)+(e.shiftKey?-1:1)]?.focus();
              }
            };
            return <td key={field} data-label={labels[field]} className={modified?'edited':''}>{field==='notes'?<textarea {...props} rows={2} maxLength={2000}/>:<input {...props} type={field==='issueDate'?'date':'text'} required={field==='issueDate'} maxLength={200}/>}</td>;
          })}
        </tr>)}</tbody>
      </table></div>
      {dated&&<label className="field">Reason for Issue Date changes<input required maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/><small>Existing production stays in place until you review the affected batches.</small></label>}
      <footer><strong aria-live="polite">{changed.length} changed</strong><button type="button" className="button secondary" disabled={mutationLocked} onClick={discard}>Cancel</button><button className="button primary" disabled={stale||mutationLocked||hasConflict||!changed.length||(dated&&!reason.trim())}>Save changes</button></footer>
    </form>
  </DetailDialog>;
}
