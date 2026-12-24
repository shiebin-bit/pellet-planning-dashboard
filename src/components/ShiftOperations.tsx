import {useEffect,useState} from 'react';
import {History} from 'lucide-react';
import {DetailDialog} from './DetailDialog';
import {useWorkspace} from '../lib/workspace';
import {inventoryRequest} from '../lib/inventoryApi';
import {dateLabel,fullDateTime,quantityLabel} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import type {ShiftItem,Transfer} from '../domain/handover';
import type {CardSnapshot,VersionPreview} from '../domain/versionHistory';
import './ShiftOperations.css';

function useReview<T extends {revision:number}>(path:string){
  const {revision,refresh}=useWorkspace();
  const [request,set]=useState<{path:string;value?:T;error?:string}>();
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    if(!path)return;
    let active=true;
    set(undefined);
    inventoryRequest<T>(path).then(value=>{if(active)set({path,value});}).catch(e=>{if(active)set({path,error:e.message});});
    return ()=>{active=false;};
  },[path,revision,attempt]);
  const result=request?.path===path?request:undefined;
  const data=result?.value;
  const error=result?.error||(data&&data.revision!==revision?'Workspace changed. Refresh before continuing.':'');
  return {data:error?undefined:data,notice:error?<p role="alert">{error} <button className="text-link" onClick={()=>{void refresh();retry(i=>i+1);}}>Retry</button></p>:!data?<p role="status">Loading…</p>:null};
}

function Card({value}:{value?:CardSnapshot}){
  if(!value)return <>—</>;
  const {job:j,start,end}=value;
  return <><strong>{j.lineId} · {productLabel(j)} · {j.mode==='bags'?j.bagCount+' Bags':quantityLabel(j.quantityMt)+' MT'}</strong>
    <small>{j.orderNo||'Stock'} · {j.positionLocked?'Locked':j.status} · #{j.sequence}</small>
    <small>{start&&end?fullDateTime(start)+' – '+fullDateTime(end):'No scheduled time'}</small>
    {(j.bin||j.remarks)&&<small>{[j.bin&&'Bin '+j.bin,j.remarks].filter(Boolean).join(' · ')}</small>}</>;
}
const actions:Record<string,string>={'planning.restoreVersion':'Plan restored','job.move':'Batch moved','job.clearPendingDay':'Day cleared','planning.fillGap':'Gap filled','planning.reoptimise':'Re-optimised','planning.commitDraft':'Draft applied','job.positionLock':'Position lock changed','job.createFromSources':'Order planned','job.create':'Production added'};
export function VersionDialog({date,close}:{date:string;close:()=>void}){
  const {commit,mutationLocked,hasConflict,revision}=useWorkspace();
  const [base,left]=useState(''),[target,right]=useState('');
  const [confirmed,confirm]=useState(false);
  const {data,notice}=useReview<VersionPreview>('/api/planning/versions?date='+date+(base?'&base='+base:'')+(target?'&target='+target:''));
  useEffect(()=>confirm(false),[base,target,revision]);
  const options=data?.versions.map(v=><option key={v.revision} value={v.revision}>#{v.revision} · {fullDateTime(v.at)} · {actions[v.action]??v.action.replace(/([a-z])([A-Z])/g,'$1 $2').replaceAll('.',' ')} · {v.actor} · {v.count} cards</option>);
  return <DetailDialog title="Planning versions" subtitle={dateLabel(date)+' · Last 30 saved plans for this date. The starting plan is captured at the first change.'} closeLabel="Close versions" onClose={close}>
    {notice??(data&&data.versions.length?<><div className="version-selectors">
      <label className="field">Compare from<select value={base} onChange={e=>left(e.target.value)}><option value="">Current plan</option>{options}</select></label>
      <label className="field">Compare with<select value={target||String(data.target)} onChange={e=>right(e.target.value)}>{options}</select></label>
    </div>
    <p className="data-note">{base||data.blocked?'Historical comparison. No changes will be saved.':'Restore preview under current production rules. Started, locked, flagged and posted batches stay in place. Newer unstarted cards missing from this version will be cancelled.'}</p>
    {data.changes.length?<div className="ops-scroll"><table className="ops-grid versions"><thead><tr><th>Change</th><th>{base?'Version #'+base:'Current'}</th><th>{base||data.blocked?'Saved version':'After restore'}</th></tr></thead>
      <tbody>{data.changes.map((c,i)=><tr key={i}><th>{!c.before?'Add':!c.after?(base||data.blocked?'Removed':'Cancel'):'Change'}</th><td><Card value={c.before}/></td><td><Card value={c.after}/></td></tr>)}</tbody></table></div>:<p>No differences.</p>}
    {data.blocked?<p className="notice warning">{data.blocked}</p>:<label><input type="checkbox" checked={confirmed} onChange={e=>confirm(e.target.checked)}/> I reviewed all {data.changes.length} changes for {dateLabel(date)}.</label>}
    <div className="ops-footer"><button className="button secondary" onClick={close}>Close</button>
      {!base&&!data.blocked&&<button className="button primary" disabled={!confirmed||hasConflict||mutationLocked||!data.changes.length}
        onClick={async()=>{if(data.target!==null&&await commit({type:'planning.restoreVersion',date,revision:data.target},'Restored eligible planning cards.'))close();}}><History size={16}/>Restore version</button>}</div></>:<p>No saved changes yet. The first edit will capture the starting plan.</p>)}
  </DetailDialog>;
}

type HistoryData={revision:number;items:ShiftItem[];transfers:Transfer[]};
function Contents({items}:{items:ShiftItem[]}){
  return items.length?<ul className="transfer-items">{items.map(i=><li key={i.kind+i.id}><b>{i.kind==='card'?'Production':'Open note'}</b><span>{i.label}</span></li>)}</ul>:<p>No unfinished batches or open notes for this shift.</p>;
}

export function ShiftSignOff({date}:{date:string}){
  const {canEdit,commit,mutationLocked,hasConflict,revision}=useWorkspace();
  const {data,notice}=useReview<HistoryData>(date?'/api/handover/transfers?date='+date:'');
  const [selection,select]=useState('');
  useEffect(()=>select(''),[date,revision]);
  const transfer=data?.transfers.find(t=>t.id===selection);
  const submit=selection==='new';
  const blocked=mutationLocked||hasConflict;
  if(!date)return null;
  return <section className="shift-sign panel">
    <div className="sign-head"><div><h2>Shift confirmation · {dateLabel(date,true)}</h2>
      <p className="data-note">Unfinished production and open notes through this date carry forward. Confirming receipt keeps them open.</p></div>
      {canEdit&&<button className="button secondary" disabled={!data||blocked||data.transfers.some(t=>t.date===date&&!t.acknowledgedAt)} onClick={()=>select('new')}>Hand over</button>}
    </div>
    {notice}
    {data&&<>
      <p className="shift-count">{data.items.filter(i=>i.kind==='card').length} unfinished batches · {data.items.filter(i=>i.kind==='note').length} open notes</p>
      {data.transfers.map(t=><div key={t.id} className="sign-record">
        <div><strong>{dateLabel(t.date,true)} · {t.submittedBy}</strong> · {fullDateTime(t.submittedAt)}
          <small>{t.acknowledgedAt?'Received by '+t.acknowledgedBy+' · '+fullDateTime(t.acknowledgedAt):'Awaiting acknowledgement'}</small></div>
        <button className="text-link" onClick={()=>select(t.id)}>{canEdit&&!t.acknowledgedAt?'Review & acknowledge':'View submitted items'}</button></div>)}
      {(submit||transfer)&&<DetailDialog title={submit?'Hand over shift':'Shift handover record'} subtitle={transfer?dateLabel(transfer.date)+' · Sent by '+transfer.submittedBy+' · '+fullDateTime(transfer.submittedAt):dateLabel(date)+' · Review the items to share with the next shift.'} closeLabel="Close shift review" onClose={()=>select('')}>
        <Contents items={transfer?.items??data.items}/>
        <p className="data-note">The submitted list stays on record. Acknowledging receipt does not complete jobs, move stock or mark notes handled.</p>
        <div className="ops-footer"><button className="button secondary" onClick={()=>select('')}>Close</button>
          {canEdit&&!transfer?.acknowledgedAt&&<button className="button primary" disabled={blocked} onClick={async()=>{
            const ok=await commit(transfer?{type:'handover.acknowledge',transferId:transfer.id}:{type:'handover.submit',date},transfer?'Handover acknowledged.':'Shift handed over.');
            if(ok)select('');
          }}>{transfer?'Acknowledge':'Confirm handover'}</button>}</div>
      </DetailDialog>}
    </>}
  </section>;
}
