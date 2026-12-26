import {useEffect,useMemo,useState} from 'react';
import {useWorkspace} from '../lib/workspace';
import {readInventory,readInventoryOrders} from '../lib/inventoryApi';
import {dateLabel,quantityLabel as qty} from '../lib/format';
import {productLabel} from '../lib/productLabel';
import {getScheduledJobs} from '../domain/engine';
import {preferredLinesForProduct} from '../domain/linePreferences';
import {forecastStock} from '../domain/stockForecast';
import type {InventorySnapshot,InventoryOrderProgress} from '../domain/inventoryTypes';
import './DailyTools.css';

export function StockForecast(){
  const {revision,state,openInput,mutationLocked,hasConflict,canEdit}=useWorkspace();
  const [days,period]=useState(7),[query,search]=useState(''),[risk,filter]=useState(false),[key,choose]=useState('');
  const [data,load]=useState<{stock:InventorySnapshot;orders:InventoryOrderProgress[]}>();
  const [error,fail]=useState(''),[attempt,retry]=useState(0);
  useEffect(()=>{
    let active=true;fail('');load(undefined);
    Promise.all([readInventory(),readInventoryOrders()]).then(([stock,result])=>{
      if(!active)return;
      if(stock.revision!==revision||result.revision!==revision)throw Error('Stock has changed. Refresh the workspace.');
      load({stock,orders:result.orders});
    }).catch(e=>{if(active)fail(e.message);});
    return ()=>{active=false;};
  },[revision,attempt]);
  const products=useMemo(()=>data?forecastStock(data.stock,data.orders,getScheduledJobs(state),days):[],[state,data,days]);
  const matches=products.filter(p=>(!risk||p.first)&&[p.item.materialCode,p.item.description,p.medication,p.fmrOmed,p.item.unit,p.item.unit==='MT'?'bulk':'bags'].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const current=matches.find(p=>p.key===key)??matches[0];
  if(error)return <p className="notice warning">{error} <button className="text-link" onClick={()=>retry(n=>n+1)}>Retry</button></p>;
  if(!data)return <p role="status">Calculating stock forecast…</p>;
  if(!data.stock.baselineDate)return <p className="notice warning">Import a stock baseline to forecast balances.</p>;
  const name=(p:typeof current)=>[productLabel(p.item),p.item.unit==='MT'?'Bulk':p.item.bagWeightKg+' kg Bags',p.medication,p.fmrOmed].filter(Boolean).join(' · ');
  function plan(){
    const {item,medication,fmrOmed,worst,first}=current;
    if(!first)return;
    const lineId=preferredLinesForProduct(state.settings,item)[0]??'PM1';
    const bags=item.unit==='Bags';
    openInput(lineId,{lineId,inventoryItemId:item.itemId,productionPurpose:'mts',date:first.date,orderNo:'Stock replenishment',
      productCode:item.materialCode,description:item.description,medication,fmrOmed,mode:bags?'bags':'bulk',bin:'',
      ...(item.bagWeightKg?{bagWeightKgSnapshot:item.bagWeightKg}:{}),bagCount:bags?worst.gap:null,
      quantityMt:bags?worst.gap*item.bagWeightKg!/1000:worst.gap,remarks:'Forecast through '+current.rows.at(-1)!.date});
  }
  return <section className="daily-tools" aria-label="Stock forecast">
    <div className="daily-bar"><h2>Stock forecast</h2>
      <select aria-label="Forecast horizon" value={days} onChange={e=>period(+e.target.value)}>{[7,14,30].map(n=><option value={n} key={n}>{n} days</option>)}</select>
      <input type="search" placeholder="Product, packaging or variant" aria-label="Find forecast product" value={query} onChange={e=>search(e.target.value)}/>
      <label><input type="checkbox" checked={risk} onChange={e=>filter(e.target.checked)}/> At risk only ({products.filter(p=>p.first).length})</label>
    </div>
    <p>From {dateLabel(data.stock.asOfDate,true)} · Collections assumed on Issue Date, overdue balances today. Only unreceived output on confirmed cards counts, on the planned finish date.</p>
    {!current?<p>No matching products.</p>:<div className="forecast-grid">
      <div className="variant-list">{matches.map(p=><button key={p.key} type="button" aria-pressed={p===current} onClick={()=>choose(p.key)}>
        <strong>{name(p)}</strong><small>{p.item.materialCode}</small>
        <span className={p.first&&p.first.closing<0?'short':p.first?'low':''}>{p.first?dateLabel(p.first.date,true)+' · '+(p.first.closing<0?'Short '+qty(-p.first.closing)+' '+p.item.unit:'Below safety'):'Covered'}</span>
      </button>)}</div>
      <article><div className="daily-bar"><h3>{name(current)}</h3><span>Safety stock · {qty(current.target)} {current.item.unit}</span></div>
        <p>{current.item.description} · {current.item.materialCode}</p>
        {current.unconfirmed>0&&<p className="notice warning">{current.unconfirmed} overdue, paused, flagged or untimed cards excluded. Check them before planning.</p>}
        {current.first&&<div className="daily-bar forecast-warning"><span>First risk · {dateLabel(current.first.date,true)}<br/>Add <strong>{qty(current.worst.gap)} {current.item.unit}</strong> to cover the lowest balance on {dateLabel(current.worst.date,true)}.</span>
          {canEdit&&<button className="button primary" disabled={mutationLocked||hasConflict||data.stock.revision!==revision||current.item.needsReview||(current.item.unit==='Bags'&&!current.item.bagWeightKg)} onClick={plan}>Plan replenishment</button>}</div>}
        <div className="daily-scroll"><table><thead><tr><th>Date</th><th>Opening</th><th>Planned</th><th>Expected pickup</th><th>Projected closing</th><th>Gap to target</th></tr></thead>
          <tbody>{current.rows.map(r=><tr key={r.date}><td>{dateLabel(r.date,true)}</td><td>{qty(r.opening)}</td><td>{qty(r.production)}</td><td>{qty(r.collection)}</td>
            <td className={r.closing<0?'short':r.gap?'low':''}><strong>{qty(r.closing)}</strong></td><td>{qty(r.gap)}</td></tr>)}</tbody></table></div>
        <small>Physical estimate only. Reservations stay in opening stock. Safety targets apply to the standard MTS variant. Check order-specific production requirements and PM capacity before saving.</small>
      </article>
    </div>}
  </section>;
}
