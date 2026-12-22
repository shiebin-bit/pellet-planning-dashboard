import { useEffect, useRef, useState } from 'react';
import { CheckCheck, Focus, LayoutDashboard, PackagePlus, Pause, Play } from 'lucide-react';
import {quantityLabel} from '../lib/format';
import {startReminder} from '../domain/startReminder';
import {LateStart} from './LateStart';
import type {ScheduledJob} from '../domain/types';
import { wallboardLine } from '../domain/wallboard';
import { isJobPaused } from '../domain/production-results';
import type { Job } from '../domain/types';
import { dateLabel, fullDateTime, localDate, numberLabel, timeLabel } from '../lib/format';
import { useLiveProduction } from '../lib/liveProduction';
import { productLabel } from '../lib/productLabel';
import { useWorkspace } from '../lib/workspace';
import { ActualOutputForm } from './ActualOutput';
import { DetailDialog } from './DetailDialog';
import { ReceiptEntry } from './InventoryWorkspace';
import { LiveProduction } from './LiveProduction';
import { StatusBadge } from './Shared';
import './QuickEntry.css';

const actionLabels = { receipt: 'Record quantity', pause: 'Pause production', done: 'Complete production', start: 'Start production' };
type Action = keyof typeof actionLabels;
const quantity = (job: Job) => job.mode === 'bags' && job.bagCount != null
  ? numberLabel(job.bagCount, 0) + ' Bags' : quantityLabel(job.quantityMt) + ' MT';

export function QuickEntry({focused, onFocusChange}: {focused: boolean; onFocusChange: (value:boolean)=>void}) {
  const { state, board, openJob, commit, mutationLocked, hasConflict, canEdit, storageWarning, refresh } = useWorkspace();
  const { now, jobs, stale, retry } = useLiveProduction();
  const [overdue,setOverdue]=useState<ScheduledJob|null>(null);
  const [action, setAction] = useState<{id:string; type:Action} | null>(null);
  const today = localDate(new Date(now));
  const locked = mutationLocked || hasConflict || !!storageWarning;
  const selected = action && state.jobs.find(job => job.id === action.id);
  const close = () => setAction(null);
  return <>
    <div className="page-heading quick-heading">
      <h1>Production overview</h1>
      <button type="button" className="button secondary" aria-pressed={focused} onClick={() => onFocusChange(!focused)}>
        {focused ? <><LayoutDashboard size={16}/>Full overview</> : <><Focus size={16}/>{canEdit ? 'Quick entry' : 'Focus on lines'}</>}
      </button>
    </div>
    <section className={'quick-lines' + (focused ? ' focused' : '')} aria-label="Live production lines">
      <div className="quick-caption"><h2>Live lines <span>· {timeLabel(now)} MYT</span></h2>
        <span>Next batch from <strong>{dateLabel(board.date,true)}</strong>{today !== board.date && ' · not today'}</span>
      </div>
      {(storageWarning || stale) && <p className="notice warning" role="alert">Last known data. Check the connection before recording output. <button type="button" className="text-link" onClick={()=>storageWarning ? void refresh() : retry()}>Retry</button></p>}
      <div className="quick-grid quick-labels" aria-hidden="true"><span>Line</span><span>Current production</span><span>Actual / planned</span><span>Next batch</span><span>{canEdit ? 'Actions' : 'Line notes'}</span></div>
      {board.lines.map(line => {
        const {current, activeCount, upcoming} = wallboardLine(line, state.jobs);
        const next = upcoming[0];
        const reminder=!current&&!storageWarning&&!stale?startReminder(line,state.settings,board.date,now,next):null;
        const late=reminder?.kind==='urgent'||reminder?.kind==='overdue';
        const paused = current && isJobPaused(current);
        const reason = current?.pauseIntervals?.find(p => !p.resumedAt)?.reason;
        const progress = current && activeCount===1 ? jobs.get(current.id) : undefined;
        const showAction = (type:Action) => setAction({id:(current ?? next).id, type});
        const issue = current?.issue || next?.issue;
        return <article key={line.lineId} className={'quick-grid quick-line ' + (issue ? 'issue' : paused ? 'paused' : current ? 'running' : '')} aria-label={line.lineId + ' live'}>
          <h3>{line.lineId}</h3>
          <div className="quick-current">
            {current ? <>
              <div><button className="quick-product" onClick={()=>openJob(current.id)}>{productLabel(current)}</button>
              <StatusBadge status={current.status} issue={!!current.issue} paused={!!paused}/></div>
              <small>{current.mode === 'bags' ? 'Bags' : 'Bulk'} · Started {fullDateTime(current.actualStart)}</small>
              {current.issue && <strong className="quick-warning">{current.issue.reason}</strong>}
              {paused && <strong className="quick-stop">Paused · {reason}</strong>}
            </> : <span className="quick-idle">{reminder?.kind==='stop'?'Unavailable':'Idle'}</span>}
            {reminder&&(late&&canEdit&&next&&!next.issue&&next.quantityMt>0?
              <button type="button" className={'start-reminder '+reminder.kind} disabled={locked} onClick={()=>setOverdue(next)}>{reminder.text}</button>:
              <span className={'start-reminder '+reminder.kind}>{reminder.text}</span>)}
          </div>
          <div className="quick-output">
            {activeCount>1 ? <small>Multiple runs · estimate unavailable</small> : current?.inventoryItemId ? progress?.actualTotal != null ? <LiveProduction jobId={current.id} compact queue={upcoming}/> : <small>{stale ? 'Unavailable' : 'Checking receipts…'}</small>
              : current ? <><strong>{current.actualQuantityMt == null ? 'Not recorded' : quantityLabel(current.actualQuantityMt)+' MT'}</strong><small>{quantity(current)} planned</small><small>{paused?'Paused':'Insufficient data'}</small></> : '—'}
          </div>
          <div className="quick-next">
            {next ? <><div><button className="quick-product" onClick={()=>openJob(next.id)}>{productLabel(next)}</button><span>{quantity(next)}</span></div>
              <small>{next.plannedStart == null ? 'Unscheduled' : fullDateTime(next.plannedStart)}{upcoming.length>1 && ' · +'+(upcoming.length-1)+' more'}</small>
              {next.issue && <strong className="quick-warning">Next batch · {next.issue.reason}</strong>}</> : <span className="quick-idle">No pending batch</span>}
          </div>
          <div className="quick-actions">
            {activeCount>1 ? <strong className="quick-warning">{activeCount} runs active. Check the board.</strong>
              : !canEdit ? <span className="quick-idle">{current?.issue || paused || next?.issue ? 'Check line' : current ? 'Running' : next ? 'Scheduled' : 'No work queued'}</span>
              : current ? <>
                {current.inventoryItemId && <button className="button secondary" disabled={locked || stale || progress?.actualTotal == null} onClick={()=>showAction('receipt')}><PackagePlus size={15}/>Record quantity</button>}
                {paused ? <button className="button secondary" disabled={locked} onClick={()=>void commit({type:'job.resume',jobId:current.id},line.lineId+' resumed.')}><Play size={14}/>Resume</button>
                  : <button className="button secondary" disabled={locked} onClick={()=>showAction('pause')}><Pause size={14}/>Pause</button>}
                <button className="button primary" disabled={locked || (!!current.inventoryItemId && (stale || progress?.actualTotal == null))} onClick={()=>showAction('done')}><CheckCheck size={16}/>Done</button>
              </> : next ? next.issue || !next.quantityMt ? <button className="button secondary" onClick={()=>openJob(next.id)}>Review batch</button>
                : <button className="button primary" disabled={locked} onClick={()=>next.date!==today || board.date!==today ? showAction('start') : void commit({type:'job.start',jobId:next.id},line.lineId+' started.')}><Play size={14}/>Start {productLabel(next)}</button> : null}
          </div>
        </article>;
      })}
    </section>
    {overdue&&canEdit&&<LateStart job={overdue} day={board.date} now={now} close={()=>setOverdue(null)}/>}
    {action && selected && canEdit && <EntryDialog key={selected.id} job={selected} type={action.type} close={close}/>}
  </>;
}

function EntryDialog({job,type,close}:{job:Job;type:Action;close:()=>void}) {
  const {commit,mutationLocked,hasConflict,storageWarning,confirmedRetry} = useWorkspace();
  const initialRetry = useRef(confirmedRetry?.nonce);
  useEffect(() => {
    if (confirmedRetry && confirmedRetry.nonce !== initialRetry.current) close();
  }, [confirmedRetry,close]);
  const {jobs,stale,retry} = useLiveProduction();
  const [reason,setReason] = useState('');
  const actual = jobs.get(job.id)?.actualTotal;
  const originalTotal = useRef(actual);
  const originalJob = useRef(job);
  const valid = type==='start' ? job.status==='pending' && !job.issue : job.status==='running' && (type!=='pause' || !isJobPaused(job));
  const needsReceipt = !!job.inventoryItemId && (type==='receipt'||type==='done');
  return <DetailDialog title={actionLabels[type]} subtitle={job.lineId+' · '+productLabel(job)+' · '+quantity(job)+' planned · '+dateLabel(job.date,true)} onClose={close} closeLabel="Close quick entry">
    <div className="quick-dialog" inert={!!storageWarning}>
      {!valid || job.updatedAt !== originalJob.current.updatedAt || (needsReceipt && actual != null && actual !== originalTotal.current) ? <p role="alert">The production details changed. Close this window and check the current run.</p>
        : needsReceipt && (stale || actual == null) ? <p role="alert">Checking the latest stock receipts. <button className="text-link" onClick={retry}>Retry</button></p>
        : type==='done' ? <ActualOutputForm job={job} completing received={actual ?? null} retry={retry} onSaved={close} onCancel={close}/>
        : type==='receipt' ? <ReceiptEntry job={job} recorded={actual!} onSaved={close}/>
        : <form onSubmit={async e=>{
          e.preventDefault();
          if (mutationLocked || hasConflict || (type==='pause' && !reason.trim())) return;
          if (await commit(type==='pause' ? {type:'job.pause',jobId:job.id,reason:reason.trim()} : {type:'job.start',jobId:job.id},
            job.lineId+(type==='pause'?' paused. Stop time recorded.':' started.'))) close();
        }}>
          {type==='pause' ? <label className="field">Reason for pause<textarea required maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)} rows={3}/></label>
            : <p>This batch is from a different planning date. Starting now records the current time in Malaysia.</p>}
          <button className="button primary" disabled={mutationLocked||hasConflict||(type==='pause'&&!reason.trim())}>{type==='pause'?'Confirm pause':'Start now'}</button>
        </form>}
    </div>
  </DetailDialog>;
}
