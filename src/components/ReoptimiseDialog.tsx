import {useEffect,useState} from 'react';
import {DetailDialog} from './DetailDialog';
import {inventoryRequest} from '../lib/inventoryApi';
import {dateLabel,fullDateTime,timeLabel} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import {useWorkspace} from '../lib/workspace';
import type {PlanReview,Metrics} from '../domain/reoptimise';
import './Operations.css';

function Differences({review:r}:{review:PlanReview}){
  const items:[keyof Metrics,string][]=[['utilisation','Production utilisation'],['late','Late orders with known Issue Date'],['changes','Changeovers'],['spill','Batches beyond shift'],['finish','Estimated finish (MYT)']];
  function value(k:keyof Metrics,v:number|null){return v===null?'—':k==='finish'?fullDateTime(v):k==='utilisation'?v+'%':v;}
  return <div className="ops-scroll"><table className="ops-grid"><thead><tr><th>Selected shift</th><th>Current</th><th>Suggested</th><th>Difference</th></tr></thead>
    <tbody>{items.map(([k,label])=>{
      const a=r.before[k],b=r.after[k];
      const delta=a===null||b===null?null:k==='finish'?Math.round((b-a)/60000):Number((b-a).toFixed(1));
      const tone=delta===null||!delta||k==='utilisation'?'':delta<0?'metric-gain':'metric-cost';
      return <tr key={k}><th>{label}</th><td>{value(k,a)}</td><td><strong>{value(k,b)}</strong></td>
        <td className={tone}>{delta===null?'—':!delta?'No change':(delta>0?'+':'−')+Math.abs(delta)+(k==='finish'?' min':k==='utilisation'?' pp':'')}</td></tr>;
    })}</tbody></table></div>;
}

function ChangedTimeline({review:r}:{review:PlanReview}){
  const end=Math.max(r.shiftEnd,...r.changes.flatMap(c=>[c.end,c.previousEnd]));
  const span=end-r.shiftStart;
  return <div className="change-preview">
    <p className="data-note">Changed batches only · {fullDateTime(r.shiftStart)} — {fullDateTime(end)} MYT. Grey shows current times. Blue shows proposed times.</p>
    {r.changes.map(m=><div key={m.id} className="change-pair">
      <strong>{productLabel({productCode:m.product,description:m.description})} · {m.reference}</strong>
      {([['Current',m.from,m.before,m.previousEnd],['Proposed',m.to,m.after,m.end]] as const).map(([label,line,a,b])=>
        <div className="change-span" key={label}><span>{label} · {line}</span><div><i style={{left:(a-r.shiftStart)/span*100+'%',width:(b-a)/span*100+'%'}}/></div>
          <span>{timeLabel(a)}–{timeLabel(b)}</span></div>)}
      <small>{m.reason}</small>
    </div>)}
  </div>;
}

export function ReoptimiseDialog({date,close}:{date:string;close:()=>void}){
  const {commit,revision,mutationLocked,hasConflict}=useWorkspace();
  const [review,set]=useState<PlanReview>();
  const [error,fail]=useState('');
  const [retry,refresh]=useState(0);
  useEffect(()=>{
    let live=true;
    fail('');set(undefined);
    inventoryRequest<PlanReview>('/api/planning/reoptimise?date='+date).then(r=>{if(live)set(r);}).catch(e=>{if(live)fail(e.message);});
    return ()=>{live=false;};
  },[date,retry]);
  const stale=review&&review.revision!==revision;
  const [timeline,toggle]=useState(false);
  return <DetailDialog title="Re-optimise planning" subtitle={dateLabel(date,true)+' · Existing batches only. No new orders or stock will be created.'} closeLabel="Close optimisation" onClose={close}>
    {error?<p role="alert">{error}</p>:!review?<p role="status">Comparing available PMs…</p>:<>
      <p>{review.changes.length} {review.changes.length===1?'batch changes':'batches change'} PM or time · {review.protectedCount} protected. Started, locked and restricted batches stay in place.</p>
      <Differences review={review}/>
      {review.message&&<p className="notice warning">{review.message}</p>}
      {!!review.changes.length&&<>
        <div className="proposal-row"><h3>Proposed changes</h3><button className="button secondary" aria-pressed={timeline} onClick={()=>toggle(v=>!v)}>{timeline?'Show table':'Compare timeline'}</button></div>
        {timeline?<ChangedTimeline review={review}/>:<div className="ops-scroll"><table className="ops-grid"><thead><tr><th>Product / reference</th><th>Current start</th><th>Suggested start</th><th>Finish</th><th>Reason / impact</th></tr></thead><tbody>
        {review.changes.map(m=><tr key={m.id}><th>{productLabel({productCode:m.product,description:m.description})} <small>{m.reference}</small></th>
          <td>{m.from} · {fullDateTime(m.before)}</td><td><b>{m.to}</b> · {fullDateTime(m.after)}</td><td>{fullDateTime(m.end)}{m.overflow&&<strong> · Beyond shift</strong>}</td><td>{m.reason}</td></tr>)}
        </tbody></table></div>}<p className="data-note">pp = percentage points. Check the destination bin after a PM change. This comparison uses planned time and expires after 10 minutes.</p>
      </>}
    </>}
    {stale&&<p role="alert">Planning changed. Refresh the proposal before saving.</p>}
    <div className="ops-footer"><button className="button secondary" onClick={close}>Cancel</button>
      <button className="button secondary" disabled={mutationLocked} onClick={()=>refresh(n=>n+1)}>Refresh proposal</button>
      <button className="button primary" disabled={!review?.changes.length||mutationLocked||hasConflict||stale} onClick={async()=>{
        if(review&&await commit({type:'planning.reoptimise',date,asOf:review.asOf,signature:review.signature},'Updated '+review.changes.length+(review.changes.length===1?' batch.':' batches.')))close();
      }}>Apply changes</button></div>
  </DetailDialog>;
}
