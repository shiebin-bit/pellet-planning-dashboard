import {createContext,useContext,useEffect,useMemo,useState,type ReactNode} from 'react';
import { getJobSourceAllocations,isTransferableOrderBatch } from '../domain/jobSources';
import { getScheduledJobs } from '../domain/engine';
import { issueChanges, reviewPlacement, type IssueDates } from '../domain/orderSchedule';
import { LINE_IDS,type ScheduledJob,type LineId } from '../domain/types';
import { useWorkspace } from '../lib/workspace';
import { readInventoryOrders } from '../lib/inventoryApi';
import { dateLabel,fullDateTime } from '../lib/format';
import { productLabel } from '../lib/productLabel';
import { DetailDialog } from './DetailDialog';
import './OrderEdits.css';

const blockedContext=createContext<ReadonlyMap<string,string>>(new Map());
export const useBlockedOrders=()=>useContext(blockedContext);
const dateContext=createContext<IssueDates>(new Map());
export const useIssueDates=()=>useContext(dateContext);
export function PlanningDates({children}:{children:ReactNode}){
  const {state,storageMode,page,selectedId,revision,refresh}=useWorkspace();
  const needed=storageMode==='database'&&(page==='planning'||!!selectedId)&&state.jobs.some(j=>(j.status==='pending'||j.status==='running')&&getJobSourceAllocations(j).length);
  const [snapshot,setSnapshot]=useState<{revision:number;dates:IssueDates;blocked:Map<string,string>}>();
  const [error,setError]=useState(false);
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!needed)return;
    let active=true;
    setError(false);
    readInventoryOrders().then(data=>{
      if(!active)return;
      if(data.revision!==revision){setError(true);void refresh();return;}
      setSnapshot({revision:data.revision,blocked:new Map(data.orders.filter(o=>o.planningControl==='hold'||o.planningControl==='cancel').map(o=>[o.sourceOrderId,o.planningControl==='hold'?'On hold':'Cancelled'])),dates:new Map(data.orders.map(o=>[o.sourceOrderId,o.dueDate]))});
    }).catch(()=>{if(active)setError(true);});
    return ()=>{active=false;};
  },[needed,revision,retry,refresh]);
  const dates=useMemo(()=>needed&&snapshot?.revision===revision?snapshot.dates:new Map<string,string>(),[snapshot,revision,needed]);
  return <dateContext.Provider value={dates}>
    {error&&needed&&page==='planning'&&<p className="notice warning" role="alert">Current order dates unavailable. Cards show saved dates. <button className="text-link" onClick={()=>setRetry(n=>n+1)}>Retry dates</button></p>}
    <blockedContext.Provider value={needed&&snapshot?.revision===revision?snapshot.blocked:new Map()}>{children}</blockedContext.Provider>
  </dateContext.Provider>;
}

function late(end:number|null,issue:string){return end!=null && end>Date.parse(issue+'T00:00:00+08:00')+86400000;}
export function IssueReview({dates}:{dates:IssueDates}){
  const {state}=useWorkspace();
  const [open,setOpen]=useState(false);
  const affected=useMemo(()=>{
    if(!dates.size||!state.jobs.some(j=>issueChanges(j,dates).length))return [];
    return getScheduledJobs(state).filter(j=>issueChanges(j,dates).length);
  },[state,dates]);
  useEffect(()=>{if(dates.size && !affected.length)setOpen(false);},[dates.size,affected.length]);
  if(!affected.length)return null;
  const atRisk=affected.filter(job=>issueChanges(job,dates).some(change=>late(job.plannedEnd,change.after))).length;
  return <div className="notice warning issue-review">
    <span><strong>Issue Date changed</strong> · {affected.length} affected {affected.length===1?'batch':'batches'} across all dates{atRisk>0&&<strong className="issue-late"> · {atRisk} late</strong>}</span>
    <button className="button secondary" onClick={()=>setOpen(true)}>Review affected planning</button>
    {open&&<DetailDialog title="Review affected planning" subtitle="Review one whole batch at a time. Running batches stay in place. Split combined orders on the board if they need separate runs." closeLabel="Close schedule review" onClose={()=>setOpen(false)}>
      {affected.map(job=><ReviewRow key={job.id} job={job} dates={dates}/>)}
    </DetailDialog>}
  </div>;
}

function ReviewRow({job,dates}:{job:ScheduledJob;dates:IssueDates}){
  const {state,revision,canEdit,commit,hasConflict,mutationLocked}=useWorkspace();
  const [date,setDate]=useState(job.date);
  const [initialRevision]=useState(revision);
  const [lineId,setLine]=useState<LineId>(job.lineId);
  const stale=revision!==initialRevision;
  const moving=date!==job.date||lineId!==job.lineId;
  const editable=canEdit&&isTransferableOrderBatch(job)&&!job.continuationPlan;
  const changes=issueChanges(job,dates);
  const preview=useMemo(()=>{
    try{return {job:editable&&moving?reviewPlacement(state,job,date,lineId,Date.now()).job:job};}
    catch(e){return {error:e instanceof Error?e.message:'Cannot place this batch.'};}
  },[date,lineId,job,state,editable,moving]);
  const links=getJobSourceAllocations(job);
  const earliest=links.map(a=>dates.get(a.sourceOrderId)||a.sourceSnapshot.deliveryDate||'').filter(Boolean).sort()[0];
  const risk=preview.job&&late(preview.job.plannedEnd,earliest);
  return <article className="review-batch">
    <h3>{job.lineId} · {productLabel(job)} · {job.mode==='bags'?job.bagCount+' Bags':job.quantityMt+' MT'} · {links.length} {links.length===1?'order':'orders'}</h3>
    <p>Scheduled {fullDateTime(job.plannedStart)} – {fullDateTime(job.plannedEnd)} MYT</p>
    {changes.map(c=><p key={c.doNo}><strong>{c.doNo}</strong> · {dateLabel(c.before,true)} → <strong>{dateLabel(c.after,true)}</strong>{late(job.plannedEnd,c.after)&&<strong className="issue-late"> · Finishes after Issue Date</strong>}</p>)}
    {editable ? <>
      {stale&&<p role="alert" className="issue-late">Planning has changed. Reopen this review before confirming.</p>}
      <div className="review-options">
        <label className="field">Planning date<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
        <label className="field">PM<select value={lineId} onChange={e=>setLine(e.target.value as LineId)}>{LINE_IDS.map(id=><option key={id}>{id}</option>)}</select></label>
        <button type="button" className="button primary" disabled={stale||mutationLocked||hasConflict||revision==null||!preview.job||!date} onClick={()=>{if(revision!=null)void commit({type:'data.reviewSchedule',jobId:job.id,date,lineId,revision},'Planning review saved.');}}>{moving?'Confirm move':'Keep current schedule'}</button>
      </div>
      {preview.error?<p className="issue-late" role="alert">{preview.error}</p>:preview.job&&<p>Expected finish {fullDateTime(preview.job.plannedEnd)} MYT · Earliest issue {dateLabel(earliest,true)}{risk&&<strong className="issue-late"> · Late</strong>}{lineId!==job.lineId&&' · Check destination bin'}</p>}
    </> : <p>{job.status==='running'?'Running · original time and PM retained.':'Read only'}</p>}
  </article>;
}
