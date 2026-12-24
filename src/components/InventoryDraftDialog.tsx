import { getLinePreferenceTier } from '../domain/linePreferences';
import { ComparePlans } from './ComparePlans';
import { projectInventoryDraft } from '../domain/draftBulkAdjustment';
import { productLabel } from '../lib/productLabel';
import { useMemo, useState, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, CalendarRange, Trash2, ArrowLeft, ArrowRight, CheckCircle2 } from 'lucide-react';
import type { InventoryDraftJob, InventoryDraftPreview, InventoryPlanningDemandRow } from '../domain/inventoryTypes';
import { LINE_IDS, type LineId } from '../domain/types';
import { getWorkingHoursForDate, getShiftWindow } from '../domain/engine';
import { usePlanningDraft } from '../lib/usePlanningDraft';
import {draftPlanningFloor} from '../domain/draftTiming';
import { useWorkspace } from '../lib/workspace';
import { localDate, numberLabel, fullDateTime, dateLabel } from '../lib/format';
import { useModal } from './useModal';
import { DraftCapacityMatrix } from './DraftCapacityMatrix';
import { DraftBulkAdjustmentPanel } from './DraftBulkAdjustmentPanel';
import { InventoryOrderPicker } from './InventoryOrderPicker';
import { DateInput } from './DateInput';
import './ProductionEditor.css';
import './InventoryWorkspace.css';
import './InventoryDraftDialog.css';
import { draftReviewOrders } from '../domain/draftOrderReview';
import { DraftOrderReviewNotice } from './DraftOrderReviewNotice';
import { summarizeDraftProduction } from '../domain/draftProductionSummary';
import { DraftProductionSummary } from './DraftProductionSummary';

export function AutoPlanningButton() {
  const { storageMode, mutationLocked, canEdit } = useWorkspace();
  const [open, setOpen] = useState(false);
  return <>{canEdit&&<><button className="button secondary" disabled={storageMode !== 'database' || mutationLocked} onClick={() => setOpen(true)}><CalendarRange size={16}/>Generate planning</button>{open && createPortal(<InventoryDraftDialog onClose={() => setOpen(false)}/>,document.body)}</>}</>;
}
export function InventoryDraftDialog({ onClose,initialOrders }: { onClose: () => void;initialOrders?:import('../domain/inventoryTypes').InventoryOrderProgress[] }) {
  const { state, mutationLocked, hasConflict, toast, refresh, navigate } = useWorkspace();
  const draft = usePlanningDraft(onClose,initialOrders);
  const excluded=useRef(new Set<string>());
  function changeIssueDates(dates:string[]){
    const ids=draft.ui.sourceOrderIds;
    if(!ids){draft.changeUi({issueDates:dates});return;}
    const selected=new Set(ids);
    const previous=new Set(draft.ui.issueDates);
    const wanted=new Set(dates);
    const next:string[]=[];
    for(const row of draft.eligibleOrders){
      if(!row.planningEligible)continue;
      if(previous.has(row.dueDate)){
        if(selected.has(row.sourceOrderId))excluded.current.delete(row.sourceOrderId);
        else excluded.current.add(row.sourceOrderId);
      }
      if(wanted.has(row.dueDate)&&!excluded.current.has(row.sourceOrderId))next.push(row.sourceOrderId);
    }
    draft.changeUi({issueDates:dates,sourceOrderIds:next});
  }
  const { ui: { from, to, issueDates, sourceOrderIds, planningMode, includeStockReplenishment, combineSameProduct }, preview, jobs, setJobs, error, busy } = draft;
  const [step, setStep] = useState<1 | 2 | 3>(draft.pending ? 3 : 1);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { setStep(draft.pending ? 3 : preview ? 2 : 1); }, [preview, draft.pending]);
  useEffect(() => { body.current?.scrollTo({ top: 0 }); stepHeading.current?.focus({ preventScroll: true }); }, [step,draft.comparison]);
  const carryovers = preview?.carryovers ?? [];
  const carryoverBacklog = preview?.carryoverBacklog ?? [];
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [lineFilter, setLineFilter] = useState<LineId | ''>('');
  const [dateFilter, setDateFilter] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [selectionStatus, setSelectionStatus] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [allocationId, setAllocationId] = useState<string | null>(null);
  const allocationJob = jobs.find(job => job.draftId === allocationId);
  const allocationTrigger = useRef<HTMLButtonElement | null>(null);
  const allocationScroll = useRef(0);
  const allocationReturnPending = useRef(false);
  const closeAllocations = () => {
    allocationReturnPending.current = true;
    setAllocationId(null);
  };
  useLayoutEffect(() => {
    if (allocationJob) {
      body.current?.scrollTo({ top: 0 });
      stepHeading.current?.focus({ preventScroll: true });
    } else if (allocationReturnPending.current) {
      allocationReturnPending.current = false;
      if (body.current) body.current.scrollTop = allocationScroll.current;
      allocationTrigger.current?.focus({ preventScroll: true });
    }
  }, [allocationId]);
  const comparing = step === 1 && !!draft.comparison;
  const generationLocked = busy || mutationLocked || !!draft.pending || draft.crossTab;
  const generationUnavailable = generationLocked || draft.eligibleOrdersLoading || !!draft.eligibleOrdersError || draft.eligibleOrdersStale || draft.criteriaMigrationRequired;
  const editingLocked = generationLocked || hasConflict || draft.stale;
  const filteredJobs = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return jobs.filter(job => {
      if (lineFilter && job.lineId !== lineFilter) return false;
      if (dateFilter && job.date !== dateFilter) return false;
      if (!query) return true;
      const allocationReferences = (job.sourceAllocations ?? []).flatMap(allocation => {
        const demand = preview?.demand.find(row => row.sourceOrderId === allocation.sourceOrderId);
        return [allocation.sourceOrderId, demand?.orderNo ?? '', demand?.materialCode ?? '', demand?.description ?? ''];
      });
      return [job.materialCode, job.description, job.orderNo, job.sourceOrderId ?? '', ...allocationReferences].some(value => value.toLocaleLowerCase().includes(query));
    });
  }, [jobs, lineFilter, dateFilter, search, preview]);
  const pageJobs = filteredJobs.slice((page - 1) * 50, page * 50);
  const selectedMt = jobs.filter(job => selectedIds.has(job.draftId)).reduce((sum, job) => sum + (job.unit === 'Bags' ? job.quantity * job.bagWeightKg! / 1000 : job.quantity), 0);
  useEffect(() => setPage(previous => Math.min(previous, Math.max(1, Math.ceil(filteredJobs.length / 50)))), [filteredJobs.length]);
  useEffect(() => {
    const available = new Set(jobs.map(job => job.draftId));
    setSelectedIds(previous => {
      const next = new Set([...previous].filter(id => available.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [jobs]);
  const resetTransient = () => { setAllocationId(null); setSearch(''); setLineFilter(''); setDateFilter(''); setSelectedIds(new Set()); setSelectionStatus(''); setBulkOpen(false); setPage(1); };
  const changeFilter = (change: () => void) => { change(); setPage(1); setBulkOpen(false); if (selectedIds.size) { setSelectedIds(new Set()); setSelectionStatus('Selection cleared because the card filters changed.'); } };
  const dialog = useModal(draft.close,true);
  const calculated = useMemo(() => {
    if (!preview) return null;
    try {
      const { byId, utilization, invalid, state: projectedState } = projectInventoryDraft(state, preview, jobs);
      const demandProgress=preview.demand.map(d=>{const matched=jobs.filter(j=>j.itemId===d.itemId&&(j.sourceOrderId===d.sourceOrderId||!!d.sourceOrderId&&j.sourceAllocations?.some(a=>a.sourceOrderId===d.sourceOrderId))&&j.productionPurpose===d.purpose);const quantity=matched.reduce((sum,j)=>sum+(d.sourceOrderId&&j.sourceAllocations?.length?j.sourceAllocations.filter(a=>a.sourceOrderId===d.sourceOrderId).reduce((n,a)=>n+a.plannedQuantity,0):j.quantity),0);const remaining=Math.max(0,Math.round(((d.sourceAllocationQuantity ?? d.quantity)-quantity)*1000)/1000);const finish=Math.max(0,...matched.map(j=>byId.get(j.draftId)?.plannedEnd??0));const plannedDate=finish?new Date(finish+8*3600000).toISOString().slice(0,10):null;return{d,remaining,plannedDate};});
      const stockExtra = new Map<string,{d:InventoryPlanningDemandRow;target:number}>();
      const bucket = (value:{itemId:string;medication:string;fmrOmed:string}) => JSON.stringify([value.itemId,value.medication.trim().toLowerCase(),value.fmrOmed.trim().toLowerCase()]);
      for (const d of preview.demand) {
        const extra = d.sourceOrderId ? Math.max(0,d.quantity-(d.sourceAllocationQuantity??d.quantity)) : 0;
        if (!extra) continue;
        const key=bucket(d), old=stockExtra.get(key);
        stockExtra.set(key,{d:old?.d??d,target:(old?.target??0)+extra});
      }
      const extraProgress=[...stockExtra.entries()].map(([key,{d,target}])=>{
        const matched=jobs.filter(j=>bucket(j)===key&&j.productionPurpose==='mto');
        const planned=matched.reduce((sum,j)=>sum+Math.max(0,j.quantity-(j.sourceAllocations?.reduce((n,a)=>n+a.plannedQuantity,0)??(j.sourceOrderId?j.quantity:0))),0);
        const remaining=Math.max(0,Math.round((target-planned)*1000)/1000);
        const finish=Math.max(0,...matched.map(j=>byId.get(j.draftId)?.plannedEnd??0));
        return {d:{...d,key:'extra-'+key,sourceOrderId:null,orderNo:'Extra for stock',quantity:target,sourceAllocationQuantity:0},remaining,plannedDate:finish?new Date(finish+8*3600000).toISOString().slice(0,10):null};
      });
      const progress=[...demandProgress,...extraProgress];
      const backlog=progress.filter(row=>row.remaining>0).map(row=>({...row.d,quantity:row.remaining}));
      const late=progress.filter(row=>row.remaining>0||row.plannedDate&&row.plannedDate>row.d.dueDate);
      return { byId, utilization, invalid, backlog, late, projectedState };
    } catch { return null; }
  }, [state, jobs, preview]);
  const capacityDates=useMemo(()=>calculated?.utilization.map(row=>row.date)??[],[calculated]);
  const proposalCount = jobs.length + carryovers.length;
  const unplannedCount = (calculated?.backlog.length ?? preview?.backlog.length ?? 0) + carryoverBacklog.length;
  const warningCount = calculated?.late.length ?? preview?.late.length ?? 0;
  const canConfirm = !!preview && proposalCount > 0 && !editingLocked && !!calculated && !calculated.invalid && !jobs.some(j => j.quantity <= 0 || j.sourceAllocations?.some(a => a.plannedQuantity <= 0));
  const steps = ['Choose orders', 'Adjust draft', 'Confirm planning'];
  const reviewOrders = draftReviewOrders(draft.eligibleOrders, issueDates);
  const productionSummary = preview && calculated ? summarizeDraftProduction(preview, jobs, calculated.byId) : null;
  const reviewExcludedOrders = () => {
    if (generationLocked || (preview && !draft.saveLocal())) return;
    draft.close();
    navigate('data');
  };
  const update = (id: string, patch: Partial<InventoryDraftJob>) => setJobs(rows => rows.map(j => j.draftId === id ? { ...j, ...patch, ...(patch.quantity !== undefined && j.sourceAllocations?.length === 1 ? {sourceAllocations: [{...j.sourceAllocations[0], plannedQuantity: Math.min(j.sourceAllocations[0].plannedQuantity, patch.quantity)}]} : {}) } : j));
  const updateAllocation = (id: string, sourceOrderId: string, quantity: number) => setJobs(rows => rows.map(j => {
    if (j.draftId !== id) return j;
    const extra = Math.max(0, j.quantity - j.sourceAllocations!.reduce((n,a)=>n+a.plannedQuantity,0));
    const sourceAllocations = j.sourceAllocations!.map(a => a.sourceOrderId === sourceOrderId ? {...a, plannedQuantity:quantity} : a);
    return {...j, sourceAllocations, quantity: Math.round((extra+sourceAllocations.reduce((n,a)=>n+a.plannedQuantity,0))*1000)/1000};
  }));
  return <div className="editor-layer"><button className="editor-scrim" aria-label="Close planning draft" disabled={mutationLocked || busy} onClick={draft.close}/><section ref={dialog} tabIndex={-1} className="production-editor import-dialog" role="dialog" aria-modal="true" aria-labelledby="draft-title"><header className="editor-header"><div><h2 id="draft-title">Generate planning draft</h2><p>Continue unfinished work, plan accepted future orders, then replenish safety stock.</p></div><button className="icon-button" aria-label="Close planning draft" disabled={mutationLocked || busy} onClick={draft.close}><X/></button></header><nav className="draft-stepper" aria-label="Planning steps"><ol>{steps.map((label, index) => <li key={label}><button type="button" aria-label={label} aria-current={step === index + 1 ? 'step' : undefined} disabled={comparing || generationLocked || !!allocationJob || (index > 0 && !preview)} onClick={() => setStep((index + 1) as 1 | 2 | 3)}><span>{index + 1}</span><strong>{label}</strong></button></li>)}</ol></nav><div className="editor-body" ref={body}>
    <h3 ref={stepHeading} tabIndex={-1} className="draft-step-title">{comparing ? 'Compare plans' : allocationJob ? 'Edit order allocations' : steps[step - 1]}</h3>
    {!comparing && !allocationJob && !draft.eligibleOrdersLoading && !draft.eligibleOrdersStale && !draft.eligibleOrdersError && <DraftOrderReviewNotice orders={reviewOrders} disabled={generationLocked} onReview={reviewExcludedOrders}/>}
    {!allocationJob && step !== 1 && productionSummary && <DraftProductionSummary summary={productionSummary}/>}
    {allocationJob && preview && <DraftAllocationEditor job={allocationJob} preview={preview} disabled={editingLocked} onAllocation={updateAllocation} onExtra={quantity => update(allocationJob.draftId, {quantity})}/>}
    {initialOrders&&draft.pending&&<p className="notice warning">Resolve the earlier pending save first. Your new selection has not been applied.</p>}
    <div hidden={!!allocationJob}>
    {comparing && draft.comparison && <ComparePlans plans={draft.comparison} orders={draft.eligibleOrders} disabled={generationUnavailable} choose={plan=>{resetTransient();void draft.generate(plan);}}/>}
    <section hidden={step !== 1 || comparing} aria-label="Choose planning orders">
    <fieldset className="draft-fields" disabled={generationLocked}><div className="inventory-toolbar"><label className="field">Plan from<DateInput aria-label="Plan from" min={localDate()} value={from} onChange={e => draft.changeUi({from:e.target.value})}/></label><label className="field">Plan through<DateInput aria-label="Plan through" min={from} value={to} onChange={e => draft.changeUi({to:e.target.value})}/></label></div>
    <InventoryOrderPicker orders={draft.eligibleOrders} issueDates={issueDates} sourceOrderIds={sourceOrderIds} disabled={generationLocked} loading={draft.eligibleOrdersLoading} stale={draft.eligibleOrdersStale} error={draft.eligibleOrdersError} onIssueDatesChange={changeIssueDates} onSourceOrderIdsChange={ids => {if(!ids)excluded.current.clear();draft.changeUi({sourceOrderIds:ids});}} onRefresh={() => void draft.refreshEligibleOrders()}/>
    {draft.criteriaMigrationRequired && <p className="notice warning" role="alert">This saved draft used the older due-date cutoff. Its concrete cards remain safe to review and confirm, but choose Goods Issue Dates, or explicitly choose None, before regeneration.</p>}
    <div className="draft-planning-options"><fieldset><legend>Planning mode</legend><label><input type="radio" name="planning-mode" value="orders-first" checked={planningMode==='orders-first'} onChange={() => draft.changeUi({planningMode:'orders-first'})}/><span><strong>Orders first</strong><small>Finish selected orders earlier. Keep batches whole unless splitting saves at least 30 minutes; favour preferred PMs when finish times are close.</small></span></label><label><input type="radio" name="planning-mode" value="preference" checked={planningMode==='preference'} onChange={() => draft.changeUi({planningMode:'preference'})}/><span><strong>Preference first</strong><small>Keep preferred PM assignments unless capacity requires a diversion.</small></span></label><label><input type="radio" name="planning-mode" value="balanced" checked={planningMode==='balanced'} onChange={() => draft.changeUi({planningMode:'balanced'})}/><span><strong>Balance capacity</strong><small>Prefer the earliest finish across PMs, with the preferred PM as a soft preference.</small></span></label></fieldset>
      <div><label className="draft-combine-option"><input type="checkbox" checked={includeStockReplenishment} onChange={e => draft.changeUi({includeStockReplenishment:e.target.checked})}/>Include stock replenishment</label><label className="draft-combine-option"><input type="checkbox" checked={combineSameProduct} onChange={e => draft.changeUi({combineSameProduct:e.target.checked})}/>Combine same-product orders with the same Goods Issue Date</label></div></div>
    <p className="data-note">Only selected Goods Issue Dates enter new order demand. Work in progress and unfinished carryovers are derived separately. Selected eligible orders receive capacity before optional stock replenishment; stock can run in parallel on unused PM capacity. Existing confirmed cards stay unchanged. Import order, changeovers, working hours and unavailable periods are respected; shortages remain unplanned.</p></fieldset></section>
    <p className="data-note draft-local-help" hidden={step !== 1 || comparing}>Your last planning mode, stock and combining options are remembered here. Dates and orders are selected afresh. Only Confirm saves production planning for everyone.</p>
    {!comparing && draft.stored && !draft.pending && <div className="notice draft-saved-notice"><span>Browser draft saved {fullDateTime(Date.parse(draft.stored.savedAt))} · {draft.stored.jobs.length} cards</span><button className="button secondary" disabled={busy || mutationLocked} onClick={() => {draft.resume();resetTransient();}}>Resume saved draft</button><button className="text-link danger-text" disabled={busy || mutationLocked || draft.crossTab} onClick={() => {draft.discard();resetTransient();}}>Discard saved draft</button></div>}
    {draft.invalidSaved && <p className="notice warning">The saved browser draft could not be read. <button className="text-link" disabled={busy || mutationLocked || draft.crossTab} onClick={() => {draft.discard();resetTransient();}}>Discard unreadable browser draft</button></p>}
    {draft.localStatus && <p className="notice" role="status">{draft.localStatus}</p>}
    {draft.crossTab && <p className="notice warning" role="alert">The saved draft changed in another tab. Editing is paused. <button className="text-link" disabled={busy || mutationLocked} onClick={() => {draft.resume();resetTransient();}}>Load latest browser draft</button></p>}
    {draft.pending && <p className="notice warning" role="alert">The previous save needs confirmation. Check it using its original request ID before editing or creating another batch.</p>}
    {(hasConflict || draft.stale) && !draft.pending && <p className="notice warning" role="alert">{draft.datePassed ? 'A planning date has passed' : draft.startPassed ? 'The first proposed start has passed' : 'The workspace changed'}; your draft is preserved. Refresh, then regenerate using current orders, inventory and capacity. <button className="text-link" disabled={busy || mutationLocked} onClick={() => void refresh()}>Refresh workspace</button></p>}
    {preview && draft.confirmationDeadline !== null && !draft.startPassed && !draft.pending && <p className="notice" role="status">Confirm before {fullDateTime(draft.confirmationDeadline)}. After this time, regenerate using the remaining capacity.</p>}
    {preview && <section hidden={step !== 2} aria-label="Adjust proposed planning"><fieldset className="draft-fields" disabled={editingLocked}><p className="draft-status-line">{jobs.length} new cards / {carryovers.length} carryovers · {(calculated?.backlog.length??preview.backlog.length) + carryoverBacklog.length} demand rows unplanned · {calculated?.late.length??preview.late.length} late / capacity warnings</p>
      {calculated&&<DraftCapacityMatrix before={state} after={calculated.projectedState} dates={capacityDates}/>}
      {carryovers.length > 0 && <section aria-label="Unfinished production proposals"><h3>Unfinished production - {carryovers.length}</h3><p className="data-note">Original card IDs, order allocations and actual records are retained. A continuation keeps its original PM and reserves only the remaining production.</p><div className="table-scroll draft-edit-table"><table><thead><tr><th>TYPE / ORIGINAL CARD</th><th>PRODUCT / ORDERS</th><th>REMAINING</th><th>PROPOSED DATE / PM</th><th>CAPACITY</th></tr></thead><tbody>{carryovers.map(row => { const original = state.jobs.find(job => job.id === row.jobId); return <tr key={row.jobId}><td><strong>{row.kind === 'continuation' ? 'Continue' : 'Carry over'}</strong><small>{row.jobId}</small><small>From {dateLabel(row.originalDate, true)} / {row.originalLineId}</small></td><td><strong>{original ? productLabel(original) : row.jobId}</strong><small>{original?.orderNo}</small></td><td><strong>{numberLabel(row.remainingQuantity,row.unit === 'Bags' ? 0 : 3)} {row.unit}</strong></td><td>{dateLabel(row.date, true)}<small>{row.lineId}</small></td><td>{row.segments.length ? fullDateTime(Math.max(...row.segments.map(segment => segment.end))) : 'No capacity reserved'}</td></tr>; })}</tbody></table></div></section>}
      {carryoverBacklog.length > 0 && <div className="notice warning"><strong>Unfinished work still awaiting capacity</strong>{carryoverBacklog.map(row => <p key={row.jobId}>{row.kind === 'continuation' ? 'Continue' : 'Carry over'} - {state.jobs.find(job => job.id === row.jobId)?.orderNo || row.jobId} - {numberLabel(row.remainingQuantity,row.unit === 'Bags' ? 0 : 3)} {row.unit}. The original card is retained.</p>)}</div>}
      {jobs.length > 0 && <section className="draft-new-cards" aria-label="New production cards">
        <h3>New production cards - {jobs.length}</h3>
        <div className="draft-card-filters">
          <label className="field">Search new cards<input data-testid="draft-card-search" type="search" value={search} placeholder="Product, description, material or DO" onChange={event => changeFilter(() => setSearch(event.target.value))}/></label>
          <label className="field">Filter by PM<select data-testid="draft-card-line-filter" value={lineFilter} onChange={event => changeFilter(() => setLineFilter(event.target.value as LineId | ''))}><option value="">All PMs</option>{LINE_IDS.map(line => <option key={line}>{line}</option>)}</select></label>
          <label className="field">Filter by date<select data-testid="draft-card-date-filter" value={dateFilter} onChange={event => changeFilter(() => setDateFilter(event.target.value))}><option value="">All dates</option>{[...new Set([...jobs.map(job => job.date), ...(dateFilter ? [dateFilter] : [])])].sort().map(date => <option key={date} value={date}>{dateLabel(date, true)}</option>)}</select></label>
        </div>
        <div className="draft-selection-bar">
          <label><input type="checkbox" aria-label="Select this page" checked={pageJobs.length > 0 && pageJobs.every(job => selectedIds.has(job.draftId))} onChange={event => {setSelectionStatus('');setSelectedIds(previous => { const next = new Set(previous); pageJobs.forEach(job => event.target.checked ? next.add(job.draftId) : next.delete(job.draftId)); return next; });}}/> Select this page</label>
          <span data-testid="draft-selection-summary">{filteredJobs.length} filtered · {selectedIds.size} selected · {numberLabel(selectedMt, 3)} MT</span>
          <button type="button" className="text-link" disabled={!selectedIds.size} onClick={() => {setSelectedIds(new Set());setBulkOpen(false);setSelectionStatus('Selection cleared.');}}>Clear selection</button>
          <button type="button" className="button secondary" disabled={!selectedIds.size || editingLocked} onClick={() => setBulkOpen(true)}>Bulk adjust selected</button>
        </div>
        {selectionStatus && <p className="data-note" role="status">{selectionStatus}</p>}
        {bulkOpen && <DraftBulkAdjustmentPanel state={state} preview={preview} jobs={jobs} selectedIds={selectedIds} fromDate={from} toDate={to} disabled={editingLocked} onCancel={() => setBulkOpen(false)} onApply={candidate => {setJobs(candidate);setSelectedIds(new Set());setBulkOpen(false);setSelectionStatus('Bulk adjustment applied to this draft. Review before confirming.');}}/>}
        <div className="table-scroll draft-edit-table" data-testid="draft-new-card-table"><table><thead><tr><th>SELECT</th><th>PRODUCTION BATCH / ORDERS</th><th>DATE</th><th>LINE</th><th>QUANTITY</th><th>ESTIMATED FINISH</th><th/></tr></thead><tbody>{pageJobs.map(j => <tr key={j.draftId}><td><input type="checkbox" aria-label={`Select draft card ${j.draftId}`} checked={selectedIds.has(j.draftId)} onChange={event => {setSelectionStatus('');setSelectedIds(previous => {const next=new Set(previous);event.target.checked?next.add(j.draftId):next.delete(j.draftId);return next;});}}/></td><td><strong>{productLabel(j)}</strong><DraftAssignmentExplanation preview={preview} job={j} fallback={state.settings.linePreferences?.enabled === false ? 'Line preferences off' : getLinePreferenceTier(state.settings,j,j.lineId) === 0 ? 'Preferred PM' : 'Capacity diversion'}/><small>{j.productionPurpose.toUpperCase()} · {j.sourceAllocations?.length || (j.sourceOrderId ? 1 : 0)} orders</small><small className="draft-order-refs" title={j.orderNo}>{j.orderNo}</small><small>{j.medication || 'Standard'} / {j.fmrOmed || '—'}</small>{j.sourceAllocations && j.sourceAllocations.length > 0 && <button type="button" className="text-link draft-edit-orders" aria-label={`Edit orders ${j.draftId}`} onClick={event => {allocationTrigger.current = event.currentTarget; allocationScroll.current = body.current?.scrollTop ?? 0; setAllocationId(j.draftId);}}>Edit {j.sourceAllocations.length === 1 ? 'order' : `${j.sourceAllocations.length} orders`}</button>}</td><td><DateInput min={from} max={to} aria-label={`Date ${j.draftId}`} value={j.date} onChange={e => e.target.value && update(j.draftId, { date: e.target.value, notBefore: new Date(Math.max(getShiftWindow(getWorkingHoursForDate(state.settings,e.target.value,j.lineId),e.target.value).start, Date.parse(draftPlanningFloor(new Date().toISOString())))).toISOString() })}/></td><td><select aria-label={`Line ${j.draftId}`} value={j.lineId} onChange={e => update(j.draftId, { lineId: e.target.value as LineId, notBefore: new Date(Math.max(getShiftWindow(getWorkingHoursForDate(state.settings,j.date,e.target.value as LineId),j.date).start, Date.parse(draftPlanningFloor(new Date().toISOString())))).toISOString() })}>{LINE_IDS.map(l => <option key={l}>{l}</option>)}</select></td><td><input aria-label={`Quantity ${j.draftId}`} readOnly={(j.sourceAllocations?.length ?? 0) > 1} title={(j.sourceAllocations?.length ?? 0) > 1 ? 'Edit individual order allocations to change this total' : undefined} type="number" min={j.unit === 'Bags' ? 1 : .001} step={j.unit === 'Bags' ? 1 : .001} value={j.quantity} onChange={e => update(j.draftId, { quantity: +e.target.value })}/><small>{j.unit} · {numberLabel(j.unit === 'Bags' ? j.quantity * j.bagWeightKg! / 1000 : j.quantity, 3)} MT</small></td><td>{fullDateTime(calculated?.byId.get(j.draftId)?.plannedEnd ?? null)}</td><td><button className="icon-button danger-text" aria-label={`Remove ${j.draftId}`} onClick={() => setJobs(rows => rows.filter(row => row.draftId !== j.draftId))}><Trash2 size={16}/></button></td></tr>)}{pageJobs.length === 0 && <tr><td colSpan={7} className="data-empty">No new cards match these filters.</td></tr>}</tbody></table></div>
        <div className="data-pagination"><span>{filteredJobs.length ? (page - 1) * 50 + 1 : 0}–{Math.min(page * 50, filteredJobs.length)} of {filteredJobs.length}</span><div><button className="button secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button><button className="button secondary" disabled={page * 50 >= filteredJobs.length} onClick={() => setPage(p => p + 1)}>Next</button></div></div>
      </section>}
      {(calculated?.backlog.length??preview.backlog.length) > 0 && <details className="draft-backlog"><summary>Unscheduled demand · {(calculated?.backlog??preview.backlog).length}</summary>{(calculated?.backlog??preview.backlog).map(d => <DraftBacklogExplanation key={d.key} preview={preview} demand={d}/>)}</details>}
      {calculated?.invalid && <p className="notice warning">An edited card extends beyond its day. Reduce its quantity or assign another day before saving.</p>}
      {!jobs.length && !carryovers.length && <p className="data-empty">No cards to save. Stock and existing plans may cover demand, or no capacity is available in this range.</p>}
    </fieldset></section>}
    {preview && step === 3 && <section className="draft-confirmation" aria-label="Planning confirmation summary">
      <p>Review the complete draft. Confirming saves all proposals together.</p>
      <dl className="draft-review-facts"><div><dt>Planning dates</dt><dd>{dateLabel(from, true)} - {dateLabel(to, true)}</dd></div><div><dt>Goods Issue Dates</dt><dd>{issueDates.length ? issueDates.map(date => dateLabel(date, true)).join(' / ') : 'No new order dates selected'}</dd></div><div><dt>New production cards</dt><dd>{jobs.length}</dd></div><div><dt>Unfinished work proposals</dt><dd>{carryovers.length}</dd></div></dl>
      {calculated&&<DraftCapacityMatrix before={state} after={calculated.projectedState} dates={capacityDates}/>}
      {(unplannedCount > 0 || warningCount > 0) && <div className="notice warning"><strong>{unplannedCount} demand rows unplanned / {warningCount} late / capacity warnings</strong><p>Unplanned demand stays outside this confirmed plan. Review the details before continuing.</p><button type="button" className="text-link" onClick={() => setStep(2)}>Review draft warnings</button></div>}
      {calculated?.invalid && <p className="notice warning">A card extends beyond its day. Return to adjustments to fix its quantity or date.</p>}
      {!proposalCount && <p className="data-empty">There are no proposals to confirm. Return to orders to generate another draft.</p>}
      <p className="draft-confirmation-note"><CheckCircle2 size={17}/>Existing production and inventory rules still apply. Nothing is saved until you confirm.</p>
    </section>}{(error || toast?.error) && <p className="data-error" role="alert">{error || toast?.message}</p>}
  </div></div><footer className="editor-footer draft-wizard-footer"><button className="button secondary" disabled={mutationLocked || busy} onClick={draft.close}>Cancel</button>
    {allocationJob ? <><div className="toolbar-spacer"/><button type="button" className="button primary" onClick={closeAllocations}><ArrowLeft size={15}/>Back to draft</button></> : <>
    {step > 1 && !draft.pending && <button className="button secondary draft-back" disabled={generationLocked} onClick={() => setStep(step === 3 ? 2 : 1)}><ArrowLeft size={15}/>{step === 3 ? 'Back to adjustments' : 'Back to orders'}</button>}
    <div className="toolbar-spacer"/>
    {step===1 && !comparing && <button className="button secondary" disabled={generationUnavailable || !from || !to || to<from} onClick={()=>void draft.generate('compare')}>Compare plans</button>}
    {preview && !comparing && !draft.pending && <button className="button secondary" disabled={editingLocked} onClick={draft.saveLocal}>Save draft to this browser</button>}
    {draft.pending ? <button className="button primary" disabled={busy || mutationLocked || draft.crossTab} onClick={() => void draft.submit()}>{busy ? 'Checking...' : 'Check previous save'}</button>
      : comparing ? <button className="button secondary" disabled={busy} onClick={draft.closeComparison}>Back to orders</button>
      : step === 1 ? <button className="button primary" disabled={generationUnavailable || !from || !to || to < from} onClick={() => {resetTransient(); void draft.generate();}}>{busy ? 'Calculating...' : preview ? 'Regenerate draft' : 'Generate draft'}<ArrowRight size={15}/></button>
      : step === 2 ? <button className="button primary" disabled={!canConfirm} onClick={() => setStep(3)}>Review planning<ArrowRight size={15}/></button>
      : <button className="button primary" disabled={!canConfirm} onClick={() => void draft.submit()}>{busy ? 'Saving...' : `Confirm ${proposalCount} proposals`}</button>}
    </>}</footer></section></div>;
}

function DraftAssignmentExplanation({ preview, job, fallback }: { preview: InventoryDraftPreview; job: InventoryDraftJob; fallback: string }) {
  const explanation = preview.jobExplanations?.find(row => row.draftId === job.draftId);
  if (!explanation) return <small>New - {fallback}</small>;
  const edited = explanation.generatedDate !== job.date || explanation.generatedLineId !== job.lineId || Math.abs(explanation.generatedQuantity - job.quantity) > 1e-7 || explanation.generatedNotBefore !== job.notBefore;
  const summary = edited ? 'Manual adjustment' : explanation.summary;
  const detail = edited
    ? `Originally generated as ${explanation.summary.toLocaleLowerCase()} on ${dateLabel(explanation.generatedDate, true)} / ${explanation.generatedLineId}. This card now uses your draft changes; review its capacity before confirming.`
    : explanation.detail;
  return <details className={`draft-assignment-reason ${edited ? 'manual' : explanation.reason}`}><summary>{summary}</summary><p>{detail}</p></details>;
}

function DraftBacklogExplanation({ preview, demand }: { preview: InventoryDraftPreview; demand: InventoryPlanningDemandRow }) {
  const generated = preview.backlog.find(row => row.key === demand.key);
  const explanation = preview.backlogExplanations?.find(row => row.demandKey === demand.key);
  const unchanged = !!generated && Math.abs(generated.quantity - demand.quantity) < 1e-7;
  const message = explanation && unchanged
    ? `At generation: ${explanation.message}`
    : unchanged
      ? 'This demand was unplanned when the saved draft was generated.'
      : 'Draft adjustments left this quantity without a production card.';
  const nextAction = explanation && unchanged
    ? explanation.nextAction
    : unchanged
      ? 'Regenerate the draft to see the current blocker details.'
      : 'Restore the removed quantity or assign additional date and PM capacity before confirming.';
  return <article><strong>{demand.orderNo || 'Stock replenishment'} · {demand.materialCode}</strong><span>{numberLabel(demand.quantity, demand.unit === 'Bags' ? 0 : 3)} {demand.unit} · Issue {dateLabel(demand.dueDate, true)}</span><p>{message}</p><small>{nextAction}</small></article>;
}

function DraftAllocationEditor({job, preview, disabled, onAllocation, onExtra}: {
  job: InventoryDraftJob; preview: InventoryDraftPreview; disabled: boolean;
  onAllocation: (id: string, orderId: string, quantity: number) => void;
  onExtra: (quantity: number) => void;
}) {
  const allocated = job.sourceAllocations!.reduce((sum, row) => sum + row.plannedQuantity, 0);
  return <section className="draft-allocation-editor" aria-label="Edit batch order allocations">
    <header><div><strong>{productLabel(job)}</strong><span>{job.unit === 'Bags' ? `${job.bagWeightKg}kg bags` : 'Bulk'} · {dateLabel(job.date, true)} · {job.lineId}</span><small>{job.medication || 'Standard'} / {job.fmrOmed || 'No FMR / OMED'}</small><small>{job.materialCode}</small></div><div className="draft-allocation-total"><span>Batch total</span><strong>{numberLabel(job.quantity, job.unit === 'Bags' ? 0 : 3)} {job.unit}</strong></div></header>
    <p className="data-note">Changes update this draft only. Return to the draft to review capacity before confirming planning.</p>
    {disabled && <p className="notice warning" role="alert">Editing is paused. Return to the draft to review the workspace status.</p>}
    <fieldset className="draft-fields" disabled={disabled}>
      <div className="table-scroll"><table><thead><tr><th>ORDER</th><th>GOODS ISSUE DATE</th><th>PLANNED QUANTITY ({job.unit})</th></tr></thead><tbody>{job.sourceAllocations!.map(allocation => {
        const demand = preview.demand.find(row => row.sourceOrderId === allocation.sourceOrderId);
        return <tr key={allocation.sourceOrderId}><td><strong>{demand?.orderNo || allocation.sourceOrderId}</strong></td><td>{demand ? dateLabel(demand.dueDate, true) : 'Unknown'}</td><td><label className="field"><span className="sr-only">Quantity for {demand?.orderNo || allocation.sourceOrderId}</span><input aria-label={`Allocation ${job.draftId} ${allocation.sourceOrderId}`} type="number" min={job.unit === 'Bags' ? 1 : .001} step={job.unit === 'Bags' ? 1 : .001} value={allocation.plannedQuantity} onChange={event => onAllocation(job.draftId, allocation.sourceOrderId, +event.target.value)}/></label></td></tr>;
      })}</tbody></table></div>
      <div className="draft-allocation-extra"><label className="field">Extra for stock ({job.unit})<input aria-label={`Stock extra ${job.draftId}`} type="number" min="0" step={job.unit === 'Bags' ? 1 : .001} value={Math.max(0, Math.round((job.quantity - allocated) * 1000) / 1000)} onChange={event => onExtra(Math.round((allocated + Number(event.target.value)) * 1000) / 1000)}/></label><p className="data-note">Extra output is kept as stock, separate from the quantities allocated to orders.</p></div>
    </fieldset>
  </section>;
}
