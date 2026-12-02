import { getLinePreferenceTier } from '../domain/linePreferences';
import { projectInventoryDraft } from '../domain/draftBulkAdjustment';
import { productLabel } from '../lib/productLabel';
import { useMemo, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, CalendarRange, Trash2 } from 'lucide-react';
import type { InventoryDraftJob, InventoryPlanningDemandRow } from '../domain/inventoryTypes';
import { LINE_IDS, type LineId } from '../domain/types';
import { getWorkingHoursForDate, getShiftWindow } from '../domain/engine';
import { usePlanningDraft } from '../lib/usePlanningDraft';
import {draftPlanningFloor} from '../domain/draftTiming';
import { useWorkspace } from '../lib/workspace';
import { localDate, numberLabel, fullDateTime, dateLabel } from '../lib/format';
import { useModal } from './useModal';
import { DraftBulkAdjustmentPanel } from './DraftBulkAdjustmentPanel';
import { InventoryOrderPicker } from './InventoryOrderPicker';
import './ProductionEditor.css';
import './InventoryWorkspace.css';

export function AutoPlanningButton() {
  const { storageMode, mutationLocked, canEdit } = useWorkspace();
  const [open, setOpen] = useState(false);
  return <>{canEdit&&<><button className="button secondary" disabled={storageMode !== 'database' || mutationLocked} onClick={() => setOpen(true)}><CalendarRange size={16}/>Generate planning</button>{open && createPortal(<InventoryDraftDialog onClose={() => setOpen(false)}/>,document.body)}</>}</>;
}
export function InventoryDraftDialog({ onClose }: { onClose: () => void }) {
  const { state, mutationLocked, hasConflict, toast, refresh } = useWorkspace();
  const draft = usePlanningDraft(onClose);
  const { ui: { from, to, issueDates, sourceOrderIds, planningMode, includeStockReplenishment, combineSameProduct }, preview, jobs, setJobs, error, busy } = draft;
  const carryovers = preview?.carryovers ?? [];
  const carryoverBacklog = preview?.carryoverBacklog ?? [];
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [lineFilter, setLineFilter] = useState<LineId | ''>('');
  const [dateFilter, setDateFilter] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [selectionStatus, setSelectionStatus] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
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
  const resetTransient = () => { setSearch(''); setLineFilter(''); setDateFilter(''); setSelectedIds(new Set()); setSelectionStatus(''); setBulkOpen(false); setPage(1); };
  const changeFilter = (change: () => void) => { change(); setPage(1); setBulkOpen(false); if (selectedIds.size) { setSelectedIds(new Set()); setSelectionStatus('Selection cleared because the card filters changed.'); } };
  const dialog = useModal(draft.close,true);
  const calculated = useMemo(() => {
    if (!preview) return null;
    try {
      const { byId, utilization, invalid } = projectInventoryDraft(state, preview, jobs);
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
      return { byId, utilization, invalid, backlog, late };
    } catch { return null; }
  }, [state, jobs, preview]);
  const update = (id: string, patch: Partial<InventoryDraftJob>) => setJobs(rows => rows.map(j => j.draftId === id ? { ...j, ...patch, ...(patch.quantity !== undefined && j.sourceAllocations?.length === 1 ? {sourceAllocations: [{...j.sourceAllocations[0], plannedQuantity: Math.min(j.sourceAllocations[0].plannedQuantity, patch.quantity)}]} : {}) } : j));
  const updateAllocation = (id: string, sourceOrderId: string, quantity: number) => setJobs(rows => rows.map(j => {
    if (j.draftId !== id) return j;
    const extra = Math.max(0, j.quantity - j.sourceAllocations!.reduce((n,a)=>n+a.plannedQuantity,0));
    const sourceAllocations = j.sourceAllocations!.map(a => a.sourceOrderId === sourceOrderId ? {...a, plannedQuantity:quantity} : a);
    return {...j, sourceAllocations, quantity: Math.round((extra+sourceAllocations.reduce((n,a)=>n+a.plannedQuantity,0))*1000)/1000};
  }));
  return <div className="editor-layer"><button className="editor-scrim" aria-label="Close planning draft" disabled={mutationLocked || busy} onClick={draft.close}/><section ref={dialog} tabIndex={-1} className="production-editor import-dialog" role="dialog" aria-modal="true" aria-labelledby="draft-title"><header className="editor-header"><div><h2 id="draft-title">Generate planning draft</h2><p>Continue unfinished work, plan accepted future orders, then replenish safety stock.</p></div><button className="icon-button" aria-label="Close planning draft" disabled={mutationLocked || busy} onClick={draft.close}><X/></button></header><div className="editor-body">
    <fieldset className="draft-fields" disabled={generationLocked}><div className="inventory-toolbar"><label className="field">Plan from<input type="date" min={localDate()} value={from} onChange={e => draft.changeUi({from:e.target.value})}/></label><label className="field">Plan through<input type="date" min={from} value={to} onChange={e => draft.changeUi({to:e.target.value})}/></label><button className="button secondary" disabled={generationUnavailable || !from || !to || to < from} onClick={() => {resetTransient(); void draft.generate();}}>{busy ? 'Calculating…' : preview ? 'Regenerate draft' : 'Generate draft'}</button></div>
    <InventoryOrderPicker orders={draft.eligibleOrders} issueDates={issueDates} sourceOrderIds={sourceOrderIds} disabled={generationLocked} loading={draft.eligibleOrdersLoading} stale={draft.eligibleOrdersStale} error={draft.eligibleOrdersError} onIssueDatesChange={dates => draft.changeUi({issueDates:dates,sourceOrderIds:undefined})} onSourceOrderIdsChange={ids => draft.changeUi({sourceOrderIds:ids})} onRefresh={() => void draft.refreshEligibleOrders()}/>
    {draft.criteriaMigrationRequired && <p className="notice warning" role="alert">This saved draft used the older due-date cutoff. Its concrete cards remain safe to review and confirm, but choose Goods Issue Dates, or explicitly choose None, before regeneration.</p>}
    <div className="draft-planning-options"><fieldset><legend>Planning mode</legend><label><input type="radio" name="planning-mode" value="preference" checked={planningMode==='preference'} onChange={() => draft.changeUi({planningMode:'preference'})}/><span><strong>Preference first</strong><small>Keep preferred PM assignments unless capacity requires a diversion.</small></span></label><label><input type="radio" name="planning-mode" value="balanced" checked={planningMode==='balanced'} onChange={() => draft.changeUi({planningMode:'balanced'})}/><span><strong>Balance capacity</strong><small>Prefer the earliest finish across PMs, with the preferred PM as a soft preference.</small></span></label></fieldset>
      <div><label className="draft-combine-option"><input type="checkbox" checked={includeStockReplenishment} onChange={e => draft.changeUi({includeStockReplenishment:e.target.checked})}/>Include stock replenishment</label><label className="draft-combine-option"><input type="checkbox" checked={combineSameProduct} onChange={e => draft.changeUi({combineSameProduct:e.target.checked})}/>Combine same-product orders with the same Goods Issue Date</label></div></div>
    <p className="data-note">Work in progress and unfinished carryovers are always derived separately by the server, before new selected-date orders and optional stock replenishment. Existing confirmed cards stay unchanged. Within each new batch, import order is preserved. Changeover time applies when the product or stock variant changes. All four lines use saved working hours and unavailable periods; capacity shortages remain unplanned.</p></fieldset>
    <p className="data-note">Saved drafts stay in this browser only. They are not shared with other planners or included in database backups. Only Confirm saves the proposed continuations, carryovers and new cards.</p>
    {draft.stored && !draft.pending && <div className="notice draft-saved-notice"><span>Browser draft saved {fullDateTime(Date.parse(draft.stored.savedAt))} · {draft.stored.jobs.length} cards</span><button className="button secondary" disabled={busy || mutationLocked} onClick={() => {draft.resume();resetTransient();}}>Resume saved draft</button><button className="text-link danger-text" disabled={busy || mutationLocked || draft.crossTab} onClick={() => {draft.discard();resetTransient();}}>Discard saved draft</button></div>}
    {draft.invalidSaved && <p className="notice warning">The saved browser draft could not be read. <button className="text-link" disabled={busy || mutationLocked || draft.crossTab} onClick={() => {draft.discard();resetTransient();}}>Discard unreadable browser draft</button></p>}
    {draft.localStatus && <p className="notice" role="status">{draft.localStatus}</p>}
    {draft.crossTab && <p className="notice warning" role="alert">The saved draft changed in another tab. Editing is paused. <button className="text-link" disabled={busy || mutationLocked} onClick={() => {draft.resume();resetTransient();}}>Load latest browser draft</button></p>}
    {draft.pending && <p className="notice warning" role="alert">The previous save needs confirmation. Check it using its original request ID before editing or creating another batch.</p>}
    {(hasConflict || draft.stale) && !draft.pending && <p className="notice warning" role="alert">{draft.datePassed ? 'A planning date has passed' : draft.startPassed ? 'The first proposed start has passed' : 'The workspace changed'}; your draft is preserved. Refresh, then regenerate using current orders, inventory and capacity. <button className="text-link" disabled={busy || mutationLocked} onClick={() => void refresh()}>Refresh workspace</button></p>}
    {preview && draft.confirmationDeadline !== null && !draft.startPassed && !draft.pending && <p className="notice" role="status">Confirm before {fullDateTime(draft.confirmationDeadline)}. Current-day proposals leave time for review before production starts. After the first proposed start, regenerate using the remaining capacity.</p>}
    {preview && <fieldset className="draft-fields" disabled={editingLocked}><div className="draft-summary"><div><strong>{jobs.length + carryovers.length}</strong><span>New cards / carryovers</span></div><div><strong>{(calculated?.backlog.length??preview.backlog.length) + carryoverBacklog.length}</strong><span>Demand rows still unplanned</span></div><div><strong>{calculated?.late.length??preview.late.length}</strong><span>Late / capacity warnings</span></div></div>
      <div className="draft-line-stats">{calculated?.utilization.map(l => <span key={`${l.date}-${l.lineId}`}>{l.date} · {l.lineId} <strong>{l.available > 0 ? Math.round(l.hours / l.available * 100) : 0}%</strong></span>)}</div>
      {carryovers.length > 0 && <section aria-label="Unfinished production proposals"><h3>Unfinished production - {carryovers.length}</h3><p className="data-note">Original card IDs, order allocations and actual records are retained. A continuation keeps its original PM and reserves only the remaining production.</p><div className="table-scroll draft-edit-table"><table><thead><tr><th>TYPE / ORIGINAL CARD</th><th>PRODUCT / ORDERS</th><th>REMAINING</th><th>PROPOSED DATE / PM</th><th>CAPACITY</th></tr></thead><tbody>{carryovers.map(row => { const original = state.jobs.find(job => job.id === row.jobId); return <tr key={row.jobId}><td><strong>{row.kind === 'continuation' ? 'Continue' : 'Carry over'}</strong><small>{row.jobId}</small><small>From {row.originalDate} / {row.originalLineId}</small></td><td><strong>{original ? productLabel(original) : row.jobId}</strong><small>{original?.orderNo}</small></td><td><strong>{numberLabel(row.remainingQuantity,row.unit === 'Bags' ? 0 : 3)} {row.unit}</strong></td><td>{row.date}<small>{row.lineId}</small></td><td>{row.segments.length ? fullDateTime(Math.max(...row.segments.map(segment => segment.end))) : 'No capacity reserved'}</td></tr>; })}</tbody></table></div></section>}
      {carryoverBacklog.length > 0 && <div className="notice warning"><strong>Unfinished work still awaiting capacity</strong>{carryoverBacklog.map(row => <p key={row.jobId}>{row.kind === 'continuation' ? 'Continue' : 'Carry over'} - {state.jobs.find(job => job.id === row.jobId)?.orderNo || row.jobId} - {numberLabel(row.remainingQuantity,row.unit === 'Bags' ? 0 : 3)} {row.unit}. The original card is retained.</p>)}</div>}
      {jobs.length > 0 && <section className="draft-new-cards" aria-label="New production cards">
        <h3>New production cards - {jobs.length}</h3>
        <div className="draft-card-filters">
          <label className="field">Search new cards<input data-testid="draft-card-search" type="search" value={search} placeholder="Product, description, material or DO" onChange={event => changeFilter(() => setSearch(event.target.value))}/></label>
          <label className="field">Filter by PM<select data-testid="draft-card-line-filter" value={lineFilter} onChange={event => changeFilter(() => setLineFilter(event.target.value as LineId | ''))}><option value="">All PMs</option>{LINE_IDS.map(line => <option key={line}>{line}</option>)}</select></label>
          <label className="field">Filter by date<select data-testid="draft-card-date-filter" value={dateFilter} onChange={event => changeFilter(() => setDateFilter(event.target.value))}><option value="">All dates</option>{[...new Set([...jobs.map(job => job.date), ...(dateFilter ? [dateFilter] : [])])].sort().map(date => <option key={date}>{date}</option>)}</select></label>
        </div>
        <div className="draft-selection-bar">
          <label><input type="checkbox" aria-label="Select this page" checked={pageJobs.length > 0 && pageJobs.every(job => selectedIds.has(job.draftId))} onChange={event => {setSelectionStatus('');setSelectedIds(previous => { const next = new Set(previous); pageJobs.forEach(job => event.target.checked ? next.add(job.draftId) : next.delete(job.draftId)); return next; });}}/> Select this page</label>
          <span data-testid="draft-selection-summary">{filteredJobs.length} filtered · {selectedIds.size} selected · {numberLabel(selectedMt, 3)} MT</span>
          <button type="button" className="text-link" disabled={!selectedIds.size} onClick={() => {setSelectedIds(new Set());setBulkOpen(false);setSelectionStatus('Selection cleared.');}}>Clear selection</button>
          <button type="button" className="button secondary" disabled={!selectedIds.size || editingLocked} onClick={() => setBulkOpen(true)}>Bulk adjust selected</button>
        </div>
        {selectionStatus && <p className="data-note" role="status">{selectionStatus}</p>}
        {bulkOpen && <DraftBulkAdjustmentPanel state={state} preview={preview} jobs={jobs} selectedIds={selectedIds} fromDate={from} toDate={to} disabled={editingLocked} onCancel={() => setBulkOpen(false)} onApply={candidate => {setJobs(candidate);setSelectedIds(new Set());setBulkOpen(false);setSelectionStatus('Bulk adjustment applied to this draft. Review before confirming.');}}/>}
        <div className="table-scroll draft-edit-table" data-testid="draft-new-card-table"><table><thead><tr><th>SELECT</th><th>PRODUCTION BATCH / ORDERS</th><th>DATE</th><th>LINE</th><th>QUANTITY</th><th>ESTIMATED FINISH</th><th/></tr></thead><tbody>{pageJobs.map(j => <tr key={j.draftId}><td><input type="checkbox" aria-label={`Select draft card ${j.draftId}`} checked={selectedIds.has(j.draftId)} onChange={event => {setSelectionStatus('');setSelectedIds(previous => {const next=new Set(previous);event.target.checked?next.add(j.draftId):next.delete(j.draftId);return next;});}}/></td><td><strong>{productLabel(j)}</strong><small>New - {state.settings.linePreferences?.enabled === false ? 'Line preferences off' : getLinePreferenceTier(state.settings,j,j.lineId) === 0 ? 'Preferred PM' : 'Capacity diversion'}</small><small>{j.productionPurpose.toUpperCase()} · {j.sourceAllocations?.length || (j.sourceOrderId ? 1 : 0)} orders</small><small>{j.orderNo}</small><small>{j.materialCode}</small><small>{j.medication || 'Standard'} / {j.fmrOmed || '—'}</small>{j.sourceAllocations && j.sourceAllocations.length > 0 && <details><summary>{j.sourceAllocations.length} {j.sourceAllocations.length===1?'order allocation':'order allocations'} · quantities and Issue Dates</summary>{j.sourceAllocations.map(a => {const demand=preview.demand.find(d=>d.sourceOrderId===a.sourceOrderId);return <label className="field" key={a.sourceOrderId}>{demand?.orderNo || a.sourceOrderId}<small>Issue {demand ? dateLabel(demand.dueDate, true) : 'unknown'} · {j.unit}</small><input aria-label={`Allocation ${j.draftId} ${a.sourceOrderId}`} type="number" min={j.unit==='Bags'?1:.001} step={j.unit==='Bags'?1:.001} value={a.plannedQuantity} onChange={e=>updateAllocation(j.draftId,a.sourceOrderId,+e.target.value)}/></label>;})}<label className="field">Extra for stock ({j.unit})<input aria-label={`Stock extra ${j.draftId}`} type="number" min="0" step={j.unit==='Bags'?1:.001} value={Math.max(0,Math.round((j.quantity-j.sourceAllocations.reduce((n,a)=>n+a.plannedQuantity,0))*1000)/1000)} onChange={e=>update(j.draftId,{quantity:Math.round((j.sourceAllocations!.reduce((n,a)=>n+a.plannedQuantity,0)+Number(e.target.value))*1000)/1000})}/></label></details>}</td><td><input type="date" min={from} max={to} aria-label={`Date ${j.draftId}`} value={j.date} onChange={e => e.target.value && update(j.draftId, { date: e.target.value, notBefore: new Date(Math.max(getShiftWindow(getWorkingHoursForDate(state.settings,e.target.value,j.lineId),e.target.value).start, Date.parse(draftPlanningFloor(new Date().toISOString())))).toISOString() })}/></td><td><select aria-label={`Line ${j.draftId}`} value={j.lineId} onChange={e => update(j.draftId, { lineId: e.target.value as LineId, notBefore: new Date(Math.max(getShiftWindow(getWorkingHoursForDate(state.settings,j.date,e.target.value as LineId),j.date).start, Date.parse(draftPlanningFloor(new Date().toISOString())))).toISOString() })}>{LINE_IDS.map(l => <option key={l}>{l}</option>)}</select></td><td><input aria-label={`Quantity ${j.draftId}`} readOnly={(j.sourceAllocations?.length ?? 0) > 1} title={(j.sourceAllocations?.length ?? 0) > 1 ? 'Edit individual order allocations to change this total' : undefined} type="number" min={j.unit === 'Bags' ? 1 : .001} step={j.unit === 'Bags' ? 1 : .001} value={j.quantity} onChange={e => update(j.draftId, { quantity: +e.target.value })}/><small>{j.unit} · {numberLabel(j.unit === 'Bags' ? j.quantity * j.bagWeightKg! / 1000 : j.quantity, 3)} MT</small></td><td>{fullDateTime(calculated?.byId.get(j.draftId)?.plannedEnd ?? null)}</td><td><button className="icon-button danger-text" aria-label={`Remove ${j.draftId}`} onClick={() => setJobs(rows => rows.filter(row => row.draftId !== j.draftId))}><Trash2 size={16}/></button></td></tr>)}{pageJobs.length === 0 && <tr><td colSpan={7} className="data-empty">No new cards match these filters.</td></tr>}</tbody></table></div>
        <div className="data-pagination"><span>{filteredJobs.length ? (page - 1) * 50 + 1 : 0}–{Math.min(page * 50, filteredJobs.length)} of {filteredJobs.length}</span><div><button className="button secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button><button className="button secondary" disabled={page * 50 >= filteredJobs.length} onClick={() => setPage(p => p + 1)}>Next</button></div></div>
      </section>}
      {(calculated?.backlog.length??preview.backlog.length) > 0 && <details><summary>Unscheduled demand</summary>{(calculated?.backlog??preview.backlog).map(d => <p key={d.key}>{d.orderNo || 'Stock replenishment'} · {d.materialCode}: {numberLabel(d.quantity, 3)} {d.unit} · due {d.dueDate}</p>)}</details>}
      {calculated?.invalid && <p className="notice warning">An edited card extends beyond its day. Reduce its quantity or assign another day before saving.</p>}
      {!jobs.length && !carryovers.length && <p className="data-empty">No cards to save. Stock and existing plans may cover demand, or no capacity is available in this range.</p>}
    </fieldset>}{(error || toast?.error) && <p className="data-error" role="alert">{error || toast?.message}</p>}
  </div><footer className="editor-footer"><button className="button secondary" disabled={mutationLocked || busy} onClick={draft.close}>Cancel</button><div className="toolbar-spacer"/>{preview && !draft.pending && <button className="button secondary" disabled={editingLocked} onClick={draft.saveLocal}>Save draft to this browser</button>}{draft.pending ? <button className="button primary" disabled={busy || mutationLocked || draft.crossTab} onClick={() => void draft.submit()}>{busy ? 'Checking…' : 'Check previous save'}</button> : <button className="button primary" disabled={!preview || (!jobs.length && !carryovers.length) || editingLocked || hasConflict || draft.stale || !calculated || calculated.invalid || jobs.some(j => j.quantity <= 0 || j.sourceAllocations?.some(a => a.plannedQuantity <= 0))} onClick={() => void draft.submit()}>{busy ? 'Saving…' : `Confirm ${jobs.length + carryovers.length} proposals`}</button>}</footer></section></div>;
}
