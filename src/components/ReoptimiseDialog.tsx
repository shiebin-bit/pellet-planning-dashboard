import {useEffect,useState} from 'react';
import {DetailDialog} from './DetailDialog';
import {inventoryRequest} from '../lib/inventoryApi';
import {dateLabel,fullDateTime} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import {useWorkspace} from '../lib/workspace';
import type {PlanReview} from '../domain/reoptimise';
import './Operations.css';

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
  const metrics=(r:PlanReview['before'])=>[r.utilisation==null?'—':r.utilisation+'%',r.late,r.changes,r.spill,fullDateTime(r.finish)];
  return <DetailDialog title="Re-optimise planning" subtitle={dateLabel(date,true)+' · Existing batches only. No new orders or stock will be created.'} closeLabel="Close optimisation" onClose={close}>
    {error?<p role="alert">{error}</p>:!review?<p role="status">Comparing available PMs…</p>:<>
      <p>{review.changes.length} {review.changes.length===1?'batch changes':'batches change'} PM or time · {review.protectedCount} protected. Started, locked and restricted batches stay in place.</p>
      <div className="ops-scroll"><table className="ops-grid"><thead><tr><th>Selected shift</th><th>Current</th><th>Suggested</th></tr></thead>
      <tbody>{['Production utilisation','Late orders with known Issue Date','Changeovers','Batches beyond shift','Estimated finish (MYT)'].map((s,i)=>
        <tr key={s}><th>{s}</th><td>{metrics(review.before)[i]}</td><td><strong>{metrics(review.after)[i]}</strong></td></tr>)}</tbody></table></div>
      {review.message&&<p className="notice warning">{review.message}</p>}
      {!!review.changes.length&&<>
        <h3>Proposed changes</h3>
        <div className="ops-scroll"><table className="ops-grid"><thead><tr><th>Product / reference</th><th>Current start</th><th>Suggested start</th><th>Finish</th></tr></thead><tbody>
        {review.changes.map(m=><tr key={m.id}><th>{productLabel({productCode:m.product,description:m.description})} <small>{m.reference}</small></th>
          <td>{m.from} · {fullDateTime(m.before)}</td><td><b>{m.to}</b> · {fullDateTime(m.after)}</td><td>{fullDateTime(m.end)}{m.overflow&&<strong> · Beyond shift</strong>}</td></tr>)}
        </tbody></table></div><p className="data-note">Check the destination bin after a PM change. This comparison uses planned time and expires after 10 minutes.</p>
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
