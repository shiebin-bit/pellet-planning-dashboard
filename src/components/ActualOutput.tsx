import { useEffect,useRef,useState } from 'react';
import { CheckCheck,Save } from 'lucide-react';
import type { Job, ScheduledJob } from '../domain/types';
import { getProductionResult } from '../domain/production-results';
import { useWorkspace } from '../lib/workspace';
import { durationLabel,numberLabel,outputVarianceLabel as varianceText } from '../lib/format';
import './ActualOutput.css';

export function ActualOutputForm({job,received,retry,completing,onCancel,onSaved,formId,onValidityChange}:{job:Job;received:number|null|'error';retry:()=>void;completing:boolean;onCancel:()=>void;onSaved:()=>void;formId?:string;onValidityChange?:(valid:boolean)=>void}) {
  const {state,commit,openJob,toast,busy,storageWarning,storageMode,refresh,hasConflict,resolveConflict,mutationLocked}=useWorkspace();
  const result=getProductionResult(job);
  const bags=job.mode==='bags';
  const unit=bags?'Bags':'MT';
  const weight=job.bagWeightKgSnapshot??state.settings.bagWeightKg;
  const native=(mt:number)=>bags?Number((mt*1000/weight).toFixed(6)):mt;
  const planned=bags?job.bagCount??native(job.quantityMt):job.quantityMt;
  const initial=()=>completing?String(planned):result.actualQuantityMt===null?'':String(native(result.actualQuantityMt));
  const [quantity,setQuantity]=useState(initial);
  const [note,setNote]=useState(job.completionNote??'');
  const [failed,setFailed]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{input.current?.focus();input.current?.select();},[]);
  const total=quantity.trim()===''?null:Number(quantity);
  const posted=job.inventoryItemId?received:0;
  const value=total===null?null:bags?total*weight/1000:total;
  const delta=typeof posted==='number'&&total!==null?Number((total-posted).toFixed(3)):null;
  const valid=value!==null&&Number.isFinite(value)&&value>=0&&delta!==null&&delta>=0&&(!bags||Number.isSafeInteger(total));
  useEffect(()=>{onValidityChange?.(valid);},[valid,onValidityChange]);
  const variance=valid?value-job.quantityMt:null;
  return <form id={formId} className="actual-output-form" aria-label={completing?'Complete production':'Record actual output'} onSubmit={async event=>{
    event.preventDefault();
    if(!valid||hasConflict){input.current?.focus();return;}
    const saved=await commit({type:completing?'job.complete':'job.recordActual',jobId:job.id,actualQuantityMt:value!,completionNote:note},completing?'Production completed. Actual output and end time recorded.':'Actual output saved.');
    if(saved){
      onSaved();
      if(completing && job.inventoryItemId && value!=null && value < job.quantityMt-1e-8 &&
        (job.sourceOrderId||job.sourceAllocations?.length))openJob(job.id);
    }else setFailed(true);
  }}>
    <label className="field">Final total ({unit})<div className="input-with-unit"><input ref={input} aria-label={'Actual quantity ('+unit+')'} required disabled={mutationLocked||hasConflict} type="number" min="0" step={bags?'1':'0.001'} value={quantity} onChange={event=>setQuantity(event.target.value)}/><span>{unit}</span></div><small>Planned target: {planned} {unit}{bags&&' / '+weight+' kg per bag'}</small></label>
    {bags&&total!==null&&(!Number.isSafeInteger(total)?<small role="alert">Enter whole bags.</small>:<strong>{value?.toFixed(3)} MT total</strong>)}
    {job.inventoryItemId&&<div aria-live="polite">
      {posted==='error'?<p role="alert">Cannot read stock receipts. <button type="button" className="text-link" onClick={retry}>Retry</button></p>
        :posted===null?'Checking receipts...':<><span>Already recorded: {posted} {unit}. Include these in the final total.</span>
          {delta!==null&&delta<0?<p role="alert">Total is below recorded receipts. Correct the receipt in Stock first.</p>:valid&&<p><strong>To add to stock: {delta} {unit}</strong></p>}</>}
    </div>}
    {valid&&<p className={'output-preview '+(variance!==null&&variance<0?'shortfall':'')} aria-live="polite">{varianceText(variance)}</p>}
    <label className="field">Completion note (optional)<textarea rows={2} maxLength={1000} disabled={mutationLocked||hasConflict} value={note} onChange={event=>setNote(event.target.value)} placeholder="Reason for any difference or handover note…"/></label>
    <p className="field-help">{completing?'Confirm done records the current time as the actual end.'+(result.isPaused?' It also closes the ongoing pause at the same time.':''):'This updates actual output while keeping the recorded times and planned schedule.'}</p>
    {failed&&toast?.error&&<p role="alert" className="output-error">{toast.message}</p>}
    {hasConflict&&<p role="alert" className="output-error">Another planner changed this workspace. Your values are preserved. <button type="button" className="text-link" onClick={()=>{setQuantity(initial());setNote(job.completionNote??'');setFailed(false);resolveConflict();}}>Reload latest output</button></p>}
    {storageMode==='database'&&storageWarning&&<button type="button" className="text-link" disabled={busy} onClick={()=>void refresh()}>Retry connection</button>}
    {!formId&&<div className="output-form-actions"><button type="button" className="button secondary" disabled={mutationLocked} onClick={onCancel}>Cancel {completing?'completion':'changes'}</button><button type="submit" className="button primary" disabled={!valid||mutationLocked||hasConflict}>{completing?<CheckCheck size={16}/>:<Save size={16}/>} {busy?'Saving…':completing?'Confirm done':'Save actual output'}</button></div>}
  </form>;
}

export function ActualOutputResult({job}:{job:ScheduledJob}) {
  const result=getProductionResult(job);
  const timeDifference=result.elapsedMinutes===null?null:result.elapsedMinutes-job.durationMinutes;
  return <div className="actual-output-result">
    <div className="output-comparison"><div><span>Planned target</span><strong>{numberLabel(job.quantityMt,2)} <small>MT</small></strong></div><div><span>Actual output</span><strong>{result.actualQuantityMt===null?'Not recorded':<>{numberLabel(result.actualQuantityMt,2)} <small>MT</small></>}</strong></div></div>
    {result.varianceMt!==null&&<p className={'output-preview '+(result.varianceMt<0?'shortfall':'')}>{varianceText(result.varianceMt)}</p>}
    {timeDifference!==null&&<div className="actual-time-row"><span>Elapsed vs planned production</span><strong>{Math.abs(timeDifference)<0.5?'Same duration':`${durationLabel(Math.abs(timeDifference))} ${timeDifference>0?'longer':'shorter'}`}</strong></div>}
    {job.completionNote&&<p className="output-note"><strong>Completion note</strong>{job.completionNote}</p>}
  </div>;
}
