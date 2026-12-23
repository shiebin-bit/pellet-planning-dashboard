import {useEffect,useMemo,useState,useRef} from 'react';
import {Plus} from 'lucide-react';
import {freeSlots,gapOptions,type Gap} from '../domain/gaps';
import type {Job,LineSchedule} from '../domain/types';
import type {InventoryOrderProgress,InventoryOrderProgressSnapshot} from '../domain/inventoryTypes';
import {getJobSourceAllocations} from '../domain/jobSources';
import {readSourceOrder} from '../lib/dataApi';
import {readInventoryOrders} from '../lib/inventoryApi';
import {useWorkspace} from '../lib/workspace';
import {dateLabel,durationLabel,numberLabel,timeLabel} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import {DetailDialog} from './DetailDialog';
import './OrderFollowUp.css';

function useDemand(){
  const {revision,refresh}=useWorkspace();
  const [snapshot,set]=useState<InventoryOrderProgressSnapshot>();
  const [error,fail]=useState('');
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    let active=true;
    set(undefined);fail('');
    readInventoryOrders().then(s=>{if(active)set(s);}).catch(e=>{if(active)fail(e.message);});
    return ()=>{active=false;};
  },[revision,attempt]);
  const message=error||(snapshot&&snapshot.revision!==revision?'Orders have changed. Refresh to review the latest quantities.':'');
  const notice=message?<p role="alert">{message} <button className="text-link" onClick={()=>{void refresh();retry(i=>i+1);}}>Retry</button></p>
    :!snapshot?<p role="status">Checking stock and scheduled quantities…</p>:null;
  return {notice,orders:notice?undefined:snapshot?.orders};
}

export function GapButtons({line,start,end,now}:{line:LineSchedule;start:number;end:number;now:number}){
  const {state,board,storageMode,hasConflict,mutationLocked}=useWorkspace();
  const [selected,select]=useState<Gap>();
  if(storageMode!=='database')return null;
  const slots=freeSlots(state.settings,board.date,line,now);
  const current=slots.find(g=>g.end===selected?.end&&g.date===selected.date);
  return <>
    {slots.map(g=>{
      const span=durationLabel((g.end-g.start)/60000);
      const label='Fill gap on '+line.lineId+' · '+timeLabel(g.start)+'–'+timeLabel(g.end)+' · '+span;
      return <div key={g.end} className="gap-slot" style={{left:(g.start-start)/(end-start)*100+'%',width:(g.end-g.start)/(end-start)*100+'%'}}>
        <button aria-label={label} title={label} disabled={hasConflict||mutationLocked} onClick={()=>select(g)}>
          <Plus size={15}/><span>Fill gap</span><strong>{span}</strong>
        </button>
      </div>;
    })}
    {selected&&<FillGap gap={current} close={()=>select(undefined)}/>}
  </>;
}

function FillGap({gap,close}:{gap?:Gap;close:()=>void}){
  const {state,commit,hasConflict,mutationLocked,confirmedRetry}=useWorkspace();
  const {notice,orders}=useDemand();
  const [initialRetry]=useState(confirmedRetry);
  const [chosen,choose]=useState('');
  const [query,search]=useState('');
  const [bin,setBin]=useState('');
  const candidates=useMemo(()=>gap&&orders?gapOptions(state,gap,orders):[],[orders,state,gap?.date,gap?.lineId,gap?.start,gap?.end]);
  const options=candidates.filter(({order:o})=>[o.doNo,o.customer,o.description,o.materialCode].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const selected=options.find(({order:o})=>o.sourceOrderId===chosen)?.order;
  async function save(){
    if(!gap||!selected?.version)return;
    const {start,end,date,lineId}=gap;
    const orders=[{sourceOrderId:selected.sourceOrderId,sourceOrderVersion:selected.version,plannedQuantity:selected.netToPlan}];
    if(await commit({type:'planning.fillGap',start,end,input:{date,lineId,orders,bin,remarks:''}},'Added '+selected.doNo+' to '+lineId+'. Existing batches kept their times.'))close();
  }
  useEffect(()=>{if(confirmedRetry!==initialRetry&&confirmedRetry?.type==='planning.fillGap')close();},[confirmedRetry]);
  return <DetailDialog title="Fill gap" subtitle={gap?gap.lineId+' · '+dateLabel(gap.date)+' · '+timeLabel(gap.start)+'–'+timeLabel(gap.end)+' · '+durationLabel((gap.end-gap.start)/60000)+' available':'This opening has changed.'} closeLabel="Close gap planner" onClose={close}>
    {!gap?<p role="alert">Reopen the timeline to choose another gap.</p>:notice??<>
      <p className="data-note">Only orders that fit in full after reservations and existing plans are shown. Times include changeover. Earlier issue dates come first.</p>
      {candidates.length>0&&<label className="field">Search orders<input type="search" placeholder="DO, customer or product" value={query} onChange={e=>search(e.target.value)}/></label>}
      <div className="gap-list">{options.map(({order:o,cleanup,end,preferred})=>
        <label key={o.sourceOrderId}>
          <input type="radio" name="gap-order" checked={o.sourceOrderId===chosen} onChange={()=>choose(o.sourceOrderId)}/>
          <span><strong>{productLabel(o)} · {numberLabel(o.netToPlan,o.unit==='Bags'?0:3)} {o.unit}</strong> {preferred&&<small className="gap-match">Preferred PM</small>}
            <small>{o.doNo} · {o.customer} · Issue {dateLabel(o.dueDate,true)}</small>
            {(o.medication||o.fmrOmed)&&<small>{[o.medication,o.fmrOmed].filter(Boolean).join(' · ')}</small>}
          </span>
          <span><strong>{durationLabel(Math.ceil((end-gap.start)/60000))} · ends {timeLabel(end)}</strong><small>{cleanup?durationLabel(cleanup)+' changeover':'No changeover'}</small></span>
        </label>)}
        {!options.length&&<p>{candidates.length?'No matching orders.':'No full remaining order fits without moving another batch. Use Plan from Data for a partial quantity.'}</p>}
      </div>
      {selected&&<label className="field">Bin (optional)<input value={bin} maxLength={200} onChange={e=>setBin(e.target.value)}/></label>}
    </>}
    <div className="ops-footer"><button className="button secondary" onClick={close}>Cancel</button>
      <button className="button primary" disabled={!selected||!gap||mutationLocked||hasConflict} onClick={save}>Add to gap</button></div>
  </DetailDialog>;
}

export function Shortfall({job,onReview}:{job:Job;onReview:(id:string)=>void}){
  const {state,closeJob,openSource,mutationLocked,hasConflict}=useWorkspace();
  const {notice,orders}=useDemand();
  const [later,hide]=useState(false);
  const [opening,wait]=useState(false);
  const request=useRef(0);
  useEffect(()=>{wait(false);return ()=>{request.current++;};},[orders]);
  const [error,fail]=useState('');
  const [details,expand]=useState(false);
  const allocations=getJobSourceAllocations(job);
  const linked=orders?.filter(o=>allocations.some(a=>a.sourceOrderId===o.sourceOrderId))??[];
  const bags=job.mode==='bags';
  const native=(mt:number)=>bags?Math.round(mt*1000/(job.bagWeightKgSnapshot??state.settings.bagWeightKg)):mt;
  const planned=native(job.quantityMt),actual=native(job.actualQuantityMt!);
  const qty=(n:number)=>numberLabel(n,bags?0:3)+(bags?' Bags':' MT');
  async function plan(o:InventoryOrderProgress){
    const key=++request.current;
    wait(true);fail('');
    try{
      const order=await readSourceOrder(o.sourceOrderId);
      if(key!==request.current)return;
      closeJob();openSource({...order,netToPlan:o.netToPlan});
    }catch(e){fail((e as Error).message);wait(false);}
  }
  if(later)return null;
  return <section className="short-review" aria-label="Production shortfall" tabIndex={-1}>
    <strong>Shortfall · {qty(planned-actual)}</strong>
    <p>Planned {qty(planned)} · Actual {qty(actual)}</p>
    {notice??<>
      {linked.length<allocations.length&&<p role="alert">Some order balances are unavailable. Review the Orders tab.</p>}
      {linked.map(o=>{
        const blocked=o.planningControl!=='active'||o.needsReview||o.historicalStatus!=='pending';
        return <div className="short-order" key={o.sourceOrderId}>
          <strong>{o.doNo} · {o.netToPlan>0?qty(o.netToPlan)+' left to plan':'No further planning needed'}</strong>
          <small>{qty(o.reserved)} reserved · {qty(o.scheduledUnreceived)} already planned · {qty(o.delivered)} collected</small>
          {details&&<p>{o.customer} · Issue {dateLabel(o.dueDate)} · {qty(o.ordered)} ordered <button className="text-link" disabled={opening} onClick={()=>onReview(o.sourceOrderId)}>Order details</button></p>}
          {o.netToPlan>0&&(blocked?<small>Review the order status before planning.</small>:<button className="button secondary" disabled={opening||mutationLocked||hasConflict} onClick={()=>plan(o)}>Plan remaining quantity</button>)}
        </div>;
      })}
      <p>Balances cover the entire order, including any earlier shortage.</p>
      <button className="text-link" aria-expanded={details} onClick={()=>expand(!details)}>{details?'Hide order details':'Review affected orders'}</button>
    </>}
    {error&&<p role="alert">{error}</p>}
    <button className="text-link" disabled={opening} onClick={()=>hide(true)}>Handle later</button>
  </section>;
}
