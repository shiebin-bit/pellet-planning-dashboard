import {ShiftSignOff} from '../components/ShiftOperations';
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, Plus, Wrench, X } from 'lucide-react';
import type { HandoverCategory, HandoverNote } from '../domain/handover';
import type { SourceOrderSummary } from '../domain/sourceTypes';
import { LINE_IDS } from '../domain/types';
import { getJobSourceAllocations } from '../domain/jobSources';
import { useWorkspace } from '../lib/workspace';
import { useHandover } from '../lib/useHandover';
import { readSourceOrders } from '../lib/dataApi';
import { clearLeaveGuard, confirmLeave, useLeaveGuard } from '../lib/leaveGuard';
import { dateLabel, fullDateTime, localDate, numberLabel } from '../lib/format';
import { productLabel } from '../lib/productLabel';
import { DetailDialog } from '../components/DetailDialog';
import { EmptyState, SearchInput } from '../components/Shared';
import { SourceOrderDetails } from './Data';
import './Handover.css';
import {ShiftBrief} from '../components/ShiftBrief';

export const HANDOVER_LABELS: Record<HandoverCategory, string> = { unfinished: 'Unfinished work', machine: 'Machine issue', reminder: 'Reminder' };

export function HandoverPage() {
  const { canEdit, storageMode, mutationLocked, hasConflict, openJob, state } = useWorkspace();
  const [scope, setScope] = useState<'open' | 'day'>('open');
  const [day, setDay] = useState(localDate());
  const [status, setStatus] = useState('all');
  const [line, setLine] = useState('');
  const [search, setSearch] = useState('');
  const [querySearch, setQuerySearch] = useState('');
  const [page, setPage] = useState(1);
  const [brief,setBrief]=useState('');
  const [creating, setCreating] = useState(false);
  const [resolving, setResolving] = useState<HandoverNote | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  useEffect(() => { const timer = setTimeout(() => { setQuerySearch(search.trim()); setPage(1); }, 250); return () => clearTimeout(timer); }, [search]);
  const query = new URLSearchParams({ status: scope === 'open' ? 'open' : status, page: String(page) });
  if (scope === 'day') query.set('shiftDate', day);
  if (line) query.set('lineId', line);
  if (querySearch) query.set('search', querySearch);
  const { data, loading, error, reload } = useHandover(query);
  const filtersChanging = search.trim() !== querySearch;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  useEffect(() => { if (data && page > pages) setPage(pages); }, [data, page, pages]);
  return <div className="page handover-page">
    <div className="page-heading"><div><h1>Shift handover</h1><p>Leave clear instructions for the next shift. Open items stay visible across days.</p></div><div className="brief-actions"><button className="button secondary" disabled={storageMode!=='database'} onClick={()=>setBrief(scope==='day'?day:localDate())}>Generate handover summary</button>{canEdit && <button className="button primary" disabled={storageMode !== 'database' || mutationLocked || hasConflict} onClick={() => setCreating(true)}><Plus size={17}/>Add handover note</button>}</div></div>
    {brief&&<ShiftBrief date={brief} close={()=>setBrief('')}/>}
    {storageMode !== 'database' ? <div className="notice warning">Handover notes require the PostgreSQL workspace.</div> : <>
      <ShiftSignOff date={scope==='day'?day:localDate()}/>
      <div className="handover-toolbar panel">
        <div className="order-views" role="group" aria-label="Handover view"><button aria-pressed={scope === 'open'} onClick={() => { setScope('open'); setPage(1); }}>All open items</button><button aria-pressed={scope === 'day'} onClick={() => { setScope('day'); setPage(1); }}>By date</button></div>
        <div className="handover-filters">
          {scope === 'day' && <><label>Handover date<input type="date" value={day} required onChange={event => { if (event.target.value) { setDay(event.target.value); setPage(1); } }}/></label><label>Status<select aria-label="Status" value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="all">All statuses</option><option value="open">Open</option><option value="resolved">Handled</option></select></label></>}
          <label>Production line<select aria-label="Production line" value={line} onChange={event => { setLine(event.target.value); setPage(1); }}><option value="">All lines</option>{LINE_IDS.map(id => <option key={id}>{id}</option>)}</select></label>
          <SearchInput value={search} onChange={setSearch} placeholder="Search notes, product, DO or staff…"/>
        </div>
        <p className="handover-scope">{scope === 'open' ? 'All unresolved notes, including earlier days.' : 'Recorded for ' + dateLabel(day, true) + '.'} <strong>{!filtersChanging && data ? `${data.total} matching ${data.total === 1 ? 'item' : 'items'}` : 'Loading…'}</strong></p>
      </div>
      {error && <p className="notice warning" role="alert">{error} {data ? 'The list below is last known.' : ''}<button className="text-link" onClick={reload}>Retry handover</button></p>}
      {(loading || filtersChanging) && !data && <p role="status">Loading handover notes…</p>}
      {data && !filtersChanging && <><div className="handover-list" aria-busy={loading}>{data.notes.map(note => <article key={note.id} className={'handover-entry ' + (note.resolvedAt ? 'handled' : 'open')}>
        <div className="handover-entry-date"><strong>{dateLabel(note.shiftDate, true)}</strong><span>{note.lineId ?? 'All PMs'}</span></div>
        <div className="handover-entry-content"><header><span className={'handover-category ' + note.category}>{note.category === 'machine' ? <Wrench size={16}/> : <ClipboardList size={16}/>} {HANDOVER_LABELS[note.category]}</span><span className={'handover-state ' + (note.resolvedAt ? 'handled' : '')}>{note.resolvedAt ? <><CheckCircle2 size={15}/>Handled</> : 'Open'}</span></header><p className="handover-text">{note.note}</p>
          {(note.jobLabelSnapshot || note.orderLabelSnapshot) && <div className="handover-links">{note.jobLabelSnapshot && (note.jobId && state.jobs.some(job => job.id === note.jobId) ? <button className="text-link" onClick={() => openJob(note.jobId!)}>{note.jobLabelSnapshot}<ArrowUpRight size={14}/></button> : <span>{note.jobLabelSnapshot} · saved reference</span>)}{note.orderLabelSnapshot && (note.sourceOrderId ? <button className="text-link" onClick={() => setOrderId(note.sourceOrderId)}>{note.orderLabelSnapshot}<ArrowUpRight size={14}/></button> : <span>{note.orderLabelSnapshot} · saved reference</span>)}</div>}
          <footer>Recorded by <strong>{note.createdByUsername}</strong> · {fullDateTime(note.createdAt)}{note.resolvedAt && <span>Handled by <strong>{note.resolvedByUsername}</strong> · {fullDateTime(note.resolvedAt)}</span>}</footer>
        </div>
        {canEdit && !note.resolvedAt && <button className="button secondary handover-resolve" disabled={mutationLocked || hasConflict || !!error || loading} onClick={() => setResolving(note)}><CheckCircle2 size={16}/>Mark handled</button>}
      </article>)}</div>{!data.total && <EmptyState title={scope === 'open' ? 'No matching open items' : 'No handover notes for this selection'} text={search || line ? 'Try clearing the search or line filter.' : 'Notes appear here when an Admin records a handover.'}/>}
        <nav className="handover-pagination" aria-label="Handover pages"><span>{data.total ? `${(data.page - 1) * data.pageSize + 1}–${Math.min(data.page * data.pageSize, data.total)} of ${data.total}` : '0 items'}</span><div><button className="button secondary" disabled={page <= 1 || loading} onClick={() => setPage(value => value - 1)}><ChevronLeft size={16}/>Previous</button><span>Page {page} of {pages}</span><button className="button secondary" disabled={page >= pages || loading} onClick={() => setPage(value => value + 1)}>Next<ChevronRight size={16}/></button></div></nav>
      </>}
    </>}
    {creating && <HandoverEditor defaultDate={scope === 'day' ? day : localDate()} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }}/ >}
    {resolving && <ResolveHandover note={resolving} onClose={() => setResolving(null)} onSaved={() => { setResolving(null); reload(); }}/ >}
    {orderId && <SourceOrderDetails orderId={orderId} onClose={() => setOrderId(null)} returnLabel="Back to handover"/>}
  </div>;
}

function HandoverEditor({ defaultDate, onClose, onSaved }: { defaultDate: string; onClose: () => void; onSaved: () => void }) {
  const { state, commit, mutationLocked, hasConflict } = useWorkspace();
  const [shiftDate, setShiftDate] = useState(defaultDate);
  const [category, setCategory] = useState<HandoverCategory>('unfinished');
  const [note, setNote] = useState('');
  const [lineId, setLineId] = useState('');
  const [jobId, setJobId] = useState('');
  const [jobSearch, setJobSearch] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [order, setOrder] = useState<Pick<SourceOrderSummary, 'id' | 'doNo' | 'description'> | null>(null);
  const [orders, setOrders] = useState<{ key: string; items: SourceOrderSummary[]; total: number } | null>(null);
  const [orderError, setOrderError] = useState('');
  const [orderLoading, setOrderLoading] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const selectedJob = state.jobs.find(job => job.id === jobId);
  const allocations = selectedJob ? getJobSourceAllocations(selectedJob) : [];
  const jobs = useMemo(() => state.jobs.filter(job => (!lineId || job.lineId === lineId) && (!jobSearch.trim() ? job.date === shiftDate : `${productLabel(job)} ${job.orderNo} ${job.id}`.toLowerCase().includes(jobSearch.trim().toLowerCase()))).sort((a, b) => b.date.localeCompare(a.date) || a.sequence - b.sequence), [state.jobs, shiftDate, lineId, jobSearch]);
  const dirty = !!(note || lineId || jobId || order || jobSearch || orderSearch || shiftDate !== defaultDate || category !== 'unfinished');
  useLeaveGuard('handover.create', dirty, 'This handover note has not been saved.');
  const close = () => { if (!saving && confirmLeave('handover.create')) onClose(); };
  useEffect(() => {
    const key = orderSearch.trim();
    if (key.length < 2 || order || selectedJob) { setOrderLoading(false); return; }
    let active = true; setOrderLoading(true); setOrderError('');
    const timer = setTimeout(() => {
      readSourceOrders(new URLSearchParams({ search: key, page: '1' })).then(result => { if (active) setOrders({ key, items: result.items.slice(0, 8), total: result.total }); }).catch(reason => { if (active) setOrderError(reason instanceof Error ? reason.message : 'Orders could not be loaded.'); }).finally(() => { if (active) setOrderLoading(false); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [orderSearch, order, selectedJob]);
  return <DetailDialog title="Add handover note" subtitle="Record what the next shift needs to know. Production and stock are unchanged." closeLabel="Close handover note" onClose={close} closeDisabled={saving}>
    <form className="handover-form" onSubmit={async event => {
      event.preventDefault(); if (!note.trim() || saving || mutationLocked || hasConflict) return;
      setSaving(true); setError('');
      try {
        const saved = await commit({ type: 'handover.create', shiftDate, category, note: note.trim(), ...(lineId ? { lineId: lineId as 'PM1' | 'PM2' | 'PM3' | 'PM4' } : {}), ...(jobId ? { jobId } : {}), ...(order ? { sourceOrderId: order.id } : {}) }, 'Handover note saved.');
        if (saved) { clearLeaveGuard('handover.create'); onSaved(); } else setError('The note was not confirmed. Your text is kept. Review the message above before retrying.');
      } finally { setSaving(false); }
    }}><fieldset disabled={saving || mutationLocked}>
      <div className="handover-form-grid"><label>Handover date<input type="date" value={shiftDate} required onChange={event => setShiftDate(event.target.value)}/></label><label>Category<select aria-label="Category" value={category} onChange={event => setCategory(event.target.value as HandoverCategory)}>{Object.entries(HANDOVER_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>Production line<select aria-label="Production line" value={lineId} disabled={!!jobId} onChange={event => setLineId(event.target.value)}><option value="">All PMs / general</option>{LINE_IDS.map(id => <option key={id}>{id}</option>)}</select></label></div>
      <div className="handover-note-field"><label htmlFor="handover-note-text">Handover note</label><textarea id="handover-note-text" aria-describedby="handover-note-help" required maxLength={2000} value={note} rows={5} onChange={event => setNote(event.target.value)} placeholder="What remains to be done, what happened, and what should the next shift check?"/><p id="handover-note-help" className="handover-help">{note.length} / 2,000 characters. Your username and the time are recorded automatically.</p></div>
      <details className="handover-associations"><summary>Link a production card or order <span>Optional</span></summary>
        <label>Find production card<input value={jobSearch} maxLength={200} onChange={event => setJobSearch(event.target.value)} placeholder="Search product or order reference"/></label>
        {selectedJob ? <div className="handover-selected"><span>{selectedJob.lineId} · {productLabel(selectedJob)} · {dateLabel(selectedJob.date, true)} · {numberLabel(selectedJob.quantityMt)} MT</span><button type="button" className="icon-button" aria-label="Remove linked production" onClick={() => setJobId('')}><X size={16}/></button></div> : <><select aria-label="Linked production card" value="" onChange={event => { const job = state.jobs.find(item => item.id === event.target.value); if (job) { setJobId(job.id); setLineId(job.lineId); setOrder(null); } }}><option value="">No production card linked</option>{jobs.slice(0, 50).map(job => <option key={job.id} value={job.id}>{job.lineId} · {productLabel(job)} · {job.orderNo || job.id.slice(-8)} · {dateLabel(job.date, true)} · {numberLabel(job.quantityMt)} MT</option>)}</select><p className="handover-help">{jobs.length > 50 ? 'Showing the first 50 matches. Search to narrow the list.' : jobSearch.trim() ? `${jobs.length} matching cards.` : 'Cards on the handover date. Search to find another date.'}</p></>}
        {selectedJob ? <label>Linked order<select aria-label="Linked order" value={order?.id ?? ''} onChange={event => { const allocation = allocations.find(item => item.sourceOrderId === event.target.value); setOrder(allocation ? { id: allocation.sourceOrderId, doNo: allocation.sourceSnapshot.doNo, description: allocation.sourceSnapshot.description } : null); }}><option value="">No order linked</option>{allocations.map(item => <option key={item.sourceOrderId} value={item.sourceOrderId}>DO {item.sourceSnapshot.doNo} · {item.sourceSnapshot.description}</option>)}</select>{!allocations.length && <span className="handover-help">This card has no linked SAP orders. Remove its production link to choose an independent order.</span>}</label> : <label>Find order<input value={orderSearch} maxLength={200} disabled={!!order} onChange={event => setOrderSearch(event.target.value)} placeholder="Enter at least 2 characters of DO, product or customer"/></label>}
        {order ? <div className="handover-selected"><span>DO {order.doNo} · {order.description}</span><button type="button" className="icon-button" aria-label="Remove linked order" onClick={() => { setOrder(null); setOrderSearch(''); }}><X size={16}/></button></div> : !selectedJob && <>
          {orderLoading && <p role="status">Finding orders…</p>}{orderError && <p className="data-error" role="alert">{orderError} Change the search to retry.</p>}
          {orders?.key === orderSearch.trim() && orderSearch.trim().length >= 2 && !orderLoading && !orderError && <div className="handover-order-results">{orders.items.map(item => <button key={item.id} type="button" onClick={() => setOrder(item)}><strong>DO {item.doNo} · {numberLabel(item.quantity, item.unit === 'Bags' ? 0 : 3)} {item.unit}</strong><span>{item.description}</span><small>{item.soldToParty} · Issue {dateLabel(item.deliveryDate, true)}</small></button>)}<p className="handover-help">{orders.total > 8 ? `Showing 8 of ${orders.total} matches. Refine the search.` : `${orders.total} matching orders.`}</p></div>}
        </>}
      </details>
      {error && <p className="data-error" role="alert">{error}</p>}
      <div className="handover-form-actions"><button type="button" className="button secondary" onClick={close}>Cancel</button><button type="submit" className="button primary" disabled={!note.trim() || hasConflict}>{saving ? 'Saving…' : 'Save handover note'}</button></div>
    </fieldset></form>
  </DetailDialog>;
}

function ResolveHandover({ note, onClose, onSaved }: { note: HandoverNote; onClose: () => void; onSaved: () => void }) {
  const { commit, hasConflict, mutationLocked } = useWorkspace();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  return <DetailDialog title="Mark handover handled" subtitle={`${dateLabel(note.shiftDate, true)} · ${note.lineId ?? 'All PMs'} · ${HANDOVER_LABELS[note.category]}`} closeLabel="Close handover confirmation" onClose={onClose} closeDisabled={saving}>
    <p className="handover-text">{note.note}</p><p>This removes the item from All open items. The original note and who handled it remain in the date history.</p>
    {error && <p className="data-error" role="alert">{error}</p>}
    <div className="handover-form-actions"><button className="button secondary" disabled={saving || mutationLocked} onClick={onClose}>Cancel</button><button className="button primary" disabled={saving || mutationLocked || hasConflict} onClick={async () => { setSaving(true); setError(''); try { if (await commit({ type: 'handover.resolve', handoverId: note.id }, 'Handover marked handled.')) onSaved(); else setError('The update was not confirmed. Review the latest workspace before retrying.'); } finally { setSaving(false); } }}>Confirm handled</button></div>
  </DetailDialog>;
}
