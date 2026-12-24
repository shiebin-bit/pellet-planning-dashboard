import {ReservedOrders} from './ReservedOrders';
import {quantityLabel} from '../lib/format';
import { TableDisplayControls, useTableDisplay } from './TableDisplay';
import { getJobSourceAllocations, jobHasSourceOrder } from '../domain/jobSources';
import { useEffect, useState, useRef, type Ref, type ReactNode } from 'react';
import { Settings2, RefreshCw } from 'lucide-react';
import type { InventoryItemSnapshot, InventoryLedgerEntry, InventoryOrderProgress, InventoryOrderJournalRow, InventoryDailyStockRow } from '../domain/inventoryTypes';
import { readInventory, readInventoryOrders, readDailyStock, readOrderJournal, readLedger, readJobProduction } from '../lib/inventoryApi';
import { useWorkspace } from '../lib/workspace';
import { dateLabel, localDate, numberLabel } from '../lib/format';
import type { Job } from '../domain/types';
import './InventoryWorkspace.css';
import { DetailDialog } from './DetailDialog';
import { useListState, useListPageScroll } from '../lib/listNavigation';
import { RecordTable, RecordPagination } from './RecordTable';
import { productLabel } from '../lib/productLabel';
import { ProductIdentity } from './ProductIdentity';
import { replenishmentShortage } from '../lib/stockPresentation';

const qty = (value: number, unit: string) => `${quantityLabel(value)} ${unit}`;
const newKey = () => crypto.randomUUID();
const standardBucket = (item: InventoryItemSnapshot) => item.buckets.find(bucket => !bucket.medication && !bucket.fmrOmed) ?? { medication: '', fmrOmed: '', onHand: 0, reserved: 0, available: 0 };

export function StockBrowser({ policiesOnly = false }: { policiesOnly?: boolean }) {
  const tableDisplay=useTableDisplay('stock',[{id:'reserved',label:'Reserved',optional:true},{id:'policy',label:'Strategy / safety stock',optional:true},{id:'extra',label:'Extra production',optional:true}]);
  const column=(id:string)=>policiesOnly?{}:tableDisplay.column(id);
  const { savedAt, mutationLocked, hasConflict, toast, canEdit } = useWorkspace();
  const [items, setItems] = useState<InventoryItemSnapshot[]>([]);
  const [error, setError] = useState('');
  const listKey=policiesOnly?'stock.policies':'stock.list';
  const [loaded,setLoaded]=useState(false);
  const [loading,setLoading]=useState(true);
  useListPageScroll(policiesOnly?null:'stock.position',loaded);
  const [search, setSearch] = useListState(listKey+'.search','');
  const [strategy, setStrategy] = useListState(listKey+'.strategy','');
  const [packaging, setPackaging] = useListState(listKey+'.packaging','');
  const [variant, setVariant] = useListState(listKey+'.variant','');
  const [low, setLow] = useListState(listKey+'.low',false);
  const [page, setPage] = useListState(listKey+'.page',1);
  const [selected, setSelected] = useState<InventoryItemSnapshot | null>(null);
  const [alertCode,clearAlert]=useListState(policiesOnly?null:'stock.alertCode','');
  useEffect(()=>{
    if(alertCode&&loaded){
      const item=items.find(i=>i.materialCode===alertCode);
      if(item)setSelected(item);
      clearAlert('');
    }
  },[loaded,items,alertCode]);
  const [reserved,setReserved]=useState<{item:InventoryItemSnapshot;medication:string;fmrOmed:string}|null>(null);
  const [selectedVariant, setSelectedVariant] = useState({medication: '', fmrOmed: ''});
  const [reload, setReload] = useState(0);
  const [date, setDate] = useState('');
  const [baseline,setBaseline]=useState<string|null>(null);
  const [lastCount, setLastCount] = useState<string|null>(null);
  useEffect(() => {
    let active = true;setLoading(true);setError('');
    readInventory().then(data => { if (active) { setItems(data.items); setLoaded(true); setDate(data.asOfDate); setBaseline(data.baselineDate); setLastCount(data.lastCountDate ?? data.baselineDate ?? null); setError(''); } }).catch(e => { if (active) setError(e.message); }).finally(()=>{if(active)setLoading(false);});
    // Keep the previous successful snapshot visible during refresh, clearly marked as updating.
    // Initial loading does not render empty balances or a false missing-baseline message.
    return () => { active = false; };
  }, [savedAt, reload]);
  const previousFilters=useRef({search,strategy,variant,low,packaging});
  useEffect(()=>{const old=previousFilters.current;if(old.search!==search||old.strategy!==strategy||old.variant!==variant||old.low!==low||old.packaging!==packaging)setPage(1);previousFilters.current={search,strategy,variant,low,packaging};},[search,strategy,variant,low,packaging]);
  const rows = items.filter(i => `${i.materialCode} ${i.description}`.toLowerCase().includes(search.toLowerCase()) && (!packaging || i.unit === packaging) && (!strategy || i.strategy === strategy) && (!low || (replenishmentShortage(i, standardBucket(i)) ?? 0) > 0));
  const buckets = rows.flatMap(i => (low ? [standardBucket(i)] : i.buckets.length ? i.buckets : [{ medication: '', fmrOmed: '', onHand: 0, reserved: 0, available: 0 }]).filter(b => !variant || `${b.medication} ${b.fmrOmed}`.toLowerCase().includes(variant.toLowerCase())).map(b => ({ ...b, item: i })));
  const display = policiesOnly ? rows : buckets;
  return <section className="inventory-workspace">
    <div className="inventory-toolbar"><label className="field">Product<input aria-label="Search stock" placeholder="Material or description" value={search} onChange={e => setSearch(e.target.value)}/></label><label className="field">Packaging<select aria-label="Stock packaging" value={packaging} onChange={e => setPackaging(e.target.value)}><option value="">All packaging</option><option value="Bags">Bags</option><option value="MT">Bulk</option></select></label><label className="field">Strategy<select value={strategy} onChange={e => setStrategy(e.target.value)}><option value="">All strategies</option><option value="mto">Make for order</option><option value="mts">Make for stock</option></select></label>{!policiesOnly && <><label className="field">Medication / FMR<input value={variant} onChange={e => setVariant(e.target.value)} placeholder="All stock variants"/></label><label className="checkbox-label"><input type="checkbox" checked={low} onChange={e => setLow(e.target.checked)}/>Below safety stock</label></>}<button className="button secondary" disabled={loading} onClick={() => setReload(n => n + 1)}><RefreshCw size={15}/>{loading&&loaded?'Refreshing…':'Refresh'}</button></div>
    <dl className="stock-date-context" aria-label="Stock dates">
      <div><dt>Snapshot date</dt><dd>{date ? dateLabel(date, true) : error?'Unavailable':'Loading…'}</dd></div>
      <div><dt>Inventory baseline</dt><dd>{!loaded ? error?'Unavailable':'Loading…' : baseline ? dateLabel(baseline, true) : 'Not established'}</dd></div>
      <div><dt>Last verified stock count</dt><dd>{!loaded ? error?'Unavailable':'Loading…' : lastCount ? dateLabel(lastCount, true) : 'Not established'}</dd></div>
    </dl>
    {loaded&&<details className="stock-balance-help"><summary>{items.length} finished-goods products · How stock balances work</summary><p className="data-note">On hand includes reserved stock; available stock excludes it. Blank medication / FMR is a separate stock variant. Product safety stock targets apply to the standard variant; other variants are planned against their orders. The snapshot includes all posted ledger movements, independently of the planning date and movement dates.</p></details>}
    {error && <div className="data-error" role="alert">{error} <button type="button" className="text-link" disabled={loading} onClick={()=>setReload(n=>n+1)}>Retry loading stock</button></div>}
    {loading&&loaded&&<p className="inventory-load-state" role="status">Updating stock… Showing the last loaded balances.</p>}
    {selected && <DetailDialog title={policiesOnly ? "Stock policy" : canEdit ? "Manage stock" : "Stock details"} subtitle={`${productLabel(selected)} · ${selected.description}`} closeLabel="Close stock details" onClose={() => setSelected(null)}><StockDetails item={items.find(item => item.itemId === selected.itemId) ?? selected} medication={selectedVariant.medication} fmrOmed={selectedVariant.fmrOmed} onReserved={()=>setReserved({item:selected,...selectedVariant})} policiesOnly={policiesOnly} snapshotDate={date} updating={loading}/></DetailDialog>}
    {reserved && <ReservedOrders selection={reserved} close={()=>setReserved(null)}/>}
    <div className="panel" aria-busy={loading}>{!loaded?<div className="data-empty" role={error?undefined:'status'}>{error?'Stock could not be loaded. Retry above to view balances.':'Loading stock…'}</div>:<><InventoryPagination controls={!policiesOnly?<TableDisplayControls label="Stock" view={tableDisplay}/>:undefined} ready={loaded} label={policiesOnly ? "Stock policy" : "Stock"} position="top" total={display.length} page={page} setPage={setPage}/><RecordTable pinIdentity memoryKey={listKey+'.table'} ready={loaded} label={policiesOnly ? "Stock policy table" : "Stock table"} resetKey={`${page}-${search}-${strategy}-${variant}-${low}-${packaging}`}><table data-density={policiesOnly?undefined:tableDisplay.density} style={policiesOnly?undefined:{minWidth:1080-tableDisplay.hidden.length*115}} className={`source-table stock-records-table${policiesOnly ? ' stock-policies-table' : ' display-table'}`}><colgroup>{(policiesOnly ? [48,22,12,18] : [25,11,10,10,11,14,7,12]).map((width,index)=><col key={index} {...column(['product','variant','onHand','reserved','available','policy','extra','actions'][index])} style={{width:`${width}%`}}/>)}</colgroup><thead><tr><th>PRODUCT</th>{!policiesOnly && <><th>VARIANT</th><th>ON HAND</th><th {...column('reserved')}>RESERVED</th><th>AVAILABLE</th></>}<th {...column('policy')}>STRATEGY / SAFETY STOCK</th><th {...column('extra')}>EXTRA</th><th/></tr></thead><tbody>{policiesOnly ? rows.slice((page - 1) * 50, page * 50).map(i => <tr key={i.itemId}><td><ProductIdentity variant="compact" materialCode={i.materialCode} description={i.description} unit={i.unit} bagWeightKg={i.bagWeightKg}/></td><td>{i.strategy?.toUpperCase() ?? 'Review'} · {qty(i.targetQuantity ?? 0, i.unit)}{i.needsReview && <small>Needs review</small>}</td><td>{extraLabel(i)}</td><td><button className="button secondary" onClick={() => {setSelectedVariant({medication: '', fmrOmed: ''});setSelected(i);}}><Settings2 size={14}/>Edit policy</button></td></tr>) : buckets.slice((page - 1) * 50, page * 50).map((b, n) => <tr key={`${b.item.itemId}-${n}`}><td><ProductIdentity variant="compact" materialCode={b.item.materialCode} description={b.item.description} unit={b.item.unit} bagWeightKg={b.item.bagWeightKg}/></td><td>{b.medication || 'Standard'}<small>{b.fmrOmed || 'No FMR / OMED'}</small></td><td className="table-key-quantity">{qty(b.onHand, b.item.unit)}</td><td {...column('reserved')}>{b.reserved>0?<button className="text-link reserved-link" title="View reserved orders" onClick={()=>setReserved(b)}>{qty(b.reserved,b.item.unit)}</button>:qty(b.reserved,b.item.unit)}</td><td className={(replenishmentShortage(b.item,b)??0)>0?'days-overdue':''}><strong>{qty(b.available,b.item.unit)}</strong>{(replenishmentShortage(b.item,b)??0)>0&&<small className="stock-shortfall">Short {qty(replenishmentShortage(b.item,b)!,b.item.unit)}</small>}</td><td {...column('policy')}>{b.item.strategy?.toUpperCase() ?? 'Review'} · {qty(b.item.targetQuantity ?? 0, b.item.unit)}{b.item.needsReview && <small>Needs review</small>}</td><td {...column('extra')}>{extraLabel(b.item)}</td><td><button className="button secondary" onClick={() => {setSelectedVariant({medication: b.medication, fmrOmed: b.fmrOmed});setSelected(b.item);}}>Manage stock</button></td></tr>)}</tbody></table></RecordTable>{!display.length&&!loading&&<p className="data-empty">{items.length?'No stock matches these filters.':'No stock products yet. Import the daily stock workbook to establish inventory.'}</p>}<InventoryPagination ready={loaded} label={policiesOnly ? "Stock policy" : "Stock"} total={display.length} page={page} setPage={setPage}/></>}</div>
    {(mutationLocked || hasConflict) && <p className="data-note">Resolve the current workspace update before saving stock changes.</p>}{toast?.error && <p className="data-error" role="alert">{toast.message}</p>}
  </section>;
}
function StockDetails({item, medication, fmrOmed, policiesOnly, snapshotDate, updating,onReserved}: {
  onReserved:()=>void;
  item: InventoryItemSnapshot; medication: string; fmrOmed: string; policiesOnly: boolean; snapshotDate: string; updating: boolean;
}) {
  const {canEdit, savedAt} = useWorkspace();
  const [ledger, setLedger] = useState<InventoryLedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [onlyVariant, setOnlyVariant] = useState(true);
  useEffect(() => {
    if (policiesOnly) return;
    let active = true; setLoading(true); setError('');
    readLedger(item.itemId).then(rows => {if (active) setLedger(rows);}).catch(reason => {if (active) setError(reason.message);}).finally(() => {if (active) setLoading(false);});
    return () => {active = false;};
  }, [item.itemId, savedAt, policiesOnly, reload]);
  const balance = item.buckets.find(bucket => bucket.medication === medication && bucket.fmrOmed === fmrOmed);
  const movements = onlyVariant ? ledger.filter(entry => entry.medication === medication && entry.fmrOmed === fmrOmed) : ledger;
  return <div className="inventory-workspace inventory-detail">
    {!policiesOnly && <>
      <header className="stock-detail-context"><div><strong>{medication || 'Standard'}</strong><span>{fmrOmed || 'No FMR / OMED'} · {item.unit === 'Bags' ? `${item.bagWeightKg}kg bags` : 'Bulk'}</span></div><span>{updating ? 'Updating balances…' : `Snapshot ${dateLabel(snapshotDate, true)}`}</span></header>
      <dl className="stock-detail-balances" aria-label="Selected variant stock balances">{[['On hand', balance?.onHand ?? 0], ['Reserved', balance?.reserved ?? 0], ['Available', balance?.available ?? 0]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{label==='Reserved'&&Number(value)>0?<button className="text-link reserved-link" onClick={onReserved}>{qty(Number(value),item.unit)}</button>:qty(Number(value), item.unit)}</dd></div>)}</dl>
      <p className="data-note">These balances belong to the variant above. Available stock excludes reservations.</p>
      {canEdit && <StockAdjustment item={item} medication={medication} fmrOmed={fmrOmed}/>}
      <section aria-label="Stock movements"><div className="stock-movement-heading"><h3>Stock movements</h3><label className="checkbox-label"><input type="checkbox" checked={onlyVariant} onChange={event => setOnlyVariant(event.target.checked)}/>Selected variant only</label></div>
        {error && <p className="data-error" role="alert">{error} <button type="button" className="text-link" onClick={() => setReload(value => value + 1)}>Retry movements</button></p>}
        {loading && <p role="status" className="data-note">{ledger.length ? 'Updating stock movements…' : 'Loading stock movements…'}</p>}
        {!!movements.length && <div className="table-scroll"><table><thead><tr><th>DATE</th><th>TYPE</th><th>CHANGE</th><th>VARIANT / NOTE</th>{canEdit && <th/>}</tr></thead><tbody>{movements.slice(0,100).map(entry => <tr key={entry.id}><td>{entry.occurredOn}</td><td>{entry.movementType}</td><td>{qty(entry.quantityDelta,entry.unit)}</td><td>{entry.medication || 'Standard'} / {entry.fmrOmed || '—'}<small>{entry.note}</small></td>{canEdit && <td><MovementCorrection entry={entry}/></td>}</tr>)}</tbody></table></div>}
        {!loading && !error && !movements.length && <p className="data-empty">No {onlyVariant ? 'matching variant' : 'product'} movements in the loaded history.</p>}
        <p className="data-note">Showing up to 100 {onlyVariant ? 'matching variant' : 'product'} movements from the latest 500 product entries. The full ledger is included in database backups.</p>
      </section>
    </>}
    {canEdit && (policiesOnly ? <StockConfiguration key={`${item.itemId}-${savedAt}`} item={item}/> : <details className="stock-policy-details"><summary>Production policy · {item.strategy?.toUpperCase() ?? 'Needs review'}</summary><p className="data-note">Product-wide settings apply to all variants. Safety stock targets the standard variant.</p><StockConfiguration key={`${item.itemId}-${savedAt}`} item={item}/></details>)}
  </div>;
}

function extraLabel(i: InventoryItemSnapshot) { return !i.defaultExtra ? '0' : i.defaultExtra.type === 'percent' ? `${i.defaultExtra.percent}%` : qty(i.defaultExtra.quantity, i.unit); }

function StockConfiguration({ item }: { item: InventoryItemSnapshot }) {
  const { commit, mutationLocked, hasConflict } = useWorkspace();
  const [strategy, setStrategy] = useState(item.strategy ?? 'mto');
  const [target, setTarget] = useState(item.targetQuantity ?? 0);
  const [extraType, setExtraType] = useState(item.defaultExtra?.type ?? 'fixed');
  const [extra, setExtra] = useState(item.defaultExtra ? item.defaultExtra.type === 'fixed' ? item.defaultExtra.quantity : item.defaultExtra.percent : 0);
  const [weight, setWeight] = useState(item.bagWeightKg ?? 50);
  return <form className="inventory-inline-form" onSubmit={async e => { e.preventDefault(); await commit({ type: 'inventory.configure', itemId: item.itemId, patch: { strategy, targetQuantity: target, bagWeightKg: item.unit === 'Bags' ? weight as 25 | 50 : null, defaultExtra: extra === 0 ? null : extraType === 'percent' ? { type: 'percent', percent: extra } : { type: 'fixed', quantity: extra }, needsReview: false } }, 'Stock policy saved. Historical records retained.'); }}><label className="field">Production strategy<select value={strategy} onChange={e => setStrategy(e.target.value as 'mto' | 'mts')}><option value="mto">Make for order</option><option value="mts">Make for stock</option></select></label><label className="field">Safety stock ({item.unit})<input type="number" required min="0" step={item.unit === 'Bags' ? 1 : 0.001} value={target} onChange={e => setTarget(+e.target.value)}/></label>{item.unit === 'Bags' && <label className="field">Bag weight<select value={weight} onChange={e => setWeight(+e.target.value as 25 | 50)}><option value={25}>25kg</option><option value={50}>50kg</option></select></label>}<label className="field">Extra type<select value={extraType} onChange={e => setExtraType(e.target.value as 'fixed' | 'percent')}><option value="fixed">Fixed {item.unit}</option><option value="percent">Percentage</option></select></label><label className="field">Default extra<input type="number" min="0" step={extraType === 'percent' ? .1 : item.unit === 'Bags' ? 1 : .001} value={extra} onChange={e => setExtra(+e.target.value)}/></label><button className="button primary" disabled={mutationLocked || hasConflict}>Save stock policy</button></form>;
}
function StockAdjustment({ item, medication: initialMedication = '', fmrOmed: initialFmr = '' }: { item: InventoryItemSnapshot; medication?: string; fmrOmed?: string }) {
  const { commit, mutationLocked, hasConflict, confirmedRetry } = useWorkspace();
  const [movement, setMovement] = useState('adjustment');
  const retryAtMount=useRef(confirmedRetry?.nonce??0);
  useEffect(()=>{if(confirmedRetry&&confirmedRetry.nonce>retryAtMount.current&&['inventory.adjust','inventory.receive'].includes(confirmedRetry.type)){setDelta('');setReason('');}},[confirmedRetry?.nonce]);
  const [delta, setDelta] = useState(''), [reason, setReason] = useState(''), [medication, setMedication] = useState(initialMedication), [fmrOmed, setFmr] = useState(initialFmr), [date, setDate] = useState(localDate());
  return <details><summary>Record receiving, return, rework or physical-count adjustment</summary>{(medication !== initialMedication || fmrOmed !== initialFmr) && <p className="notice warning">This entry targets {medication || 'Standard'} / {fmrOmed || 'No FMR / OMED'}, a different variant from the balance above.</p>}<form className="inventory-inline-form" onSubmit={async e => { e.preventDefault(); if (await commit(movement === 'adjustment' ? { type: 'inventory.adjust', itemId: item.itemId, quantityDelta: +delta, medication, fmrOmed, reason, occurredOn: date, postingKey: newKey() } : { type: 'inventory.receive', movementType: movement as 'received'|'return'|'rework', itemId: item.itemId, quantity: +delta, medication, fmrOmed, note: reason, occurredOn: date, postingKey: newKey() }, 'Stock adjustment recorded.')) { setDelta(''); setReason(''); } }}><label className="field">Date<input type="date" required value={date} onChange={e => setDate(e.target.value)}/></label><label className="field">Movement<select value={movement} onChange={e=>setMovement(e.target.value)}><option value="adjustment">Stock-count adjustment (+ / −)</option><option value="received">Received from other</option><option value="return">Sales return</option><option value="rework">Rework (deduct)</option></select></label><label className="field">{movement === 'adjustment' ? 'Change (+ / −)' : 'Quantity'} ({item.unit})<input type="number" required step={item.unit === 'Bags' ? 1 : .001} value={delta} onChange={e => setDelta(e.target.value)}/></label><label className="field">Medication<input value={medication} onChange={e => setMedication(e.target.value)}/></label><label className="field">FMR / OMED<input value={fmrOmed} onChange={e => setFmr(e.target.value)}/></label><label className="field">Reason<input required maxLength={1000} value={reason} onChange={e => setReason(e.target.value)}/></label><button className="button secondary" disabled={!+delta || mutationLocked || hasConflict}>Record adjustment</button></form></details>;
}
function MovementCorrection({ entry }: { entry: InventoryLedgerEntry }) {
  const { commit, mutationLocked, hasConflict, confirmedRetry } = useWorkspace();
  const retryAtMount=useRef(confirmedRetry?.nonce??0);
  useEffect(()=>{if(confirmedRetry&&confirmedRetry.nonce>retryAtMount.current&&['production.correct','production.correctJobTotal','delivery.reverse'].includes(confirmedRetry.type))setOpen(false);},[confirmedRetry?.nonce]);
  const [open, setOpen] = useState(false), [quantity, setQuantity] = useState(''), [reason, setReason] = useState('');
  if (!['production', 'dispatch'].includes(entry.movementType)) return null;
  if (!open) return <button className="text-link" onClick={() => setOpen(true)}>{entry.movementType === 'dispatch' ? 'Reverse collection' : 'Correct output'}</button>;
  return <form onSubmit={async e => { e.preventDefault(); const command = entry.movementType === 'dispatch' ? { type: 'delivery.reverse' as const, movementId: entry.id, quantity: +quantity, reason, postingKey: newKey() } : entry.jobId ? {type:'production.correctJobTotal' as const, jobId:entry.jobId, correctedTotalQuantity:+quantity, reason, postingKey:newKey()} : { type: 'production.correct' as const, movementId: entry.id, correctedTotalQuantity: +quantity, reason, postingKey: newKey() }; if (await commit(command, 'Correction recorded with its original entry retained.')) setOpen(false); }}><label className="field">{entry.movementType === 'dispatch' ? 'Quantity to return' : 'Correct total produced for this job'}<input aria-label="Correction quantity" required type="number" min="0" step={entry.unit === 'Bags' ? 1 : .001} value={quantity} onChange={e => setQuantity(e.target.value)}/></label><label className="field">Reason<input required value={reason} onChange={e => setReason(e.target.value)}/></label><button className="button secondary" disabled={mutationLocked || hasConflict}>Save correction</button><button type="button" className="text-link" onClick={() => setOpen(false)}>Cancel</button></form>;
}

function PhysicalCountForm({item,date,medication='',fmrOmed=''}:{item:InventoryItemSnapshot;date:string;medication?:string;fmrOmed?:string}){
  const {savedAt,commit,mutationLocked,hasConflict,confirmedRetry}=useWorkspace();
  const retryAtMount=useRef(confirmedRetry?.nonce??0);
  useEffect(()=>{if(confirmedRetry&&confirmedRetry.nonce>retryAtMount.current&&confirmedRetry.type==='inventory.adjust'){setCount('');setReason('');}},[confirmedRetry?.nonce]);
  const [count,setCount]=useState(''),[reason,setReason]=useState(''),[balance,setBalance]=useState<number|null>(null),[error,setError]=useState('');
  useEffect(()=>{let active=true;setBalance(null);readDailyStock(date).then(rows=>{if(active){setBalance(rows.find(row=>row.itemId===item.itemId&&row.medication===medication&&row.fmrOmed===fmrOmed)?.closing??0);setError('');}}).catch(e=>{if(active)setError(e.message);});return()=>{active=false;};},[item.itemId,date,medication,fmrOmed,savedAt]);
  const difference=balance===null?0:Math.round((+count-balance)*1000)/1000;
  return <form className="inventory-inline-form" onSubmit={async e=>{e.preventDefault();if(await commit({type:'inventory.adjust',itemId:item.itemId,medication,fmrOmed,countedQuantity:+count,quantityDelta:difference,occurredOn:date,reason,postingKey:newKey()},'Physical count difference recorded. Original ledger retained.')){setCount('');setReason('');}}}><div><strong>{productLabel(item)} · {date}</strong><p>{medication||'Standard'} / {fmrOmed||'No FMR / OMED'} · Ledger closing {balance===null?'loading':qty(balance,item.unit)}</p></div><label className="field">Physical count ({item.unit})<input type="number" required min="0" step={item.unit==='Bags'?1:.001} value={count} onChange={e=>setCount(e.target.value)}/></label><label className="field">Count adjustment reason<input required maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></label><p>Adjustment: {count === '' || balance === null ? '—' : qty(difference,item.unit)}</p><button className="button primary" disabled={balance===null||count===''||!difference||mutationLocked||hasConflict}>Confirm physical count</button>{error&&<p className="data-error">{error}</p>}</form>;
}

export function StockOrderPanel({ orderId, onLeave }: { orderId: string; onLeave?: () => boolean | void }) {
  const { savedAt, commit, mutationLocked, hasConflict, confirmedRetry, state, openJob, canEdit } = useWorkspace();
  const retryAtMount=useRef(confirmedRetry?.nonce??0);
  useEffect(()=>{if(confirmedRetry&&confirmedRetry.nonce>retryAtMount.current&&confirmedRetry.type==='delivery.record')setQuantity('');},[confirmedRetry?.nonce]);
  const [progress, setProgress] = useState<InventoryOrderProgress | null>(null), [journal, setJournal] = useState<InventoryOrderJournalRow[]>([]), [error, setError] = useState('');
  const [quantity, setQuantity] = useState(''), [date, setDate] = useState(localDate()), [medication, setMedication] = useState(''), [fmrOmed, setFmr] = useState('');
  useEffect(() => {
    let active = true;
    Promise.all([readInventoryOrders(), readOrderJournal(orderId),readInventory()]).then(([data, rows,stock]) => { if (active) { const p = stock.baselineDate ? data.orders.find(o => o.sourceOrderId === orderId) ?? null : null; setProgress(p); setJournal(rows); setMedication(p?.medication ?? ''); setFmr(p?.fmrOmed ?? ''); setError(''); } }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [orderId, savedAt]);
  if (!progress) return error ? <p className="data-error">{error}</p> : null;
  return <div className="inventory-order-panel"><div className="inventory-metrics">{[['Ordered', progress.ordered], ['Stock reserved', progress.reserved], ['Produced', progress.produced], ['Collected', progress.delivered], ['Still to produce', progress.orderNeed], ['Scheduled, not received', progress.scheduledUnreceived], ['Still to plan', progress.netToPlan]].map(([label, value]) => <div key={String(label)}><span>{label}</span><strong>{qty(Number(value), progress.unit)}</strong></div>)}</div><p className="data-note">Stock reservation includes received production. Produced quantity is shown for traceability and is not deducted a second time. Historical status: {progress.historicalStatus}.</p>
    <p className="data-note"><strong>Stock choice:</strong> {progress.useExistingStock!==false?'Uses compatible available stock, including received production.':'Own production only. General stock does not reduce this order’s production requirement; output allocated to this order is reserved for collection.'}</p>
    {canEdit && <form className="inventory-inline-form" onSubmit={async e => { e.preventDefault(); if (await commit({ type: 'delivery.record', sourceOrderId: orderId, quantity: +quantity, occurredOn: date, postingKey: newKey() }, 'Customer collection recorded.')) setQuantity(''); }}><label className="field">Collection date<input type="date" required value={date} onChange={e => setDate(e.target.value)}/></label><label className="field">Collected quantity ({progress.unit})<input type="number" min={progress.unit === 'Bags' ? 1 : .001} max={progress.ordered - progress.delivered} step={progress.unit === 'Bags' ? 1 : .001} required value={quantity} onChange={e => setQuantity(e.target.value)}/></label><button className="button primary" disabled={mutationLocked || hasConflict || progress.delivered >= progress.ordered}>Record collection</button></form>}
    {canEdit && <form className="inventory-inline-form" onSubmit={async e => { e.preventDefault(); await commit({ type: 'data.updateManualFields', sourceOrderId: orderId, patch: { medication, fmrOmed } }, 'Manual order details updated. Stock compatibility recalculated.'); }}><label className="field">Medication<input value={medication} onChange={e => setMedication(e.target.value)}/></label><label className="field">FMR / OMED<input value={fmrOmed} onChange={e => setFmr(e.target.value)}/></label><button className="button secondary" disabled={mutationLocked || hasConflict}>Save manual details</button></form>}
    <details><summary>Production cards · {state.jobs.filter(job=>jobHasSourceOrder(job,orderId)).length}</summary>{state.jobs.filter(job=>jobHasSourceOrder(job,orderId)).map(job=>{const allocations=getJobSourceAllocations(job);const share=allocations.find(row=>row.sourceOrderId===orderId);return <p key={job.id}><button className="text-link" disabled={mutationLocked} onClick={()=>{if(mutationLocked||onLeave?.()===false)return;openJob(job.id,true);}}>{job.date} · {job.lineId} · {qty(share?.plannedQuantity??0,progress.unit)} for this order · {job.status}</button>{allocations.length>1&&<small>Combined card total: {qty(job.mode==='bags'?job.bagCount??0:job.quantityMt,progress.unit)} · {allocations.length} orders</small>}</p>;})}</details>
    <details><summary>Daily production / collection journal · {journal.length} entries</summary><div className="table-scroll"><table><thead><tr><th>DATE</th><th>ACTIVITY</th><th>QUANTITY</th><th>NOTE</th></tr></thead><tbody>{journal.map((j, n) => <tr key={`${j.referenceId}-${n}`}><td>{j.occurredOn}</td><td>{j.eventType}</td><td>{qty(j.quantity, j.unit)}</td><td>{j.note || '—'}</td></tr>)}</tbody></table></div></details>{error && <p className="data-error" role="alert">{error}</p>}</div>;
}

export function DailyStockBrowser() {
  const tableDisplay=useTableDisplay('daily-stock',[{id:'received',label:'Received',optional:true},{id:'return',label:'Sales return',optional:true},{id:'rework',label:'Rework',optional:true},{id:'adjustment',label:'Adjustment',optional:true}]);
  const columnIds=['product','unit','opening','production','received','return','rework','issue','adjustment','closing','count'];
  const { savedAt, canEdit } = useWorkspace();
  const [date,setDate]=useListState('stock.daily.date',localDate);
  const [search,setSearch]=useListState('stock.daily.search','');
  const [packaging,setPackaging]=useListState('stock.daily.packaging','');
  const [page,setPage]=useListState('stock.daily.page',1);
  const [rows,setRows]=useState<InventoryDailyStockRow[]>([]);
  const [products,setProducts]=useState<InventoryItemSnapshot[]>([]);
  const [error,setError]=useState('');
  const [detailsWarning,setDetailsWarning]=useState(false);
  const [loadedDate,setLoadedDate]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);
  const [reload,setReload]=useState(0);
  const ready=loadedDate===date;
  useListPageScroll('stock.daily.position',ready);
  const [countSelection, setCountSelection] = useState<{ row: InventoryDailyStockRow; date: string } | null>(null);
  useEffect(() => {
    let active=true;setLoading(true);setError('');
    readDailyStock(date).then(data=>{
      if(active){setRows(data);setLoadedDate(date);}
    }).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[date,savedAt,reload]);
  useEffect(()=>{
    let active=true;setDetailsWarning(false);
    readInventory().then(stock=>{if(active)setProducts(stock.items);}).catch(()=>{if(active)setDetailsWarning(true);});
    return()=>{active=false;};
  },[savedAt,reload]);
  const productById=new Map(products.map(item=>[item.itemId,item]));
  const matched=rows.filter(row=>(!packaging||row.unit===packaging)&&`${row.materialCode} ${productById.get(row.itemId)?.description??''} ${row.medication} ${row.fmrOmed}`.toLowerCase().includes(search.toLowerCase()));
  return <section className="daily-stock-browser">
    <div className="inventory-toolbar"><label className="field">Stock date<input type="date" value={date} onChange={e=>{setDate(e.target.value);setPage(1);}}/></label><label className="field">Product / variant<input aria-label="Search daily stock" value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}}/></label><label className="field">Packaging<select aria-label="Daily stock packaging" value={packaging} onChange={e=>{setPackaging(e.target.value);setPage(1);}}><option value="">All packaging</option><option value="Bags">Bags</option><option value="MT">Bulk</option></select></label></div>
    <p className="date-scope" aria-label="Daily stock date context"><strong>Daily movements: {dateLabel(date)}</strong> · Use Stock date to change this view. The planning date does not filter this table.</p>
    <details className="operation-help"><summary>How Closing is calculated</summary><p>Closing = Opening + Production + Received + Sales return − Rework − Issue + Adjustments. The imported baseline day retains its reported Excel totals.</p></details>
    {error&&<div className="data-error" role="alert">{error} <button type="button" className="text-link" disabled={loading} onClick={()=>setReload(n=>n+1)}>Retry loading daily stock</button></div>}
    {detailsWarning&&<p className="inventory-load-state" role="status">Product descriptions could not be loaded. Daily balances remain available by material code. <button type="button" className="text-link" onClick={()=>setReload(n=>n+1)}>Retry product details</button></p>}
    {canEdit&&countSelection&&<PhysicalCountDialog row={countSelection.row} date={countSelection.date} onClose={()=>setCountSelection(null)}/>}
    {loading&&ready&&<p className="inventory-load-state" role="status">Updating daily stock… Showing the last loaded balances.</p>}
    <div className="panel" aria-busy={loading}>
      {!ready?<div className="data-empty" role={error?undefined:'status'}>{error?'Daily stock could not be loaded. Retry above to view balances.':'Loading daily stock…'}</div>:<>
        <InventoryPagination controls={<TableDisplayControls label="Daily stock" view={tableDisplay}/>} ready={ready} label="Daily stock" position="top" total={matched.length} page={page} setPage={setPage}/>
        <RecordTable pinIdentity memoryKey="stock.daily.table" ready={ready} label="Daily stock table" resetKey={`${page}-${date}-${search}-${packaging}`}><table data-density={tableDisplay.density} className="source-table display-table" style={{minWidth:1080-tableDisplay.hidden.length*85}}><thead><tr>{['PRODUCT / VARIANT','UNIT','OPENING','PRODUCTION','RECEIVED','RETURN','REWORK','ISSUE','ADJUSTMENT','CLOSING',...(canEdit?['COUNT']:[])].map((h,index)=><th key={h} {...tableDisplay.column(columnIds[index])}>{h}</th>)}</tr></thead><tbody>{matched.slice((page-1)*50,page*50).map(row=>{
          const product=productById.get(row.itemId);
          return <tr key={`${row.itemId}-${row.medication}-${row.fmrOmed}`}><td><ProductIdentity materialCode={row.materialCode} description={product?.description} unit={row.unit} bagWeightKg={product?.bagWeightKg}/><small>{row.medication||'Standard'} / {row.fmrOmed||'—'}</small></td><td>{row.unit}</td>{[row.opening,row.production,row.received,row.salesReturn,row.rework,row.dispatch,row.adjustment,row.closing].map((value,index)=><td key={index} {...tableDisplay.column(columnIds[index+2])} className={index===7?'table-key-quantity':undefined}>{numberLabel(value,row.unit==='Bags'?0:3)}</td>)}{canEdit&&<td><button className="text-link" onClick={()=>setCountSelection({row,date})}>Enter physical count</button></td>}</tr>;
        })}</tbody></table></RecordTable>
        {!matched.length&&!loading&&<p className="data-empty">No stock records for this date or filter.</p>}
        <InventoryPagination ready={ready} label="Daily stock" total={matched.length} page={page} setPage={setPage}/>
      </>}
    </div>
  </section>;
}
function PhysicalCountDialog({ row, date, onClose }: { row: InventoryDailyStockRow; date: string; onClose: () => void }) {
  const [item, setItem] = useState<InventoryItemSnapshot | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true; setError('');
    readInventory().then(stock => {
      if (!active) return;
      const product = stock.items.find(item => item.itemId === row.itemId);
      if (!product) throw Error('This product is no longer available. Refresh the stock list.');
      setItem(product);
    }).catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Stock could not be loaded.'); });
    return () => { active = false; };
  }, [row.itemId, reload]);
  return <DetailDialog title="Physical stock count" subtitle={`${productLabel({materialCode:row.materialCode,description:item?.description??''})} · ${dateLabel(date)}`} closeLabel="Close physical count" onClose={onClose}>
    {error ? <div className="data-error" role="alert">{error}<button type="button" className="text-link" onClick={() => setReload(n => n + 1)}>Retry loading stock</button></div> : item ? <PhysicalCountForm item={item} date={date} medication={row.medication} fmrOmed={row.fmrOmed}/> : <p role="status">Loading stock details…</p>}
  </DetailDialog>;
}

export function InventoryReceiptForm({ job, quantityInputRef }: { job: Job; quantityInputRef?: Ref<HTMLInputElement> }) {
  const { savedAt } = useWorkspace();
  const [recorded, setRecorded] = useState<number|null>(null), [error, setError] = useState('');
  useEffect(() => { let active = true; setRecorded(null); setError(''); if (job.inventoryItemId) readJobProduction(job.id).then(result => { if (active) setRecorded(result.total); }).catch(e => { if (active) setError(e.message); }); return () => { active = false; }; }, [job.id, savedAt]);
  if (!job.inventoryItemId) return null;
  if (error) return <p className="data-error" role="alert">{error}</p>;
  if (recorded === null) return <p>Checking receipts…</p>;
  return <ReceiptEntry job={job} recorded={recorded} quantityInputRef={quantityInputRef}/>;
}

export function ReceiptEntry({ job, recorded, quantityInputRef, onSaved }: {
  job: Job; recorded: number; quantityInputRef?: Ref<HTMLInputElement>; onSaved?: () => void;
}) {
  const { commit, mutationLocked, hasConflict, confirmedRetry, canEdit } = useWorkspace();
  const [quantity, setQuantity] = useState(''), [date, setDate] = useState(localDate());
  const retryAtMount=useRef(confirmedRetry?.nonce??0);
  useEffect(()=>{if(confirmedRetry&&confirmedRetry.nonce>retryAtMount.current&&confirmedRetry.type==='production.recordReceipt')setQuantity('');},[confirmedRetry?.nonce]);
  const unit = job.mode === 'bags' ? 'Bags' : 'MT';
  return <section className="drawer-section"><h3>Production received into stock</h3><p>{qty(recorded, unit)} recorded so far</p>{canEdit && job.status === 'running' && <form onSubmit={async e => { e.preventDefault(); if (await commit({ type: 'production.recordReceipt', jobId: job.id, totalActualQuantity: Math.round((recorded + +quantity) * 1000) / 1000, occurredOn: date }, 'Production received. Order progress and stock updated.')) { setQuantity(''); onSaved?.(); } }}><div className="field-grid"><label className="field">Production date<input type="date" required value={date} onChange={e => setDate(e.target.value)}/></label><label className="field">New quantity ({unit})<input ref={quantityInputRef} type="number" required min={unit === 'Bags' ? 1 : .001} step={unit === 'Bags' ? 1 : .001} value={quantity} onChange={e => setQuantity(e.target.value)}/></label></div><button className="button secondary full-width" disabled={mutationLocked || hasConflict || !+quantity}>Record production quantity</button></form>}{canEdit&&<p className="field-help">Done asks for the final total, including quantities already recorded here.</p>}</section>;
}
export function InventoryPagination({ total, page, setPage, label = 'Inventory', position = 'bottom', ready = true, controls }: { total: number; page: number; setPage: (page: number) => void; label?: string; position?: 'top' | 'bottom'; ready?: boolean; controls?: ReactNode }) {
  const pages = Math.max(1, Math.ceil(total / 50));
  useEffect(() => { if (ready && page > pages) setPage(pages); }, [ready, page, pages, setPage]);
  return <RecordPagination controls={controls} label={label} position={position} total={total} page={Math.min(page, pages)} onChange={setPage} itemLabel="items"/>;
}
