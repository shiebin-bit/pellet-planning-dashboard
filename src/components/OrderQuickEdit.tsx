import {useAuth} from '../lib/auth';
import {readInventoryOrders} from '../lib/inventoryApi';
import {readSourceOrder} from '../lib/dataApi';
import {useLayoutEffect, useEffect, useRef, useState } from 'react';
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
type Cell={before:string;value:string};
type Changes=Record<string,Partial<Record<Field,Cell>>>;
type Draft={cells:Changes;reason:string};
function readDraft(key:string){
  try{
    const saved=JSON.parse(localStorage.getItem(key)??'null') as Draft|null;
    if(!saved||typeof saved.reason!=='string'||!saved.cells)return;
    const ids=Object.keys(saved.cells);
    if(!ids.length||ids.length>50)return;
    for(const id of ids){
      if(!id||id.length>200||['constructor','__proto__','prototype'].includes(id))return;
      for(const [f,c] of Object.entries(saved.cells[id])){
        if(!fields.includes(f as Field)||typeof c?.before!=='string'||typeof c?.value!=='string')return;
      }
    }
    return saved;
  }catch{return;}
}
const empty=():Draft=>({cells:{},reason:''});
export function OrderQuickEdit({orders,progress,close}:{orders:SourceOrderSummary[];progress:InventoryOrderProgress[];close:()=>void}) {
  const {state,commit,revision,hasConflict,mutationLocked,confirmedRetry,refresh,resolveConflict}=useWorkspace();
  const {user}=useAuth();
  const key='millplan.quick-edits.v1.'+user?.id;
  const [stored,restore]=useState(()=>readDraft(key));
  const [model,update]=useState<Draft>(empty);
  const [past,undoStack]=useState<Draft[]>([]),[future,redoStack]=useState<Draft[]>([]);
  const [working,busy]=useState(false),[error,fail]=useState(''),[storageError,warn]=useState(false);
  const [baseRevision,base]=useState(revision);
  const retry=useRef(confirmedRetry?.nonce);
  const ending=useRef(false);
  const reason=model.reason;
  const locked=working||mutationLocked;
  function prepare(orders:SourceOrderSummary[],progress:InventoryOrderProgress[]){

    const linked=new Set(state.jobs.flatMap(j=>getJobSourceAllocations(j).map(a=>a.sourceOrderId)));
    return orders.map(order=>{
      const p=progress.find(r=>r.sourceOrderId===order.id);
      const inactive=!p||p.historicalStatus==='out'||order.deliveryStatus==='delivered'||p.planningControl==='cancel';
      const fixed=inactive||linked.has(order.id)||!!p?.produced||!!p?.delivered||p?.needsReview||p?.planningControl==='review';
      const baseline:Values={issueDate:p?.dueDate??order.deliveryDate,notes:order.manualNotes??'',medication:p?.medication??order.medication,fmrOmed:p?.fmrOmed??order.fmrOmed};
      return {order,baseline,inactive,fixed};
    });
  }
  const [rows,setRows]=useState(()=>prepare(orders,progress));
  const stale=baseRevision!==revision||hasConflict;
  const blocked=(r:typeof rows[number],field:Field)=>field==='notes'?false:field==='issueDate'?r.inactive:r.fixed;
  const changed:OrderEdit[]=[];
  let conflicts=0;
  for(const row of rows){
    const patch:OrderEdit={sourceOrderId:row.order.id};
    for(const field of fields){
      const cell=model.cells[row.order.id]?.[field];
      if(!cell)continue;
      if(cell.before!==row.baseline[field]||blocked(row,field))conflicts++;
      patch[field]=cell.value;
    }
    if(Object.keys(patch).length>1)changed.push(patch);
  }
  const dated=changed.some(p=>p.issueDate!==undefined);
  function edit(next:Draft){
    undoStack(prev=>[...prev.slice(-99),model]);redoStack([]);update(next);
  }
  function value(id:string,field:Field,before:string,next:string){
    const cells={...model.cells},row={...cells[id]};
    if(next===before)delete row[field];else row[field]={before,value:next};
    if(Object.keys(row).length)cells[id]=row;else delete cells[id];
    edit({...model,cells});
  }
  function undo(){
    if(locked||!past.length)return;
    redoStack([model,...future]);update(past[past.length-1]);undoStack(past.slice(0,-1));
  }
  function redo(){
    if(locked||!future.length)return;
    undoStack([...past,model]);update(future[0]);redoStack(future.slice(1));
  }
  function persist(data:Draft){
    try{
      if(Object.keys(data.cells).length)localStorage.setItem(key,JSON.stringify(data));
      else localStorage.removeItem(key);
      warn(false);
    }catch{warn(true);}
  }
  useLayoutEffect(()=>{if(!stored&&!ending.current)persist(model);},[key,model,stored]);
  function finish(){
    ending.current=true;persist(empty());close();
  }
  const discard=()=>{if(stored)close();else if(!changed.length||window.confirm('Discard all unsaved edits on this page?'))finish();};
  useEffect(()=>{if(confirmedRetry?.type==='data.quickEdit'&&confirmedRetry.nonce!==retry.current)finish();},[confirmedRetry]);
  async function recheck(source:Draft){
    busy(true);fail('');
    try{
      await refresh();
      const latest=await readInventoryOrders();
      const details=await Promise.all(Object.keys(source.cells).map(readSourceOrder));
      const checked=await readInventoryOrders();
      if(checked.revision!==latest.revision)throw Error('Data changed during the check. Try again.');
      const next=prepare(details,checked.orders);
      const cells:Changes={};
      for(const row of next){
        for(const f of fields){
          const cell=source.cells[row.order.id]?.[f];
          if(cell&&cell.value!==row.baseline[f]){
            cells[row.order.id]??={};cells[row.order.id][f]=cell;
          }
        }
      }
      setRows(next);update({reason:source.reason,cells});restore(undefined);
      undoStack([]);redoStack([]);base(checked.revision);resolveConflict();
    }catch(e){fail((e instanceof Error?e.message:'Could not load the latest orders.')+' Your local draft was kept.');}
    finally{busy(false);}
  }
  const save=async()=>{
    if(stale||locked||stored||conflicts||!changed.length||revision==null)return;
    if(await commit({type:'data.quickEdit',revision,changes:changed,reason},changed.length+' orders updated.'))finish();
  };
  if(stored)return <DetailDialog title="Quick edit" subtitle="Local draft found" closeLabel="Close quick edit" onClose={close} closeDisabled={working}>
    <p>{Object.keys(stored.cells).length} edited orders saved on this device. Restore to check each edited field against current orders.</p>
    {error&&<p role="alert">{error}</p>}
    <div className="daily-bar"><button className="button primary" disabled={locked} onClick={()=>void recheck(stored)}>Restore draft</button>
    <button className="button secondary" disabled={locked} onClick={()=>{if(window.confirm('Delete this local draft?')){persist(empty());restore(undefined);}}}>Discard draft</button></div>
  </DetailDialog>;
  return <DetailDialog title="Quick edit" subtitle={rows.length+' orders · Tab moves across fields. Enter moves down.'} closeLabel="Close quick edit" onClose={discard} closeDisabled={working}>
    <form className="order-edits" onKeyDown={e=>{
      if(!(e.ctrlKey||e.metaKey)||e.nativeEvent.isComposing||!['z','y'].includes(e.key.toLowerCase()))return;
      e.preventDefault();e.stopPropagation();if(e.key.toLowerCase()==='y'||e.shiftKey)redo();else undo();
    }} onSubmit={e=>{e.preventDefault();void save();}}>
      <p>Remark saves to internal order notes. SAP status stays unchanged. Locked variants have linked production, stock movements or require review.</p>
      <div className="daily-bar"><span>{storageError?'Local storage unavailable. Keep this window open.':changed.length?'Draft saved on this device':'No unsaved changes'}</span>
        <button type="button" className="text-link" disabled={locked||!past.length} onClick={undo}>Undo · Ctrl+Z</button>
        <button type="button" className="text-link" disabled={locked||!future.length} onClick={redo}>Redo · Ctrl+Y</button>
        {changed.length>0&&<button type="button" className="text-link" disabled={locked} onClick={()=>void recheck(model)}>Check latest values</button>}
      </div>
      {stale&&<p role="alert" className="notice warning">Workspace changed. {changed.length?'Check latest values to merge your edits.':'Reopen Quick edit for current data.'}</p>}
      {conflicts>0&&<p role="alert" className="notice warning">Review {conflicts} conflicting or newly locked fields. Other edits are retained.</p>}
      {error&&<p role="alert">{error}</p>}
      <div className="edit-scroll"><table><thead><tr><th>DO / Customer</th><th>Product</th>{fields.map(f=><th key={f}>{labels[f]}</th>)}</tr></thead>
        <tbody>{rows.map(({order,baseline,fixed,inactive})=><tr key={order.id}>
          <th scope="row">{order.doNo}<small>{order.shipToParty||order.soldToParty}</small></th>
          <td>{order.description}<small>{order.orderContext?.actualMt===null?'Pending Confirmation':(order.effectivePlanningQuantity??order.quantity)+' '+order.unit}</small></td>
          {fields.map(field=>{
            const fixedField=field==='issueDate'?inactive:field==='notes'?false:fixed;
            const cell=model.cells[order.id]?.[field];
            const modified=!!cell;
            const conflict=cell&&(cell.before!==baseline[field]||fixedField);
            const props={
              disabled:locked||fixedField||!!conflict, value:cell?.value??baseline[field], 'aria-label':labels[field]+' for '+order.doNo+' '+order.materialCode,
              'data-field':field, title:fixedField?'Locked for this order':modified?'Original: '+(baseline[field]||'empty'):undefined,
              onChange:(e:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>{
                value(order.id,field,baseline[field],e.target.value);
              },
              onDoubleClick:(e:React.MouseEvent<HTMLInputElement|HTMLTextAreaElement>)=>{if(field!=='issueDate')e.currentTarget.select();},
              onKeyDown:(e:React.KeyboardEvent<HTMLElement>)=>{
                if(e.key!=='Enter'||e.nativeEvent.isComposing||e.altKey)return;
                e.preventDefault();
                const cells=Array.from(e.currentTarget.closest('table')!.querySelectorAll<HTMLElement>('[data-field="'+field+'"]:enabled'));
                cells[cells.indexOf(e.currentTarget)+(e.shiftKey?-1:1)]?.focus();
              }
            };
            return <td key={field} data-label={labels[field]} className={modified?'edited':''}>{field==='notes'?<textarea {...props} rows={2} maxLength={2000}/>:<input {...props} type={field==='issueDate'?'date':'text'} required={field==='issueDate'} maxLength={200}/>}
              {cell&&<small>Before · {cell.before||'Empty'}</small>}
              {cell&&conflict&&<div className="field-conflict"><strong>{fixedField?'Locked':'Changed elsewhere'}</strong><small>Latest · {baseline[field]||'Empty'}</small>
                <button type="button" className="text-link" disabled={locked} onClick={()=>value(order.id,field,baseline[field],baseline[field])}>Use latest</button>
                {!fixedField&&<button type="button" className="text-link" disabled={locked} onClick={()=>value(order.id,field,baseline[field],cell.value)}>Keep mine</button>}
              </div>}</td>;
          })}
        </tr>)}</tbody>
      </table></div>
      {dated&&<label className="field">Reason for Issue Date changes<input required maxLength={1000} value={reason} disabled={locked} onChange={e=>edit({...model,reason:e.target.value})}/><small>Existing production stays in place until you review the affected batches.</small></label>}
      <footer><strong aria-live="polite">{changed.length} changed</strong>{changed.length>0&&<button type="button" className="text-link" disabled={locked||storageError} onClick={close}>Keep draft & close</button>}<button type="button" className="button secondary" disabled={locked} onClick={discard}>Cancel</button><button className="button primary" disabled={stale||locked||!!conflicts||!changed.length||(dated&&!reason.trim())}>Save changes</button></footer>
    </form>
  </DetailDialog>;
}
