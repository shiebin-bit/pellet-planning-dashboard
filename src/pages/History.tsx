import { Performance } from '../components/Performance';
import { TableDisplayControls, useTableDisplay } from '../components/TableDisplay';
import { getJobSourceAllocations } from '../domain/jobSources';
import { productLabel } from '../lib/productLabel';
import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Clock3, ListFilter, CalendarDays, Download } from 'lucide-react';
import { useWorkspace } from '../lib/workspace';
import { SearchInput, StatusBadge, EmptyState } from '../components/Shared';
import { dateLabel, fullDateTime, localDate, numberLabel, productColor, outputVarianceLabel, stopDurationLabel } from '../lib/format';
import { getProductionResult, isJobPaused } from '../domain/production-results';
import { LINE_IDS } from '../domain/types';
import type { Job, LineId } from '../domain/types';
import { HistoryChanges, historyFieldLabel } from '../components/HistoryChanges';
import { useCurrentTime } from '../lib/useCurrentTime';
import './History.css';
import { useListState, useListPageScroll } from '../lib/listNavigation';
import { RecordTable, RecordPagination } from '../components/RecordTable';

import { ActiveFilters, type ActiveFilter } from '../components/ActiveFilters';
import { HistoryExportDialog } from '../components/HistoryExportDialog';
import { buildHistoryReport, type ProductionReport } from '../domain/reports';
import type { AppState } from '../domain/types';

const STATUS_NAMES:Record<string,string>={pending:'Not started',running:'Running',paused:'Paused',issue:'Issue',completed:'Completed',cancelled:'Cancelled'};
const PAGE_SIZE = 50;

export function HistoryPage({onPrint}: {onPrint:(report:ProductionReport)=>void}) {
  const { state, date, openJob, storageMode, notify } = useWorkspace();
  const [exportSnapshot,setExportSnapshot]=useState<{report:ProductionReport;state:AppState}|null>(null);
  const display=useTableDisplay('history',[{id:'start',label:'Actual start',optional:true},{id:'end',label:'Actual end',optional:true}]);
  const now = useCurrentTime(state.jobs.some(isJobPaused));
  const [tab, setTab] = useListState<'records' | 'activity' | 'performance'>('history.tab','records');
  const [query, setQuery] = useListState('history.query','');
  const [from, setFrom] = useListState('history.from','');
  const [to, setTo] = useListState('history.to','');
  const [status, setStatus] = useListState('history.status','all');
  const [line, setLine] = useListState<LineId | 'all'>('history.line','all');
  const [page, setPage] = useListState('history.page',1);
  useListPageScroll('history.position',true);
  const search = query.trim().toLowerCase();
  const records = useMemo(() => state.jobs.filter(job =>
    (!from || job.date >= from) && (!to || job.date <= to) &&
    (line === 'all' || job.lineId === line) &&
    (status === 'all' || (status === 'paused' ? isJobPaused(job) : status === 'issue' ? !!job.issue : !job.issue && job.status === status && (status !== 'running' || !isJobPaused(job)))) &&
    [job.productCode, productLabel(job), ...getJobSourceAllocations(job).flatMap(a=>[a.sourceSnapshot.doNo,a.sourceSnapshot.soldToParty,a.sourceSnapshot.shipToParty]), job.description, job.orderNo, job.bin, job.lineId, job.remarks, job.completionNote, job.issue?.reason, ...(job.pauseIntervals ?? []).map(pause => pause.reason)].join(' ').toLowerCase().includes(search)
  ).sort((a, b) => b.date.localeCompare(a.date) || a.lineId.localeCompare(b.lineId) || a.sequence - b.sequence), [state.jobs, from, to, line, status, search]);
  const events = useMemo(() => state.events.filter(event =>
    [event.message, ...(event.changes ?? []).flatMap(change => [historyFieldLabel(change.field), change.before, change.after])].join(' ').toLowerCase().includes(search) && (!from || localDate(new Date(event.at)) >= from) && (!to || localDate(new Date(event.at)) <= to)
  ).sort((a, b) => b.at.localeCompare(a.at)), [state.events, search, from, to]);
  const completed = records.filter(job => job.status === 'completed');
  const actuals = completed.map(job => getProductionResult(job)).filter(result => result.actualQuantityMt !== null);
  const plannedMt = records.filter(job => job.status !== 'cancelled').reduce((sum, job) => sum + job.quantityMt, 0);
  const actualMt = actuals.reduce((sum, result) => sum + result.actualQuantityMt!, 0);
  const hasFilters = query || from || to || (tab === 'records' && (status !== 'all' || line !== 'all'));
  const count = tab === 'records' ? records.length : events.length;
  const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
  useEffect(() => { setPage(previous => Math.min(previous, pages)); }, [pages]);
  const currentPage = Math.min(page, pages);
  const offset = (currentPage - 1) * PAGE_SIZE;
  const changeFilter = (change: () => void) => { change(); setPage(1); };
  const dateRange = from && to ? `${dateLabel(from, true)} – ${dateLabel(to, true)}` : from ? `From ${dateLabel(from, true)}` : to ? `Through ${dateLabel(to, true)}` : 'All dates';

  const activeFilters:ActiveFilter[]=[
    ...(query?[{id:'search',label:`Search: ${query}`,remove:()=>changeFilter(()=>setQuery(''))}]:[]),
    ...(from?[{id:'from',label:`From: ${dateLabel(from,true)}`,remove:()=>changeFilter(()=>setFrom(''))}]:[]),
    ...(to?[{id:'to',label:`Through: ${dateLabel(to,true)}`,remove:()=>changeFilter(()=>setTo(''))}]:[]),
    ...(tab==='records'&&line!=='all'?[{id:'line',label:line,remove:()=>changeFilter(()=>setLine('all'))}]:[]),
    ...(tab==='records'&&status!=='all'?[{id:'status',label:`Status: ${STATUS_NAMES[status]??status}`,remove:()=>changeFilter(()=>setStatus('all'))}]:[]),
  ];
  const openFilteredExport=()=>{
    try{setExportSnapshot({state,report:buildHistoryReport(state,records,[`Planning dates: ${dateRange}`,`Line: ${line==='all'?'All lines':line}`,`Status: ${STATUS_NAMES[status]??'All statuses'}`,`Search: ${query.trim()||'Any'}`])});}
    catch(reason){notify(reason instanceof Error?reason.message:'The History report could not be prepared.',true);}
  };
  return <div className="page history-page">
    {exportSnapshot&&<HistoryExportDialog {...exportSnapshot} onClose={()=>setExportSnapshot(null)} onPrint={report=>{setExportSnapshot(null);onPrint(report);}}/>}
    <div className="page-heading"><div><h1>Production history</h1><p>Review production records and the changes behind the plan.</p></div><div className="history-heading-actions">{tab==='records'&&<button type="button" className="button secondary" disabled={!records.length} onClick={openFilteredExport}><Download size={15}/>Export filtered results</button>}<span className="outline-badge"><Clock3 size={13}/>{storageMode === 'database' ? 'PostgreSQL records' : 'Offline records'}</span></div></div>
    {tab === 'records' ? <div className="history-stats" aria-label="Filtered production summary">
      <div><span>MATCHING RECORDS</span><strong data-summary="records">{records.length}</strong></div>
      <div><span>COMPLETED TASKS</span><strong data-summary="completed">{completed.length}</strong></div>
      <div><span>PLANNED OUTPUT</span><strong data-summary="planned">{numberLabel(plannedMt)}<small> MT</small></strong><small className="history-coverage">Cancelled tasks excluded</small></div>
      <div><span>RECORDED ACTUAL OUTPUT</span><strong data-summary="actual">{actuals.length ? numberLabel(actualMt) : '—'}<small> MT</small></strong><small className="history-coverage">{actuals.length} / {completed.length} completed tasks recorded</small></div>
    </div> : tab==='performance'?null:<p className="history-activity-summary" role="status"><strong>{events.length}</strong> matching activity entries · filtered by search and dates</p>}
    <section className="panel">
      <div className="tab-bar"><button aria-pressed={tab === 'records'} className={tab === 'records' ? 'active' : ''} onClick={() => changeFilter(() => setTab('records'))}>Production records<span>{state.jobs.length}</span></button><button aria-pressed={tab === 'activity'} className={tab === 'activity' ? 'active' : ''} onClick={() => changeFilter(() => setTab('activity'))}>Activity log<span>{state.events.length}</span></button><button aria-pressed={tab==='performance'} className={tab==='performance'?'active':''} onClick={()=>changeFilter(()=>setTab('performance'))}>Performance</button></div>
      {tab==='performance'?<Performance/>:<>
      <div className="table-filters">
        <SearchInput value={query} onChange={value => changeFilter(() => setQuery(value))}/>
        <div className="filter-dates"><CalendarDays size={15}/><input type="date" aria-label="History from date" value={from} onChange={e => changeFilter(() => { const value = e.target.value; setFrom(value); if (value && to && value > to) setTo(value); })}/><span>—</span><input type="date" aria-label="History to date" value={to} min={from} onChange={e => changeFilter(() => { const value = e.target.value; setTo(value); if (value && from && value < from) setFrom(value); })}/></div>
        {tab === 'records' && <><label className="status-filter line-filter"><span>Line</span><select aria-label="Filter line" value={line} onChange={e => changeFilter(() => setLine(e.target.value as LineId | 'all'))}><option value="all">All lines</option>{LINE_IDS.map(lineId => <option key={lineId} value={lineId}>{lineId}</option>)}</select></label><label className="status-filter"><ListFilter size={15}/><select aria-label="Filter status" value={status} onChange={e => changeFilter(() => setStatus(e.target.value))}><option value="all">All statuses</option><option value="pending">Not started</option><option value="issue">Issue</option><option value="running">Running</option><option value="paused">Paused</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></label></>}
        {hasFilters && <button className="text-link" onClick={() => changeFilter(() => { setQuery(''); setFrom(''); setTo(''); setStatus('all'); setLine('all'); })}>Clear filters</button>}
      </div>
      <ActiveFilters label="Active History filters" filters={activeFilters}/>
      <div className="date-scope" aria-label="History date and export context"><strong>{tab === 'records' ? 'Planning dates' : 'Activity dates'}: {dateRange}</strong><br/>Quick Excel / PDF: {dateLabel(date, true)} · all four lines. Quick reports ignore History filters.<details className="operation-help"><summary>Which export should I use?</summary><p>Use Export filtered results for every matching record across all pages. Use Date range report for other dates and PMs. Display preferences never remove columns from exports.</p></details></div>
      <RecordPagination controls={tab==='records'?<TableDisplayControls label="History" view={display}/>:undefined} label="History" position="top" total={count} page={currentPage} onChange={setPage} itemLabel={tab === 'records' ? 'matching records' : 'matching events'}/>
      {tab === 'records' ? (records.length ? <RecordTable memoryKey="history.table" label="History table" resetKey={`${currentPage}-${from}-${to}-${line}-${status}-${query}`}><table {...display.tableProps}><thead><tr><th>PLANNING DATE</th><th>PRODUCT / ORDER</th><th>LINE</th><th>PLANNED / ACTUAL</th><th {...display.column('start')}>ACTUAL START</th><th {...display.column('end')}>ACTUAL END</th><th>STATUS</th><th/></tr></thead><tbody>{records.slice(offset, offset + PAGE_SIZE).map(job => <tr className="clickable-row" key={job.id} onClick={() => openJob(job.id)}><td className="table-key-date">{dateLabel(job.date, true)}</td><td><div className="product-cell"><i style={{ background: productColor(job.productCode) }}/><div><strong>{productLabel(job)}</strong><small>{job.orderNo || 'No order reference'}</small></div></div></td><td><span className="line-tag">{job.lineId}</span></td><td><HistoryQuantity job={job} now={now}/></td><td className="tabular muted" {...display.column('start')}>{fullDateTime(job.actualStart)}</td><td className="tabular muted" {...display.column('end')}>{fullDateTime(job.actualEnd)}</td><td><StatusBadge status={job.status} issue={!!job.issue} paused={isJobPaused(job)}/></td><td><button className="icon-button" aria-label={'View ' + job.productCode + ' record'} onClick={e => { e.stopPropagation(); openJob(job.id); }}><ArrowUpRight size={16}/></button></td></tr>)}</tbody></table></RecordTable> : <EmptyState title="No matching records" text="Try another line, date range, status or product reference."/>) :
        events.length ? <div className="activity-list">{events.slice(offset, offset + PAGE_SIZE).map(event => <div className="activity-event" key={event.id}><span className={'activity-dot ' + event.type}/><div><strong>{event.message}</strong><span>{fullDateTime(event.at)} · {event.type.replace(/[._-]+/g, ' ')}</span><HistoryChanges event={event}/></div>{event.jobId && state.jobs.some(job => job.id === event.jobId) && <button className="icon-button" onClick={() => openJob(event.jobId!)} aria-label="Open related production"><ArrowUpRight size={16}/></button>}</div>)}</div> : <EmptyState title="No matching activity" text="Try another search or date range."/>}
      <RecordPagination label="History" position="bottom" total={count} page={currentPage} onChange={setPage} itemLabel={tab === 'records' ? 'matching records' : 'matching events'}/>
      <p className="history-export-note">Statistics include every matching record across all pages.</p></>}
    </section>
  </div>;
}

function HistoryQuantity({ job, now }: { job: Job; now: number }) {
  const result = getProductionResult(job, now);
  return <div className="history-output"><span>{numberLabel(job.quantityMt, 2)} MT planned</span>{job.status === 'completed' && <><strong>{result.actualQuantityMt === null ? 'Actual not recorded' : `${numberLabel(result.actualQuantityMt, 2)} MT actual`}</strong>{result.varianceMt !== null && <small className={result.varianceMt < 0 ? 'shortfall' : ''}>{outputVarianceLabel(result.varianceMt)}</small>}</>}{!!job.pauseIntervals?.length && <small>{stopDurationLabel(result.downtimeMinutes)} recorded stops</small>}</div>;
}
