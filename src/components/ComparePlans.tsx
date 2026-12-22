import { useMemo } from 'react';
import { compareMetrics } from '../domain/planComparison';
import type { InventoryDraftPreview, InventoryOrderProgress } from '../domain/inventoryTypes';
import { fullDateTime } from '../lib/format';
import { useWorkspace } from '../lib/workspace';
import './ComparePlans.css';

const labels = { 'orders-first':'Orders first', preference:'Preference first', balanced:'Balance capacity' };
export function ComparePlans({plans, orders, disabled, choose}:{
  plans:InventoryDraftPreview[]; orders:InventoryOrderProgress[]; disabled:boolean; choose:(plan:InventoryDraftPreview)=>void;
}){
  const {state,revision}=useWorkspace();
  const stale=plans.some(plan=>plan.revision!==revision);
  const rows=useMemo(()=>stale?[]:plans.map(plan=>{
    try { return {plan, metrics:compareMetrics(state,plan,orders)}; }
    catch { return {plan, metrics:null}; }
  }),[plans,state,orders,stale]);
  if(stale)return <p role="alert" className="notice warning">The workspace changed. Go back to orders and compare again.</p>;
  return <section aria-label="Plan comparison" className="plan-comparison">
    <p>{plans[0].request.fromDate} – {plans[0].request.toDate} · Same selected orders, carryovers and stock settings. Choose a plan to adjust before confirming.</p>
    <div>{rows.map(({plan,metrics:m})=>{
      const name=labels[plan.request.planningMode!];
      return <article key={name}><h4>{name}</h4>
        {m&&<dl>
          <div><dt>Utilisation</dt><dd>{m.utilisation===null?'—':m.utilisation+'%'}</dd></div>
          <div><dt>Late orders</dt><dd className={m.late?'risk':''}>{m.late}</dd></div>
          <div><dt>Unplanned orders</dt><dd className={m.unplanned?'risk':''}>{m.unplanned}</dd></div>
          <div><dt>Changeovers</dt><dd>{m.changes}</dd></div>
          <div><dt>Last finish</dt><dd>{m.finish?fullDateTime(m.finish):'—'}</dd></div>
          <div><dt>New batches</dt><dd>{plan.jobs.length}</dd></div>
        </dl>}
        {(!m||m.invalid)&&<p role="alert">This plan could not be placed within the selected shifts.</p>}
        <button className="button secondary" disabled={disabled||!m||m.invalid} onClick={()=>choose(plan)}>Use {name}</button>
      </article>;
    })}</div>
    <p>Utilisation includes confirmed production. Finish and changeovers cover proposed work. Orders with a shortfall count as unplanned, even when partially scheduled. Stock top-ups are excluded from order counts.</p>
  </section>;
}
