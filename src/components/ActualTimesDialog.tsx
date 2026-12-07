import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import type { ScheduledJob } from '../domain/types';
import { useWorkspace } from '../lib/workspace';
import { fromDateTimeInput, fullDateTime, toDateTimeInput } from '../lib/format';
import { confirmLeave, useLeaveGuard } from '../lib/leaveGuard';
import { useModal } from './useModal';
import './ProductionEditor.css';

export function ActualTimesDialog({job,onClose}:{job:ScheduledJob;onClose:()=>void}) {
  const {commit,mutationLocked,hasConflict,toast,confirmedRetry,storageWarning,refresh}=useWorkspace();
  const initialStart=toDateTimeInput(job.actualStart),initialEnd=toDateTimeInput(job.actualEnd);
  const [start,setStart]=useState(initialStart);
  const [end,setEnd]=useState(initialEnd);
  const [reason,setReason]=useState('');
  const [failed,setFailed]=useState(false);
  const [error,setError]=useState('');
  const retryAtMount=useRef(confirmedRetry?.nonce??0);
  const changed=start!==initialStart||end!==initialEnd;
  useLeaveGuard('actual-times',changed||!!reason,'Your actual production time correction has not been saved.');
  const close=()=>{if(!mutationLocked&&confirmLeave('actual-times'))onClose();};
  const modal=useModal(close,true);
  useEffect(()=>{if(confirmedRetry&&confirmedRetry.nonce>retryAtMount.current&&confirmedRetry.type==='job.correctActualTimes')onClose();},[confirmedRetry?.nonce]);
  useEffect(()=>{if(failed&&toast?.error)setError(toast.message);},[failed,toast]);
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    if(!changed||!start||!reason.trim()||mutationLocked||hasConflict||(job.status==='completed'&&!end))return;
    setError('');setFailed(false);
    try {
      const actualStart=start===initialStart?job.actualStart!:fromDateTimeInput(start);
      const actualEnd=job.status==='completed'?(end===initialEnd?job.actualEnd!:fromDateTimeInput(end)):undefined;
      if(actualEnd&&Date.parse(actualEnd)<Date.parse(actualStart)){setError('Actual end must be at or after actual start.');return;}
      if(await commit({type:'job.correctActualTimes',jobId:job.id,actualStart,...(actualEnd?{actualEnd}:{}),reason:reason.trim()},'Actual production times corrected. Output and stock movements retained.'))onClose();
      else setFailed(true);
    } catch {setError('Enter valid start and end dates and times.');}
  }
  return createPortal(<div className="editor-layer"><button type="button" className="editor-scrim" disabled={mutationLocked} onClick={close} aria-label="Close actual-time correction"/>
    <section ref={modal} className="production-editor actual-times-dialog" role="dialog" aria-modal="true" aria-labelledby="actual-times-title" tabIndex={-1}>
      <header className="editor-header"><div><h2 id="actual-times-title">Correct actual production times</h2><p>{job.lineId} · All dates and times are Malaysia time (UTC+8).</p></div><button type="button" className="icon-button" disabled={mutationLocked} onClick={close} aria-label="Close actual-time correction"><X size={20}/></button></header>
      <form onSubmit={submit}>
        <div className="editor-body">
          <p>Use this when Start or Done was recorded late. The card keeps its status, quantities and stock entries. Recorded pauses must fit inside the corrected times; other actual work on this PM cannot overlap.</p>
          <p className="field-help">Currently recorded: {fullDateTime(job.actualStart)}{job.status==='completed'?` to ${fullDateTime(job.actualEnd)}`:' to now'}.</p>
          <div className="field-grid">
            <label className="field">Actual start (MYT)<input type="datetime-local" required value={start} disabled={mutationLocked||hasConflict} onChange={event=>setStart(event.target.value)}/></label>
            {job.status==='completed'&&<label className="field">Actual end (MYT)<input type="datetime-local" required value={end} disabled={mutationLocked||hasConflict} onChange={event=>setEnd(event.target.value)}/></label>}
          </div>
          {job.status==='running'&&<p className="field-help">This card is still running. Mark it as done with its final output before correcting an end time.</p>}
          <label className="field">Reason for time correction<textarea required rows={3} maxLength={1000} value={reason} disabled={mutationLocked||hasConflict} onChange={event=>setReason(event.target.value)} placeholder="For example, production started at 07:30 but Start was pressed at 08:15."/></label>
          {hasConflict&&<p className="notice warning" role="alert">This workspace changed. Your entries are preserved. Close this form after noting your changes, review the latest card, then correct its times again.</p>}
          {storageWarning&&<p className="notice warning" role="alert">{storageWarning} <button type="button" className="text-link" onClick={()=>void refresh()}>Retry connection</button></p>}
          {error&&<p className="data-error" role="alert">{error}</p>}
          <p className="field-help">This corrects actual runtime only. It does not change receipt or collection dates, or silently move the remaining plan. The previous values and reason stay in Activity.</p>
        </div>
        <footer className="editor-footer"><button type="button" className="button secondary" disabled={mutationLocked} onClick={close}>Cancel correction</button><button type="submit" className="button primary" disabled={mutationLocked||hasConflict||!changed||!start||!reason.trim()||(job.status==='completed'&&!end)}>{mutationLocked?'Saving…':'Save corrected times'}</button></footer>
      </form>
    </section>
  </div>,document.body);
}
