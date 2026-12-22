import {useEffect,useRef,useState} from 'react';
import {useWorkspace} from '../lib/workspace';
import {DetailDialog} from './DetailDialog';
import {getWorkingHoursForDate,getShiftWindow} from '../domain/engine';
import {lineStops} from '../domain/startReminder';
import {dateLabel,downtimeRange,fromDateTimeInput,fullDateTime,toDateTimeInput} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import type {ScheduledJob} from '../domain/types';

export function LateStart({job,day,now,close}:{job:ScheduledJob;day:string;now:number;close:()=>void}) {
  const {state,commit,mutationLocked,hasConflict,revision,confirmedRetry,storageWarning}=useWorkspace();
  const initial=useRef({revision,nonce:confirmedRetry?.nonce});
  const [mode,setMode]=useState<'now'|'earlier'|'stop'>('now');
  const hours=getWorkingHoursForDate(state.settings,day,job.lineId);
  const window=getShiftWindow(hours,day);
  const [start,setStart]=useState(toDateTimeInput(Math.max(window.start,job.plannedStart??window.start)));
  const [end,setEnd]=useState(toDateTimeInput(now));
  const [reason,setReason]=useState('');
  const [error,setError]=useState('');
  const stale=revision!==initial.current.revision||!state.jobs.some(j=>j.id===job.id&&j.status==='pending'&&j.updatedAt===job.updatedAt);
  const locked=mutationLocked||hasConflict||stale||!!storageWarning;
  useEffect(()=>{
    if(confirmedRetry&&confirmedRetry.nonce!==initial.current.nonce&&['job.start','job.startEarlier','settings.update'].includes(confirmedRetry.type))close();
  },[confirmedRetry,close]);
  async function save(){
    if(locked)return;
    setError('');
    try{
      if(mode==='now'){
        if(await commit({type:'job.start',jobId:job.id},job.lineId+' started.'))close();
        return;
      }
      const from=fromDateTimeInput(start);
      const a=Date.parse(from);
      if(!reason.trim()||a>=Date.now())throw new Error('Enter an earlier time and a reason.');
      if(mode==='earlier'){
        if(await commit({type:'job.startEarlier',jobId:job.id,actualStart:from,reason:reason.trim()},'Earlier start recorded. Production is running.'))close();
        return;
      }
      const b=Date.parse(fromDateTimeInput(end));
      if(a<window.start||b>window.end||b<=a||b>Date.now())throw new Error('Choose a finished stop within this PM shift. End must follow start.');
      const overlaps=(s:number,e:number)=>s<b&&e>a;
      if(lineStops(state.settings,day,job.lineId).some(d=>overlaps(d.start,d.end)))throw new Error('This overlaps an existing unavailable period.');
      if(state.jobs.some(j=>j.lineId===job.lineId&&j.actualStart&&overlaps(Date.parse(j.actualStart),j.actualEnd?Date.parse(j.actualEnd):Date.now())))
        throw new Error('This overlaps recorded production. Check the times first.');
      const stop={id:crypto.randomUUID(),date:day,lineId:job.lineId,start:start.slice(11,16),end:end.slice(11,16),reason:reason.trim()};
      const interval=downtimeRange(stop,hours.dayStart);
      if(interval.start!==a||interval.end!==b)throw new Error('Check the shift date and time.');
      if(await commit({type:'settings.update',settings:{...state.settings,downtime:[...state.settings.downtime,stop]}},'Downtime saved. Pending work recalculated.'))close();
    }catch(e){setError(e instanceof Error?e.message:'Check the selected times.');}
  }
  return <DetailDialog title="Review overdue start" subtitle={job.lineId+' · '+productLabel(job)+' · Planned '+fullDateTime(job.plannedStart)+' MYT'} closeLabel="Close overdue start" onClose={close}>
    <form className="late-entry" onSubmit={e=>{e.preventDefault();void save();}}>
      <div className="order-views" role="group" aria-label="Start options">{(['now','earlier','stop'] as const).map((v,i)=>
        <button key={v} type="button" aria-pressed={mode===v} onClick={()=>{setMode(v);setError('');}}>{['Start now','Already started','Record downtime'][i]}</button>)}</div>
      {mode==='now'?<p>Start this batch at the current time.</p>:<>
        <label className="field">{mode==='stop'?'Stop began (MYT)':'Actual start (MYT)'}<input type="datetime-local" required value={start} max={toDateTimeInput(now)} onChange={e=>setStart(e.target.value)}/></label>
        {mode==='stop'&&<><label className="field">Stop ended (MYT)<input type="datetime-local" required value={end} max={toDateTimeInput(now)} onChange={e=>setEnd(e.target.value)}/></label>
          <p>Save an unavailable period on {job.lineId} for {dateLabel(day,true)}. Pending work will be recalculated. The batch will remain unstarted.</p></>}
        <label className="field">Reason<textarea rows={2} maxLength={1000} required value={reason} onChange={e=>setReason(e.target.value)}/></label>
      </>}
      {stale&&<p role="alert">Planning changed. Reopen this reminder to check current times.</p>}
      {error&&<p className="data-error" role="alert">{error}</p>}
      <button className="button primary" disabled={locked||(mode!=='now'&&!reason.trim())}>{mode==='stop'?'Save downtime':mode==='earlier'?'Record earlier start':'Confirm start'}</button>
    </form>
  </DetailDialog>;
}
