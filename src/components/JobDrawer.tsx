import {Shortfall} from './OrderFollowUp';
import { BatchPurpose } from './BatchPurpose';
import { SourceOrderDetails } from '../pages/Data';
import { readJobProduction } from '../lib/inventoryApi';
import { getCompatiblePendingJobs, getJobSourceAllocations } from '../domain/jobSources';
import { ProductionOrderBreakdown } from './ProductionOrderBreakdown';
import { CombinePlanningDialog } from './CombinePlanningDialog';
import { SplitPlanningDialog } from './SplitPlanningDialog';
import './CombinedProduction.css';
import { productLabel } from '../lib/productLabel';
import { useEffect, useRef, useState } from 'react';
import { X, Clock3, Package, ArrowRight, Play, CheckCheck, Pencil, LockKeyhole, AlertTriangle, Check, Ban, MoveRight, CalendarDays, Save } from 'lucide-react';
import { useWorkspace } from '../lib/workspace';
import { getProductionResult } from '../domain/production-results';
import { LINE_IDS } from '../domain/types';
import type { LineId } from '../domain/types';
import { durationLabel, fullDateTime, numberLabel, productColor, toDateTimeInput, dateLabel, timeLabel } from '../lib/format';
import { StatusBadge } from './Shared';
import { ActualOutputForm,ActualOutputResult } from './ActualOutput';
import { ProductionStops } from './ProductionStops';
import { useCurrentTime } from '../lib/useCurrentTime';
import { InventoryReceiptForm } from './InventoryWorkspace';
import './JobDrawer.css';
import { MoveImpactDialog } from './MoveImpactDialog';
import { LiveProduction } from './LiveProduction';
import { ActualTimesDialog } from './ActualTimesDialog';

export function JobDrawer() {
  const {selectedJob:job,closeJob,openJob,editJob,state,board,commit,busy,storageWarning,storageMode,refresh,hasConflict,resolveConflict,mutationLocked,savedAt,canEdit}=useWorkspace();
  const [activeTab,setActiveTab]=useState<'orders'|'production'|'activity'>('orders');
  const tabScroll=useRef<Record<string,number>>({});
  const [detailOrderId,setDetailOrderId]=useState<string|null>(null);
  const orderReturn=useRef<{id:string;scroll:number}|null>(null);
  const [orderOutput,setOrderOutput]=useState<Record<string,number>|null>(null);
  const [received,setReceived]=useState<number|null|'error'>(null);
  const [receiptRetry,setReceiptRetry]=useState(0);
  useEffect(()=>{
    let active=true;
    setOrderOutput(null);
    setReceived(null);
    if(job?.inventoryItemId) readJobProduction(job.id).then(data=>{
      if(!active)return;
      setReceived(data.total);
      if(data.orderTotals)setOrderOutput(Object.fromEntries(data.orderTotals.filter(row=>row.sourceOrderId).map(row=>[row.sourceOrderId!,row.total])));
    }).catch(()=>{if(active)setReceived('error');});
    return()=>{active=false;};
  },[job?.id,savedAt,receiptRetry]);
  const [toLine,setToLine]=useState<LineId>('PM1');
  const [beforeId,setBeforeId]=useState('');
  const [showMove,setShowMove]=useState(false);
  const [reviewMove,setReviewMove]=useState(false);
  const [confirmCancel,setConfirmCancel]=useState(false);
  const [showIssue,setShowIssue]=useState(false);
  const [issueReason,setIssueReason]=useState('');
  const [showOutput,setShowOutput]=useState(false);
  const [outputValid,setOutputValid]=useState(false);
  const [showCombine,setShowCombine]=useState(false);
  const [showSplit,setShowSplit]=useState(false);
  const [showTimes,setShowTimes]=useState(false);
  const timesToggle=useRef<HTMLButtonElement>(null);
  const restoreTimesFocus=useRef(false);
  const outputToggle=useRef<HTMLButtonElement>(null);
  const receiptInput=useRef<HTMLInputElement>(null);
  const combineToggle=useRef<HTMLButtonElement>(null);
  const restoreCombineFocus=useRef(false);
  const drawerRef=useRef<HTMLElement>(null);
  const closeRef=useRef<HTMLButtonElement>(null);
  const previousFocus=useRef<HTMLElement|null>(null);
  const now=useCurrentTime(job?.status==='running');
  useEffect(()=>{
    if(!job)return;
    setDetailOrderId(null);orderReturn.current=null;setActiveTab(job.status==='running'||job.status==='completed'?'production':'orders');tabScroll.current={};
    setToLine(job.lineId);setBeforeId('');setShowMove(false);setReviewMove(false);setConfirmCancel(false);
    setShowIssue(false);setIssueReason('');setShowOutput(false);setShowCombine(false);setShowSplit(false);setShowTimes(false);
  },[job?.id]);
  useEffect(()=>{
    if(!job||showCombine||showSplit||showTimes||reviewMove||detailOrderId)return;
    if(orderReturn.current){
      const {id,scroll}=orderReturn.current;
      const body=drawerRef.current?.querySelector<HTMLElement>('.drawer-body');if(body)body.scrollTop=scroll;
      Array.from(drawerRef.current?.querySelectorAll<HTMLButtonElement>('[data-order-details]')??[]).find(button=>button.dataset.orderDetails===id)?.focus({preventScroll:true});
      orderReturn.current=null;
    }
    else if(restoreTimesFocus.current){timesToggle.current?.focus();restoreTimesFocus.current=false;}
    else if(restoreCombineFocus.current){combineToggle.current?.focus();restoreCombineFocus.current=false;}
    else {previousFocus.current=document.activeElement as HTMLElement;closeRef.current?.focus();}
    const originalOverflow=document.body.style.overflow;document.body.style.overflow='hidden';
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape')closeJob();
      if(event.key==='Tab'){
        const controls=Array.from(drawerRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, a[href], [tabindex="0"]')||[]).filter(element=>element.offsetParent!==null&&element.checkVisibility({visibilityProperty:true})&&element.tabIndex>=0&&!element.closest('[inert]'));
        const first=controls[0],last=controls[controls.length-1];
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
      }
    };
    window.addEventListener('keydown',key);
    return()=>{document.body.style.overflow=originalOverflow;window.removeEventListener('keydown',key);previousFocus.current?.focus();};
  },[job?.id,showCombine,showSplit,showTimes,reviewMove,detailOrderId]);
  if(!job)return null;
  const allocations=getJobSourceAllocations(job);
  const pending=job.status==='pending';
  const combineCount=storageMode==='database'?getCompatiblePendingJobs(state.jobs,job).filter(other=>other.id!==job.id).length:0;
  const movableJobs=board.lines.find(line=>line.lineId===toLine)?.jobs.filter(item=>item.id!==job.id&&item.date===job.date&&item.status==='pending')||[];
  async function start(){ if(await commit({type:'job.start',jobId:job!.id},'Actual start recorded. Production is running.'))changeTab('production'); }
  const changeTab=(tab:typeof activeTab)=>{
    const body=drawerRef.current?.querySelector<HTMLElement>('.drawer-body');
    if(body)tabScroll.current[activeTab]=body.scrollTop;
    setActiveTab(tab);
    requestAnimationFrame(()=>{const next=drawerRef.current?.querySelector<HTMLElement>('.drawer-body');if(next)next.scrollTop=tabScroll.current[tab]??0;});
  };
  const tabKey=(event:React.KeyboardEvent,index:number)=>{
    const tabs=['orders','production','activity'] as const;
    const target=event.key==='ArrowRight'?(index+1)%3:event.key==='ArrowLeft'?(index+2)%3:event.key==='Home'?0:event.key==='End'?2:null;
    if(target===null)return;event.preventDefault();changeTab(tabs[target]);drawerRef.current?.querySelector<HTMLButtonElement>(`#job-tab-${tabs[target]}`)?.focus();
  };
  const activity=state.events.filter(event=>event.jobId===job.id).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,50);
  const result=getProductionResult(job,now);
  const elapsed=result.elapsedMinutes;
  const missing=!state.jobs.some(item=>item.id===job.id);
  const outputFormId=`production-output-${job.id}`;
  const closeOutput=()=>{setShowOutput(false);requestAnimationFrame(()=>{const target=outputToggle.current; const panel=drawerRef.current?.querySelector<HTMLElement>('.short-review');if(panel)panel.focus();else if(target&&!target.disabled)target.focus();else closeRef.current?.focus();});};
  const reloadLatest=()=>{
    if(missing){resolveConflict();closeJob();return;}
    setToLine(job.lineId);setBeforeId('');setShowMove(false);setReviewMove(false);setConfirmCancel(false);
    setShowIssue(false);setIssueReason('');setShowOutput(false);resolveConflict();
  };
  if(detailOrderId)return <SourceOrderDetails key={detailOrderId} orderId={detailOrderId} onClose={()=>setDetailOrderId(null)}/>;
  if(canEdit&&showTimes)return <ActualTimesDialog job={job} onClose={()=>{restoreTimesFocus.current=true;setShowTimes(false);}}/>;
  if(canEdit&&showCombine)return <CombinePlanningDialog anchorJobId={job.id} onClose={()=>{restoreCombineFocus.current=true;setShowCombine(false);}} onSaved={id=>{setShowCombine(false);openJob(id);}}/>;
  if(canEdit&&showSplit)return <SplitPlanningDialog job={job} onClose={()=>setShowSplit(false)} onSaved={()=>{setShowSplit(false);closeJob();}}/>;
  if(canEdit&&reviewMove)return <MoveImpactDialog input={{jobId:job.id,toLineId:toLine,...(beforeId?{beforeJobId:beforeId}:{})}} onClose={()=>{setReviewMove(false);requestAnimationFrame(()=>drawerRef.current?.querySelector<HTMLButtonElement>('.drawer-move-form .button')?.focus());}} onSaved={()=>{setReviewMove(false);setShowMove(false);}}/>;
  return <div className="drawer-layer"><button className="drawer-scrim" aria-label="Close production details" disabled={mutationLocked} onClick={closeJob}/><aside className={'job-drawer'+(allocations.length ? ' has-order-allocations' : '')} ref={drawerRef} role="dialog" aria-modal="true" aria-labelledby="drawer-title">
    <div className="drawer-top"><span>PRODUCTION DETAILS</span><button ref={closeRef} className="icon-button" disabled={mutationLocked} onClick={closeJob} aria-label="Close production details"><X size={21}/></button></div>
    <div className="drawer-body">
      <div className="drawer-product"><span className="drawer-product-color" style={{background:productColor(productLabel(job))}}/><div><h2 id="drawer-title">{productLabel(job)}</h2><p className="drawer-material-code">{job.productCode}</p><p>{job.description||'Pellet production'}</p></div><span className="line-id">{job.lineId}</span></div>
      <BatchPurpose job={job}/>
      <div className="drawer-status-row"><StatusBadge status={job.status} issue={!!job.issue} paused={result.isPaused}/><span>{dateLabel(job.date,true)}</span></div>
      {storageWarning&&storageMode==='database'&&<div className="notice warning" role="alert">{storageWarning}<button className="text-link" disabled={busy} onClick={()=>void refresh()}>Retry connection</button></div>}
      {hasConflict&&(!showOutput||missing)&&<div className="notice warning" role="alert">{missing?'This task is no longer in the latest workspace. Its open details are preserved for review.':'The latest workspace changed while this task was open. Your entries are preserved.'} <button type="button" className="text-link" onClick={reloadLatest}>{missing?'Close details':'Reload latest task'}</button></div>}
      {job.issue&&<section className="issue-banner" aria-label="Reported production issue" inert={mutationLocked||hasConflict}><div><AlertTriangle size={19}/><strong>Production issue</strong><StatusBadge status={job.status} paused={result.isPaused}/></div><p>{job.issue.reason}</p><small>Reported {fullDateTime(job.issue.reportedAt)}</small>{canEdit&&<button className="button secondary full-width" onClick={()=>commit({type:'job.resolveIssue',jobId:job.id},'Issue resolved. Original production status retained.')}><Check size={15}/>Resolve issue</button>}</section>}
      {job.binNeedsReview&&<div className="bin-review-box" inert={mutationLocked||hasConflict}><AlertTriangle size={18}/><div><strong>Review the destination bin</strong><p>This task changed production line. Confirm that bin {job.bin||'—'} is suitable for {job.lineId}.</p>{canEdit&&<button className="text-link" onClick={()=>commit({type:'job.confirmBin',jobId:job.id},'Destination bin confirmed.')}><Check size={14}/>Confirm bin assignment</button>}</div></div>}
      <div className="drawer-run-summary"><div><span>Batch quantity</span><strong>{numberLabel(job.quantityMt,2)} MT</strong><small>{job.mode==='bags'?`${numberLabel(job.bagCount??0,0)} bags`:'Bulk'}</small></div><div><span>Planned time</span><strong>{timeLabel(job.plannedStart)} → {timeLabel(job.plannedEnd)}</strong><small>{durationLabel(job.durationMinutes)} production{job.overflow?' · carry-over':''}</small></div></div>
      {canEdit&&storageMode==='database'&&job.inventoryItemId&&allocations.length>0&&job.status==='completed'&&job.actualQuantityMt!=null&&job.actualQuantityMt<job.quantityMt-1e-8&&<Shortfall key={job.id+'-'+job.actualQuantityMt} job={job} onReview={setDetailOrderId}/>}
      <div className="drawer-tabs" role="tablist" aria-label="Production detail sections">{(['orders','production','activity'] as const).map((tab,index)=><button key={tab} type="button" id={`job-tab-${tab}`} role="tab" aria-selected={activeTab===tab} aria-controls={`job-panel-${tab}`} tabIndex={activeTab===tab?0:-1} disabled={mutationLocked||showOutput} onKeyDown={event=>tabKey(event,index)} onClick={()=>changeTab(tab)}>{tab==='orders'?'Orders':tab==='production'?'Production':'Activity'}{tab==='orders'&&allocations.length>0&&<span>{allocations.length}</span>}</button>)}</div>
      <section id="job-panel-orders" role="tabpanel" aria-labelledby="job-tab-orders" hidden={activeTab!=='orders'}>
      {allocations.length > 0 ? <ProductionOrderBreakdown key={job.id+'-'+allocations.length} job={job} orderOutput={orderOutput} combineCount={combineCount} combineRef={combineToggle} onCombine={()=>setShowCombine(true)} onOpenOrder={storageMode==='database'?id=>{orderReturn.current={id,scroll:drawerRef.current?.querySelector('.drawer-body')?.scrollTop??0};setDetailOrderId(id);}:undefined}/> : <div className="drawer-volume"><span>{numberLabel(job.quantityMt,2)}<small>MT</small></span><div><Package size={16}/>{job.mode==='bags'?numberLabel(job.bagCount||0,0)+' bags':'Bulk production'}</div></div>}
      {pending&&<div className="drawer-section">
        {canEdit&&<button className="button secondary" disabled={mutationLocked||hasConflict||!!job.continuationPlan||!job.plannedStart}
          onClick={()=>void commit({type:'job.positionLock',jobId:job.id,locked:!job.positionLocked},job.positionLocked?'Position unlocked.':'PM and scheduled time locked.')}>
          <LockKeyhole size={15}/>{job.positionLocked?'Unlock position':'Lock position'}</button>}
        {job.positionLocked&&<p className="field-help">Position locked · {job.lineId} and scheduled time are fixed. Unlock before moving, editing or cancelling.</p>}
      </div>}
      {canEdit&&pending&&!job.positionLocked&&<button className="button secondary drawer-split-action" disabled={mutationLocked||hasConflict} onClick={()=>setShowSplit(true)}>Split card / quantities</button>}
      {job.derivedFromJobId&&<p className="data-note">Split from an earlier production card. <button className="text-link" onClick={()=>openJob(job.derivedFromJobId!)}>View original card</button></p>}
      <div className="detail-grid"><Detail label="ORDER REFERENCE" value={allocations.length > 1 ? `${allocations.length} orders combined` : job.orderNo||'—'}/><Detail label="DESTINATION BIN" value={job.bin||'Not assigned'}/><Detail label="PRODUCTION RATE" value={numberLabel(job.rate)+' MT / hr'}/><Detail label="PRODUCTION TIME" value={durationLabel(job.durationMinutes)}/></div>
      <section className="drawer-section"><div className="drawer-section-title"><CalendarDays size={16}/><h3>Planned schedule</h3>{job.overflow&&<span className="pill amber">Carry-over</span>}</div>
        {job.plannedStart?<><div className="planned-time-range"><div><span>START</span><strong>{timeLabel(job.plannedStart)}</strong><small>{dateLabel(toDateTimeInput(job.plannedStart).slice(0,10),true)}</small></div><ArrowRight size={20}/><div><span>END</span><strong>{timeLabel(job.plannedEnd)}</strong><small>{dateLabel(toDateTimeInput(job.plannedEnd).slice(0,10),true)}</small></div></div><div className="schedule-breakdown"><span>Changeover before this task</span><strong>{durationLabel(job.changeoverMinutes,true)}</strong></div>{job.segments.filter(segment=>segment.kind==='production').length>1&&<p className="field-help">Production is split around unavailable time. All segments belong to this task.</p>}</>:<p className="subtle-empty">Add a quantity to calculate the planned time.</p>}
      </section>
      {job.remarks&&<section className="drawer-section"><h3>Remarks</h3><p className="drawer-remarks">{job.remarks}</p></section>}
      {canEdit&&pending&&!job.positionLocked&&<section className="drawer-section" inert={mutationLocked||hasConflict}><button className="drawer-move-toggle" onClick={()=>setShowMove(!showMove)} aria-expanded={showMove}><MoveRight size={16}/><span>Move to another line or position</span><ArrowRight size={15}/></button>{showMove&&<div className="drawer-move-form"><div className="field-grid"><label className="field">Line<select value={toLine} onChange={e=>{setToLine(e.target.value as LineId);setBeforeId('');}}>{LINE_IDS.map(line=><option key={line}>{line}</option>)}</select></label><label className="field">Position<select value={beforeId} onChange={e=>setBeforeId(e.target.value)}><option value="">After the last task</option>{movableJobs.map(item=><option value={item.id} key={item.id}>Before {productLabel(item)} · {numberLabel(item.quantityMt)} MT</option>)}</select></label></div><button className="button secondary full-width" disabled={busy} onClick={()=>setReviewMove(true)}>Apply move<ArrowRight size={15}/></button></div>}</section>}
      </section>
      <section id="job-panel-production" role="tabpanel" aria-labelledby="job-tab-production" hidden={activeTab!=='production'}>
      <section className="drawer-section" inert={missing&&hasConflict}><div className="drawer-section-title"><Clock3 size={16}/><h3>Actual production</h3><span className="muted small">MYT</span></div>
        {job.inventoryItemId && (job.status === 'running' || job.status === 'completed') && <LiveProduction jobId={job.id}/>}
        {pending?<p className="field-help">{canEdit?'Start production records the current time automatically. Use the action bar below.':'Production has not started.'}</p>:
        <><div className="actual-time-row"><span>Actual start</span><strong>{fullDateTime(job.actualStart)}</strong></div><div className="actual-time-row"><span>Actual end</span><strong>{fullDateTime(job.actualEnd)}</strong></div>{elapsed!==null&&<div className="actual-time-row"><span>Elapsed time</span><strong>{durationLabel(elapsed)}</strong></div>}
        {job.status==='completed'&&<><ActualOutputResult job={job}/><p className="field-help">Elapsed time includes any stops. It is separate from planned production time.</p></>}
        {canEdit&&(job.status==='running'||job.status==='completed')&&<button ref={timesToggle} type="button" className="text-link actual-times-action" disabled={mutationLocked||hasConflict||showOutput} onClick={()=>setShowTimes(true)}><Pencil size={15}/>Correct actual times</button>}
        {canEdit&&(job.status==='running'||job.status==='completed')&&showOutput&&<ActualOutputForm received={received} retry={()=>setReceiptRetry(n=>n+1)} key={job.id} job={job} completing={job.status==='running'} onCancel={closeOutput} onSaved={closeOutput} formId={outputFormId} onValidityChange={setOutputValid}/>}
        </>}
      </section>
      <ProductionStops key={job.id} job={job}/>
      <InventoryReceiptForm key={`stock-${job.id}`} job={job} quantityInputRef={receiptInput}/>
      {canEdit&&(job.status==='pending'||job.status==='running')&&!job.issue&&<section className="drawer-section issue-actions" inert={mutationLocked||hasConflict}><button className="text-link danger-text" onClick={()=>setShowIssue(!showIssue)} aria-expanded={showIssue}><AlertTriangle size={16}/>Report a problem</button>{showIssue&&<div className="issue-form"><label className="field">Problem details<textarea value={issueReason} onChange={event=>setIssueReason(event.target.value)} placeholder="Describe the problem for the team…" maxLength={1000}/><small>The card turns red until the problem is resolved or production is completed.</small></label><button className="button danger full-width" disabled={busy||!issueReason.trim()} onClick={async()=>{if(await commit({type:'job.reportIssue',jobId:job.id,reason:issueReason},'Problem recorded. The card is now marked red.')){setShowIssue(false);setIssueReason('');}}}><AlertTriangle size={16}/>Mark as issue</button></div>}</section>}

      </section>
      <section id="job-panel-activity" role="tabpanel" aria-labelledby="job-tab-activity" hidden={activeTab!=='activity'}>
        <h3 className="drawer-activity-heading">Card activity</h3><p className="field-help">Latest 50 loaded events for this card. Production receipts and recorded pauses remain in Production; full workspace activity is available in History.</p>
        {activity.length?<ol className="drawer-activity-list">{activity.map(event=><li key={event.id}><time>{fullDateTime(Date.parse(event.at))}</time><p>{event.message}</p>{!!event.changes?.length&&<details><summary>View changes</summary><dl>{event.changes.map((change,index)=><div key={index}><dt>{change.field}</dt><dd>{String(change.before??'Not recorded')} → {String(change.after??'Not recorded')}</dd></div>)}</dl></details>}</li>)}</ol>:<p className="subtle-empty">No activity for this card in the loaded workspace history.</p>}
      <div className="drawer-created">Created {fullDateTime(job.createdAt)}<br/>Last updated {fullDateTime(job.updatedAt)}</div>      </section>
    </div>
    <div className="drawer-footer drawer-execution-footer" role="group" aria-label="Production actions">
      {!canEdit?<span className="locked-note"><LockKeyhole size={14}/>View-only access · production changes require an administrator.</span>:showOutput&&(job.status==='running'||job.status==='completed')?<>
        <p className="drawer-action-caption">{job.status==='running'?'Enter the final total above, including production already received.':'Update actual output; recorded times stay unchanged.'}</p>
        <div className="drawer-primary-actions"><button className="button secondary" disabled={mutationLocked} onClick={closeOutput}>Cancel {job.status==='running'?'completion':'changes'}</button><button type="submit" form={outputFormId} className="button primary" disabled={!outputValid||mutationLocked||hasConflict}>{job.status==='running'?<CheckCheck size={16}/>:<Save size={16}/>} {busy?'Saving…':job.status==='running'?'Confirm done':'Save actual output'}</button></div>
      </>:<>
        {pending&&<div className="drawer-primary-actions"><button className="button primary" disabled={mutationLocked||hasConflict||!job.quantityMt||confirmCancel} onClick={start}><Play size={16}/>Start production</button></div>}
        {(job.status==='running'||job.status==='completed')&&<div className="drawer-primary-actions">{job.status==='running'&&job.inventoryItemId&&<button className="button secondary" disabled={mutationLocked||hasConflict} onClick={()=>{changeTab('production');requestAnimationFrame(()=>receiptInput.current?.focus());}}><Package size={16}/>Record quantity</button>}<button ref={outputToggle} className={'button '+(job.status==='running'?'primary':'secondary')} disabled={mutationLocked||hasConflict} onClick={()=>{changeTab('production');setOutputValid(false);setShowOutput(true);}} aria-expanded={false}><CheckCheck size={16}/>{job.status==='running'?'Mark as done':result.actualQuantityMt===null?'Record actual output':'Edit actual output'}</button></div>}
        {pending&&!job.positionLocked?<div className="drawer-secondary-actions"><button className="text-link" disabled={mutationLocked||hasConflict} onClick={()=>editJob(job.id)}><Pencil size={15}/>Edit details</button>{confirmCancel?<div className="cancel-confirm"><button className="button danger" disabled={mutationLocked||hasConflict} onClick={async()=>{if(await commit({type:'job.cancel',jobId:job.id},'Production task cancelled.'))closeJob();}}>Confirm cancel</button><button className="icon-button" disabled={mutationLocked} aria-label="Keep production task" onClick={()=>setConfirmCancel(false)}><X size={16}/></button></div>:<button className="text-link danger-text" disabled={mutationLocked||hasConflict} onClick={()=>setConfirmCancel(true)}><Ban size={14}/>Cancel task</button>}</div>:<span className="locked-note"><LockKeyhole size={14}/>The {job.status} task's plan is locked.</span>}
      </>}
    </div>
  </aside></div>;
}
function Detail({label,value}:{label:string;value:string}){return <div className="detail-item"><span>{label}</span><strong>{value}</strong></div>;}
