import {ProductionCharts,downloadPerformance} from './ProductionCharts';
import {dailyPerformance} from '../domain/productionCharts';
import {useEffect,useMemo,useState} from 'react';
import {useWorkspace} from '../lib/workspace';
import {addDays,dateLabel,localDate,quantityLabel} from '../lib/format';
import {inventoryRequest} from '../lib/inventoryApi';
import {performanceReport} from '../domain/performance';
import './Operations.css';

type Coverage={classification:'onTime'|'late'|'short'|'unknown';count:number}[];
const fmt=(n:number|null)=>n===null?'—':quantityLabel(n);
const speed=(n:number|null)=>n===null?'—':n.toFixed(2);

export function Performance(){
  const {state,revision,storageMode}=useWorkspace();
  const today=localDate();
  const [from,start]=useState(addDays(today,-29)),[to,end]=useState(today);
  const [coverage,setCoverage]=useState<Coverage|null>(null);
  const [failed,fail]=useState(false);
  const [attempt,retry]=useState(0);
  const [printing,print]=useState(false),[exporting,save]=useState(false),[exportError,reportError]=useState('');
  useEffect(()=>{
    if(!printing)return;
    const finish=()=>print(false);
    window.addEventListener('afterprint',finish);
    const frame=requestAnimationFrame(()=>window.print());
    return ()=>{cancelAnimationFrame(frame);window.removeEventListener('afterprint',finish);};
  },[printing]);
  const valid=/^\d{4}-\d\d-\d\d$/.test(from)&&/^\d{4}-\d\d-\d\d$/.test(to)&&from<=to&&from>='0100-01-01';
  const daily=useMemo(()=>valid?dailyPerformance(state,from,to):[],[valid,state,from,to]);
  const {lines,reasons,products}=useMemo(()=>performanceReport(state.jobs,state.settings,from,to,today,Date.now()),[state,from,to,today]);
  useEffect(()=>{
    let live=true;
    setCoverage(null);fail(false);
    if(valid&&storageMode==='database')inventoryRequest<Coverage>('/api/performance/readiness?from='+from+'&to='+to)
      .then(rows=>{if(live)setCoverage(rows);}).catch(()=>{if(live)fail(true);});
    return ()=>{live=false;};
  },[storageMode,valid,revision,from,to,attempt]);
  const count=(kind:Coverage[number]['classification'])=>coverage?.filter(r=>r.classification===kind).reduce((n,r)=>n+r.count,0)??0;
  const onTime=count('onTime'),late=count('late'),short=count('short'),unknown=count('unknown');
  const report={site:state.settings.siteName,from,to,summary:{lines,reasons,products},daily,
    readiness:coverage?onTime+' confirmed on time · '+late+' late · '+short+' still short · '+unknown+' unverified':'Order readiness unavailable'};
  const max=Math.max(1,...lines.map(r=>Math.max(r.planned,r.actual??0)));
  const high=lines.reduce((h,l)=>l.trend.reduce((a,b)=>Math.max(a,b.rate??0),h),1);
  return <section className="performance">
    <div className="perf-dates">
      <label className="field">From<input type="date" value={from} onChange={e=>start(e.target.value)}/></label>
      <label className="field">Through<input type="date" value={to} onChange={e=>end(e.target.value)}/></label>
      {[7,30].map(days=><button key={days} className="button secondary" onClick={()=>{start(addDays(today,1-days));end(today);}}>Last {days} days</button>)}
      <button className="button secondary" disabled={!valid||exporting||(storageMode==='database'&&!failed&&!coverage)} onClick={async()=>{
        save(true);reportError('');
        try{await downloadPerformance(report);}catch{reportError('Could not prepare the performance workbook. Please retry.');}finally{save(false);}
      }}>Performance Excel</button>
      <button className="button secondary" disabled={!valid||(storageMode==='database'&&!failed&&!coverage)} onClick={()=>print(true)}>Print / save performance PDF</button>
    </div>
    {exportError&&<p role="alert">{exportError}</p>}
    {!valid?<p role="alert">Choose a valid date range.</p>:<>
      <ProductionCharts report={report} printing={printing}/>
      <h2>Production by PM</h2>
      <p className="data-note">By planning date · <b className="planned-key">Planned</b> and <b className="actual-key">recorded actual</b> MT. Actuals use completed batches. Rates use net run hours. Pauses and runs shorter than one minute are excluded from speed calculations.</p>
      <div className="ops-scroll"><table className="ops-grid"><thead><tr><th>PM</th><th>Output</th><th>Plan MT</th><th>Actual MT</th><th>MT/hr</th><th>Stops (min)</th><th>Daily MT/hr</th></tr></thead>
      <tbody>{lines.map(r=><tr key={r.line}><th>{r.line}<small>{r.known} recorded</small></th>
        <td><div className="perf-bars" aria-hidden="true"><i style={{width:r.planned/max*100+'%'}}/><i style={{width:(r.actual??0)/max*100+'%'}}/></div></td>
        <td>{fmt(r.planned)}</td><td>{fmt(r.actual)}</td><td>{speed(r.rate)}</td><td>{Math.round(r.downtime)}</td>
        <td>{r.runs?<div className="perf-trend" aria-label={r.line+' daily rate'}>{r.trend.map(p=><i key={p.day} title={dateLabel(p.day,true)+' · '+speed(p.rate)+' MT/hr'} style={{height:p.rate===null?0:Math.max(4,p.rate/high*100)+'%'}}/>)}</div>:'—'}</td>
      </tr>)}</tbody></table></div>
      <p className="data-note">Daily bars run from earliest to latest production date. Stops include elapsed unavailable periods and recorded pauses, counted once per PM.</p>
      <h3>Orders ready by Goods Issue Date</h3>
      {storageMode!=='database'?<p>Connect to the database for readiness history.</p>:failed?<p role="alert">Could not load readiness. <button className="text-link" onClick={()=>retry(n=>n+1)}>Retry</button></p>:!coverage?<p role="status">Checking stock records…</p>:<>
        <p className="perf-readiness"><strong>{onTime+late+short?Math.round(100*onTime/(onTime+late+short))+'%':'—'}</strong> {onTime} confirmed on time · {late} late · {short} still short · {unknown} unverified</p>
        <p className="data-note">Past Issue Dates in this range. Evidence comes from allocated receipts, collection or stock reserved by the deadline. Later collection alone cannot prove a delay. Unverified, held, cancelled and historical-only orders are excluded from the rate.</p>
      </>}
      <div className="perf-pair"><section><h3>Production speed by product</h3>
        {!products.length?<p>No timed output in this period.</p>:<div className="ops-scroll"><table className="ops-grid"><thead><tr><th>Product</th><th>Timed runs</th><th>MT/hr</th></tr></thead><tbody>
          {products.map((p,i)=><tr key={i}><th>{p.code} · {p.mode==='bags'?(p.weight?p.weight+' kg':'Bags'):'Bulk'}<small>{p.material}</small></th><td>{p.runs}</td><td>{speed(p.rate)}</td></tr>)}
        </tbody></table></div>}</section>
        <section><h3>Most frequent stops</h3>{!reasons.length?<p>No recorded stops in this period.</p>:<div className="ops-scroll"><table className="ops-grid"><thead><tr><th>Reason</th><th>PM stops</th><th>Minutes</th></tr></thead><tbody>
          {reasons.map(r=><tr key={r.reason}><th>{r.reason}</th><td>{r.count}</td><td>{Math.round(r.minutes)}</td></tr>)}
        </tbody></table></div>}</section>
      </div>
      <details><summary>Rate suggestions · last 30 days</summary><p className="data-note">At least 3 timed batches and 3 net hours per PM. PM2 special-rate products are excluded. Review in Settings → Production rules. No rates change automatically.</p>
        <div className="ops-scroll"><table className="ops-grid"><thead><tr><th>Line</th><th>Configured MT/hr</th><th>Observed MT/hr</th><th>Timed runs</th><th>Net hours</th></tr></thead>
        <tbody>{lines.map(l=><tr key={l.line}><th>{l.line}</th><td>{fmt(l.current)}</td><td>{l.suggestion===null?'Insufficient data':l.suggestion}</td><td>{l.sample.runs}</td><td>{(l.sample.minutes/60).toFixed(1)}</td></tr>)}</tbody></table></div>
      </details>
    </>}
  </section>;
}
