import {quantityLabel,relativeDay} from '../lib/format';
import {SapFollowUp,CollectionCentre} from '../components/OrderOperations';
import {useOrderSelection} from '../components/OrderSelection';
import {OrderBatchImpact} from '../components/OrderBatchImpact';
import type {ImpactOptions} from '../domain/dailyImport';
import { IssueReview } from '../components/IssueReview';
import { EditOrder } from '../components/EditOrder';
import { OrderQuickEdit } from '../components/OrderQuickEdit';
import { PasteOrders } from '../components/PasteOrders';
import { ManualOrderButton, OrderVerification } from '../components/ManualOrder';
import { TableDisplayControls, useTableDisplay } from '../components/TableDisplay';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Upload, RefreshCw, ArrowUpRight, ChevronLeft, ChevronRight, Search, ArrowLeft } from 'lucide-react';
import type { PlanningControlAction, SourceOrderObservation } from '../domain/dailyImport';
import type { SourceOrderDetail, SourceOrderPage, SourceOrderSummary } from '../domain/sourceTypes';
import { readImportBatches, readSourceOrder, readSourceOrders, readSourceObservations } from '../lib/dataApi';
import type { ImportBatchOption } from '../lib/dataApi';
import { dateLabel, fullDateTime, localDate, numberLabel } from '../lib/format';
import { useWorkspace } from '../lib/workspace';
import { EmptyState } from '../components/Shared';
import './Data.css';
import { DetailDialog } from '../components/DetailDialog';
import { ProductIdentity } from '../components/ProductIdentity';
import { bagWeightFromDescription } from '../lib/productLabel';
import { StockOrderPanel } from '../components/InventoryWorkspace';
import { AutoPlanningButton } from '../components/InventoryDraftDialog';
import { readInventoryOrders, readInventory } from '../lib/inventoryApi';
import { useListState, useListPageScroll, useListTableScroll } from '../lib/listNavigation';
import type { InventoryItemSnapshot, InventoryOrderProgress } from '../domain/inventoryTypes';
import { ImportReviewQueue } from '../components/ImportReviewQueue';
import { clearLeaveGuard, confirmLeave, useLeaveGuard } from '../lib/leaveGuard';
import { ActiveFilters, type ActiveFilter } from '../components/ActiveFilters';
import { OrderFilterPresets } from '../components/OrderFilterPresets';
import { EMPTY_ORDER_FILTERS, resolveOrderFilters, type OrderView, type RelativeIssueDates, type OrderFilterSelection } from '../lib/orderFilterPresets';

const ORDER_VIEWS=[{id:'all',label:'All orders'},{id:'needs-production',label:'Needs production'},{id:'ready-pickup',label:'Ready for pickup'},{id:'needs-review',label:'Needs review'}] as const;
const EMPTY_FILTERS=EMPTY_ORDER_FILTERS;

const productionLabels: Record<string, string> = { unplanned: 'Unplanned', pending: 'Planned', running: 'Running', completed: 'Completed', cancelled: 'Unplanned', 'external-complete': 'Historically complete', 'stock-ready': 'Stock ready' };
export function canPlanSource(order: SourceOrderSummary) { if(order.unit==="MT"&&(order.orderContext?.origin??"SAP")==="SAP"&&order.orderContext?.actualMt==null)return false; return (!order.planningControl || order.planningControl === 'active') && order.deliveryStatus !== 'delivered' && (order.netToPlan !== undefined ? order.netToPlan > 0 : !order.linkedJobId) && (order.effectivePlanningQuantity??order.quantity) > 0; }
function readyForPickup(order:SourceOrderSummary,p?:InventoryOrderProgress){
  return (!order.planningControl||order.planningControl==='active')&&order.deliveryStatus!=='delivered'&&order.quantity>0&&
    (p?p.ordered>p.delivered&&p.reserved+p.delivered+1e-7>=p.ordered:['completed','external-complete','stock-ready'].includes(order.productionStatus));
}
export function SourceStatus({ order,progress:p }: { order: SourceOrderSummary;progress?:InventoryOrderProgress }) {
  if(p){
    const ready=readyForPickup(order,p);
    const status=order.deliveryStatus==='delivered'||(p.ordered>0&&p.delivered>=p.ordered)?'Delivered':
      order.planningControl==='cancel'?'Cancelled order':order.planningControl==='hold'?'On hold':order.planningControl==='review'?'Status check required':
      ready?'Ready for pickup':order.productionStatus==='running'?'Running':
      p.reserved+p.delivered>0?'Partially ready':p.scheduledUnreceived>0?'Scheduled':'Unplanned';
    const style=status==='Delivered'||ready?'completed':status==='Running'?'running':status==='Cancelled order'?'planning-cancel':status==='On hold'?'planning-hold':'pending';
    return <div className="source-status"><span className={'source-tag '+style} title={order.planningControlReason}>{status}</span>
      {p.delivered>0&&p.delivered<p.ordered&&<span className="source-tag">Partially collected</span>}
      {order.needsReview&&<span className="source-tag review">Needs review</span>}</div>;
  }
  return <div className="source-status">{order.planningControl && order.planningControl !== 'active' && <span className={'source-tag planning-' + order.planningControl} title={order.planningControlReason}>{order.planningControl === 'cancel' ? 'Cancelled order' : order.planningControl === 'hold' ? 'On hold' : 'Status check required'}</span>}<span className={'source-tag ' + order.productionStatus}>{productionLabels[order.productionStatus]}</span>{order.deliveryStatus === 'delivered' && <span className="source-tag completed">Delivered</span>}{order.needsReview && order.planningControl !== 'review' && <span className="source-tag review">Needs review</span>}</div>;
}
export function DayCount({ value, stopped, label }: { value: number | null; stopped?: boolean; label: string }) {
  if (stopped) return <span className="muted">Complete</span>;
  if (label === 'pickup') return <span className={value !== null && value > 1 ? 'days-overdue' : ''}>{value === null ? 'Unknown' : `${value}d uncollected`}</span>;
  return <span className={value !== null && value < 0 ? 'days-overdue' : value === 0 ? 'days-today' : ''}>{value === null ? 'Unknown' : value < 0 ? `${Math.abs(value)}d overdue` : value === 0 ? 'Today' : `${value}d left`}<span className="sr-only"> {label}</span></span>;
}
const orderQuantity = (value: number, unit: SourceOrderSummary['unit']) => `${quantityLabel(value)} ${unit}`;

function OrderProgress({order, progress, compact}: {order: SourceOrderSummary; progress?: InventoryOrderProgress; compact: boolean}) {
  if(order.orderContext?.actualMt===null)return <>Awaiting Sales</>;
  if (!progress) return <>—</>;
  const quantities = [['Reserved stock',progress.reserved],['Produced',progress.produced],['Collected',progress.delivered],['Scheduled, not received',progress.scheduledUnreceived]] as const;
  return <div className="order-production-progress" aria-label={`Production progress ${order.doNo}`}>
    {compact?<strong>{orderQuantity(progress.netToPlan, order.unit)} to plan</strong>:
      <details className="order-progress-breakdown"><summary title="Show quantity breakdown"><strong>{orderQuantity(progress.netToPlan,order.unit)} to plan</strong></summary>
        <dl>{quantities.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{orderQuantity(value,order.unit)}</dd></div>)}</dl>
      </details>}
    {!compact&&progress.ordered>0&&<div className="order-meters">
      {([['Ready',Math.min(progress.ordered,progress.reserved+progress.delivered)],['Collected',progress.delivered]] as const).map(([label,amount])=>
        <div key={label} title={label+' · '+orderQuantity(amount,order.unit)+' / '+orderQuantity(progress.ordered,order.unit)}>
          <span>{label}</span><progress aria-label={label+' '+order.doNo} max={progress.ordered} value={amount}/><span>{Math.floor(amount*100/progress.ordered+1e-8)}%</span>
        </div>)}
    </div>}
    {compact&&<><small>{orderQuantity(progress.reserved,order.unit)} reserved · {orderQuantity(progress.produced,order.unit)} produced</small><small>{orderQuantity(progress.delivered,order.unit)} collected · {orderQuantity(progress.scheduledUnreceived,order.unit)} scheduled</small></>}
  </div>;
}
export function DataPage() {
  const { storageMode, openImport, mutationLocked, hasConflict, canEdit } = useWorkspace();
  const [section,setSection]=useListState<'orders'|'reviews'|'collection'|'followup'>('data.section','orders');
  return <div className="page data-page"><div className="page-heading"><div><h1>Orders</h1><p>Review customer orders, production progress, collections and imported differences.</p></div>{canEdit&&<div className="inventory-toolbar"><ManualOrderButton/><PasteOrders/><AutoPlanningButton/><button className="button primary" disabled={storageMode !== 'database' || mutationLocked || hasConflict} onClick={openImport}><Upload size={16}/>Import Excel</button></div>}</div>{storageMode === 'database' ? <><div className="order-views data-section-tabs" role="group" aria-label="Order data sections"><button aria-pressed={section==='orders'} onClick={()=>setSection('orders')}>Orders</button><button aria-pressed={section==='reviews'} onClick={()=>setSection('reviews')}>Import review queue</button><button aria-pressed={section==='followup'} onClick={()=>setSection('followup')}>SAP follow-up</button><button aria-pressed={section==='collection'} onClick={()=>setSection('collection')}>Collection</button></div>{section==='orders'?<DataBrowser/>:section==='followup'?<SapFollowUp/>:section==='collection'?<CollectionCentre/>:<ImportReviewQueue/>}</> : <div className="notice warning">Orders require the PostgreSQL workspace. Manual planning remains available offline.</div>}</div>;
}

export function DataBrowser({ onChoose, compact = false, chooseBlockedReason, initialSearch = '' }: { onChoose?: (order: SourceOrderSummary) => void; compact?: boolean; chooseBlockedReason?: (order: SourceOrderSummary) => string | null; initialSearch?: string }) {
  const [editing,setEditing]=useState(false);
  const [progressRevision,setProgressRevision]=useState<number>();
  const { revision,savedAt, openSource, openJob, mutationLocked, hasConflict, notify, canEdit } = useWorkspace();
  const listKey=compact?null:'orders';
  const display=useTableDisplay('orders',[{id:'progress',label:'Production progress',optional:true},{id:'status',label:'Status / collection',optional:true}]);
  const column=(id:string)=>compact?{}:display.column(id);
  const [search, setSearch] = useListState(listKey?listKey+'.search':null,initialSearch);
  const [view,setView]=useListState<OrderView>(listKey?listKey+'.view':null,'all');
  const [filtersOpen, setFiltersOpen] = useListState(listKey?listKey+'.filtersOpen':null,false);
  const filterId = useId();
  const [scrollArea, setScrollArea] = useState<HTMLDivElement | null>(null);
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });
  const [query, setQuery] = useState(search);
  const [storedFilters, setFilters] = useListState(listKey?listKey+'.filters':null,EMPTY_FILTERS);
  const [relativeDates, setRelativeDates] = useListState<RelativeIssueDates | null>(listKey?listKey+'.relativeDates':null,null);
  const [today, setToday] = useState(localDate());
  const filters = useMemo(() => resolveOrderFilters(storedFilters, relativeDates, today), [storedFilters, relativeDates, today]);
  const [page, setPage] = useListState(listKey?listKey+'.page':null,1);
  const [result, setResult] = useState<SourceOrderPage | null>(null);
  useEffect(() => {
    const area = scrollArea;
    if (compact || !area) {
      setScrollEdges(previous => previous.left || previous.right ? { left: false, right: false } : previous);
      return;
    }
    const update = () => {
      const left = area.scrollLeft > 1;
      const right = area.scrollLeft + area.clientWidth < area.scrollWidth - 1;
      setScrollEdges(previous => previous.left === left && previous.right === right ? previous : { left, right });
    };
    const observer = new ResizeObserver(update);
    observer.observe(area);
    if (area.firstElementChild) observer.observe(area.firstElementChild);
    area.addEventListener('scroll', update, { passive: true });
    update();
    return () => { observer.disconnect(); area.removeEventListener('scroll', update); };
  }, [compact, scrollArea]);
  const [batches, setBatches] = useState<ImportBatchOption[]>([]);
  const [loading, setLoading] = useState(true);
  useListPageScroll(listKey?listKey+'.position':null,!loading);
  useListTableScroll(scrollArea,listKey?listKey+'.table':null,JSON.stringify({page,query,filters,view}),!loading);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [detail, setDetail] = useState<SourceOrderDetail | null>(null);
  const [progress, setProgress] = useState<InventoryOrderProgress[]>([]);
  const [products,setProducts]=useState<InventoryItemSnapshot[]>([]);
  useEffect(() => { let active = true; Promise.all([readInventoryOrders(),readInventory()]).then(([data,stock]) => { if (active) { setProgress(stock.baselineDate ? data.orders : []);setProgressRevision(data.revision);setProducts(stock.items); } }).catch(() => { if (active) {setProgressRevision(undefined);setProgress([]);setProducts([]);} }); return () => { active = false; }; }, [savedAt, reload]);
  const request = useRef(0);
  const detailRequest = useRef(0);
  useEffect(() => { if (search === query) return; const timer = setTimeout(() => { setQuery(search); setPage(1); detailRequest.current++; setDetail(null); }, 250); return () => clearTimeout(timer); }, [search]);
  useEffect(() => {
    const tick = () => setToday(localDate());
    const timer = setInterval(tick, 30_000); document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, []);
  useEffect(() => {
    let current = true;
    readImportBatches().then(rows => { if (current) setBatches(rows); }).catch(() => { /* List still works if the batch menu is temporarily unavailable. */ });
    return () => { current = false; };
  }, [savedAt, reload]);
  useEffect(() => {
    const version = ++request.current;
    setLoading(true); setError('');
    const params = new URLSearchParams(Object.entries({ page: String(page), search: query, ...filters,view:compact?'':view }).filter(([, value]) => value !== ''));
    readSourceOrders(params).then(data => {
      if (version !== request.current) return;
      setResult(data); if (data.page !== page) setPage(data.page);
    }).catch(reason => { if (version === request.current) setError(reason instanceof Error ? reason.message : 'Orders could not be loaded.'); }).finally(() => { if (version === request.current) setLoading(false); });
    return () => { request.current++; };
  }, [query, filters, view, compact, page, savedAt, reload, today]);
  useEffect(() => { if (detail) void showDetail(detail.id); }, [savedAt, today, reload]);
  useEffect(() => () => { detailRequest.current++; }, []);
  const clearFilters=()=>{detailRequest.current++;setDetail(null);setSearch('');setQuery('');setFilters({...EMPTY_FILTERS});setRelativeDates(null);setView('all');setPage(1);};
  const applyFilterPreset=(value:OrderFilterSelection)=>{detailRequest.current++;setDetail(null);setSearch(value.search);setQuery(value.search);setFilters(value.filters);setRelativeDates(value.relative);setView(value.view);setPage(1);};
  const dates=useMemo(()=>new Map(progress.map(row=>[row.sourceOrderId,row.dueDate])),[progress]);
  const filterCount=Object.values(filters).filter(Boolean).length;
  const change = (key: keyof typeof filters, value: string) => { setFilters({ ...filters, [key]: value }); if(key==='deliveryFrom'||key==='deliveryTo')setRelativeDates(null); setPage(1); detailRequest.current++; setDetail(null); };
  async function showDetail(id: string) {
    const version = ++detailRequest.current;
    try { const data = await readSourceOrder(id); if (version === detailRequest.current) setDetail(data); }
    catch (reason) { if (version === detailRequest.current) notify(reason instanceof Error ? reason.message : 'Order could not be loaded.', true); }
  }
  const activeFilters: ActiveFilter[] = [
    ...(search ? [{id:'search',label:`Search: ${search}`,remove:() => {setSearch('');setQuery('');setPage(1);}}] : []),
    ...(Object.keys(filters) as Array<keyof typeof filters>).filter(key => filters[key]).map(key => {
      const value = filters[key];
      const labels: Record<keyof typeof filters,string> = {
        deliveryFrom:`Issue from: ${key === 'deliveryFrom' ? dateLabel(value,true) : value}`,deliveryTo:`Issue through: ${key === 'deliveryTo' ? dateLabel(value,true) : value}`,
        unit:`Packaging: ${value === 'MT' ? 'Bulk' : value}`,productionStatus:`Production: ${productionLabels[value] ?? value}`,
        deliveryStatus:`Delivery: ${value === 'pending' ? 'Not delivered' : 'Delivered'}`,
        overdue:value === 'pickup' ? 'Pickup overdue' : 'Production overdue',
        importId:`Import: ${batches.find(batch => batch.id === value)?.fileName ?? value}`,
      };
      return {id:key,label:labels[key],remove:() => change(key,'')};
    }),
  ];
  const awaitingSearch = search !== query;
  const selection=useOrderSelection(progress,result?.items.map(o=>o.id)??[],
    new URLSearchParams(Object.entries({search,...filters,view}).filter(([,value])=>value!=='')).toString(),
    !compact&&progressRevision===revision&&!!progress.length,loading||awaitingSearch||!!error);
  const total = result?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / 50));
  useEffect(() => { if (!loading && page > pages) setPage(pages); }, [loading, page, pages]);
  return <div className={'data-browser ' + (compact ? 'compact' : '')}>
    {!compact && progressRevision===revision && <IssueReview dates={dates}/>}
    {editing&&canEdit&&result&&<OrderQuickEdit orders={result.items} progress={progress} close={()=>setEditing(false)}/>}
    {!compact && result && <div className="data-stats" aria-label="Filtered order summary"><div><span>Matching orders</span><strong>{result.stats.total}</strong></div><div><span>Planned / running</span><strong>{result.stats.planned} / {result.stats.running}</strong></div><div title="Stock ready / production complete"><span>Stock ready / completed</span><strong>{result.stats.stockReady ?? 0} / {result.stats.completed}</strong></div><div><span>Delivered / pickup overdue</span><strong>{result.stats.delivered} / <em>{result.stats.overdue}</em></strong></div></div>}
    {detail && !compact && <SourceDetail order={{...detail,...(progress.find(p=>p.sourceOrderId===detail.id)?{netToPlan:progress.find(p=>p.sourceOrderId===detail.id)!.netToPlan}:{})}} onClose={() => { detailRequest.current++; setDetail(null); }} onReload={() => { void showDetail(detail.id); setReload(value => value + 1); }}/>}
    {!compact&&<div className="order-tools"><div className="order-views" role="group" aria-label="Order views">{ORDER_VIEWS.map(item=><button type="button" key={item.id} aria-pressed={view===item.id} onClick={()=>{setView(item.id);setPage(1);detailRequest.current++;setDetail(null);}}>{item.label}</button>)}</div><OrderFilterPresets today={today} current={{filters,relative:relativeDates,view,search}} onApply={applyFilterPreset}/></div>}
    <section className="panel data-list"><div className="data-filters">
      <label className="data-search"><Search size={16}/><input aria-label="Search order data" placeholder="DO no, customer, material or description" value={search} onChange={event => {setSearch(event.target.value);setPage(1);}}/></label>
      {!compact&&canEdit&&<button className="button secondary" disabled={progressRevision!==revision||!result?.items.length||!!error||mutationLocked||hasConflict||loading||awaitingSearch} onClick={()=>setEditing(true)}>Quick edit</button>}
      <button className="button secondary" disabled={loading} onClick={() => setReload(value => value + 1)} aria-label="Refresh order data"><RefreshCw size={15}/><span>Refresh</span></button>
      <button className="button secondary" aria-expanded={filtersOpen} aria-controls={filterId} onClick={() => setFiltersOpen(value => !value)}>{compact?'Filters':'Advanced filters'}{filterCount?` (${filterCount})`:''}</button>{!compact&&<TableDisplayControls label="Orders" view={display}/>}{(search||filterCount||view!=='all')&&<button className="text-link" onClick={clearFilters}>Clear filters</button>}
      <div className="data-filter-row" id={filterId} hidden={!filtersOpen}>
        <label>Issue date from<input type="date" value={filters.deliveryFrom} onChange={event => change('deliveryFrom', event.target.value)}/></label><label>Issue date to<input type="date" min={filters.deliveryFrom} value={filters.deliveryTo} onChange={event => change('deliveryTo', event.target.value)}/></label>
        <label>Unit<select aria-label="Unit" value={filters.unit} onChange={event => change('unit', event.target.value)}><option value="">All units</option><option>MT</option><option>Bags</option></select></label>
        <label>Production<select value={filters.productionStatus} onChange={event => change('productionStatus', event.target.value)}><option value="">All production</option><option value="unplanned">Unplanned</option><option value="pending">Planned</option><option value="running">Running</option><option value="stock-ready">Stock ready</option><option value="completed">Completed</option><option value="external-complete">Historically complete</option></select></label>
        <label>Delivery<select value={filters.deliveryStatus} onChange={event => change('deliveryStatus', event.target.value)}><option value="">All deliveries</option><option value="pending">Not delivered</option><option value="delivered">Delivered</option></select></label>
        <label>Deadline<select value={filters.overdue} onChange={event => change('overdue', event.target.value)}><option value="">All deadlines</option><option value="production">Production overdue</option><option value="pickup">Pickup overdue</option></select></label>
        <label>Import batch<select value={filters.importId} onChange={event => change('importId', event.target.value)}><option value="">All imports</option>{batches.map(batch => <option key={batch.id} value={batch.id}>{batch.fileName} · {batch.asOfDate} · {batch.id.slice(0, 8)}</option>)}</select></label>

      </div></div>
      <div className={'order-filter-context'+(activeFilters.length?' has-active-filters':'')}>
        <ActiveFilters label="Active order filters" filters={activeFilters}/>
        {!compact && <p className="date-scope" aria-label="Order date context"><strong>{ORDER_VIEWS.find(item=>item.id===view)?.label}{!activeFilters.length && ' · Goods Issue Dates: All dates'}</strong> · Deadlines as of {dateLabel(today, true)}.{!activeFilters.length && ' The planning date does not filter orders.'}</p>}
      </div>
      {!compact && (scrollEdges.left || scrollEdges.right) && <div className="order-scroll-tools" role="group" aria-label="Order table scrolling"><span>More columns</span><button className="button secondary" aria-label="Scroll order table left" disabled={!scrollEdges.left} onClick={() => scrollArea?.scrollBy({ left: -scrollArea.clientWidth * .7 })}><ChevronLeft size={15}/>Left</button><button className="button secondary" aria-label="Scroll order table right" disabled={!scrollEdges.right} onClick={() => scrollArea?.scrollBy({ left: scrollArea.clientWidth * .7 })}>Right<ChevronRight size={15}/></button></div>}
      {error ? <div className="data-empty" role="alert"><p>{error}</p><button className="button secondary" onClick={() => setReload(value => value + 1)}>Retry loading</button></div> : loading || awaitingSearch ? <div className="data-empty" role="status">Loading orders…</div> : result?.items.length ? <div ref={setScrollArea} className="table-scroll data-table-scroll" tabIndex={0} role="region" aria-label="Order table — scroll for more columns"><table data-density={compact?undefined:display.density} style={compact?undefined:{minWidth:1000-display.hidden.length*130}} className={'source-table' + (!compact ? ' orders-table display-table' : '')}>
        {!compact&&<colgroup>{[14,16,12,9,12,14,13,10].map((width,index)=><col key={index} {...column(['identity','product','date','quantity','actual','progress','status','actions'][index])} style={{width:`${width}%`}}/>)}</colgroup>}
        <thead><tr><th>{selection.header}DO / CUSTOMER</th><th>MATERIAL / DESCRIPTION</th><th>{compact?'ISSUE DATE':'ISSUE DATE / DEADLINE'}</th><th>{compact?'QUANTITY':'ORDER QTY'}</th>{!compact&&<th>ACTUAL QTY</th>}{compact&&<><th>PRODUCE BY</th><th>UNCOLLECTED</th></>}<th {...column('progress')}>PRODUCTION</th><th {...column('status')}>{compact?'STATUS':'STATUS / COLLECTION'}</th><th><span className="sr-only">Planning actions</span></th></tr></thead>
        <tbody>{result.items.map(original=>{
          const p=progress.find(row=>row.sourceOrderId===original.id);
          const order=p?{...original,netToPlan:p.netToPlan}:original;
          const blocked=compact?chooseBlockedReason?.(order):null;
          const ready=readyForPickup(order,p);
          const waiting=order.deliveryStatus!=='delivered'&&(!order.planningControl||order.planningControl==='active')&&!ready;
          const lead=waiting?<DayCount label="production" value={order.currentDeliveryLeadDays}/>:null;
          return <tr key={order.id}>
            <td>{selection.check?.(order.id,order.doNo)}<button className="data-order-link" disabled={compact&&(!!blocked||!canPlanSource(order))} title={blocked||undefined} onClick={()=>compact?onChoose?.(order):void showDetail(order.id)}>{order.doNo}</button>{order.orderContext&&order.orderContext.origin!=='SAP'&&<small><span className="source-tag">{order.orderContext.origin}{order.orderContext.sapDo?' / SAP':''}</span></small>}<small>{order.shipToParty||order.soldToParty||'—'}</small>{!compact&&p?.sapPresence&&<small className={p.sapPresence.misses&&!p.sapPresence.verifiedAt?'days-overdue':''}>SAP · {p.sapPresence.lastSeen}{p.sapPresence.misses?' · '+(p.sapPresence.verifiedAt?'Verified':'Missing ×'+p.sapPresence.misses):''}</small>}{order.manualNotes&&<small className="order-manual-note" title={order.manualNotes}>Manual note</small>}</td>
            <td><ProductIdentity variant={compact ? 'full' : 'compact'} materialCode={order.materialCode} description={order.description} unit={order.unit} bagWeightKg={bagWeightFromDescription(order.description) ?? products.find(item=>item.materialCode.toLowerCase()===order.materialCode.toLowerCase()&&item.unit===order.unit)?.bagWeightKg}/></td>
            <td className="table-key-date">{dateLabel(order.deliveryDate,true)}{relativeDay(order.deliveryDate)&&<small className="relative-day">{relativeDay(order.deliveryDate)}</small>}{!compact&&lead&&!relativeDay(order.deliveryDate)&&<small className="order-deadline">{lead}</small>}</td>
            <td className="tabular order-quantity">{orderQuantity(compact?(order.effectivePlanningQuantity??order.quantity):order.quantity,order.unit)}{!compact&&order.orderContext?.actualBags!==undefined&&<small>SAP</small>}{order.orderContext?.actualMt!==undefined&&<small>SAP max</small>}</td>
            {!compact&&<td className="tabular">{order.orderContext?.actualBags!==undefined?<strong>{order.orderContext.actualBags} Bags</strong>:order.orderContext?.actualMt===null?<strong className="pending-mt">Pending Confirmation</strong>:order.orderContext?.actualMt!==undefined?<strong>{order.orderContext.actualMt} MT</strong>:order.unit==='MT'&&(!order.orderContext||order.orderContext.origin==='SAP')?'Legacy · unverified':'—'}</td>}
            {compact&&<><td>{lead}</td><td><DayCount label="pickup" value={order.currentDaysOutstanding} stopped={order.deliveryStatus==='delivered'}/></td></>}
            <td {...column('progress')}><OrderProgress order={order} progress={p} compact={compact}/></td>
            <td {...column('status')}><SourceStatus order={order} progress={p}/>{!compact&&ready&&(order.currentDaysOutstanding??0)>1&&<small className="order-collection days-overdue">Pickup overdue · {(order.currentDaysOutstanding??1)-1}d</small>}</td>
            <td>{canEdit&&!compact&&order.orderContext?.actualMt===null&&order.planningControl!=='cancel'?<button className="text-link" disabled={mutationLocked} onClick={()=>void showDetail(order.id)}>Review qty</button>:canEdit&&canPlanSource(order)?<button className="button secondary" aria-label={blocked||'Plan production'} disabled={mutationLocked||hasConflict||!!blocked} title={blocked||undefined} onClick={()=>onChoose?onChoose(order):openSource(order)}>{blocked||(compact?'Plan production':<>Plan<ArrowUpRight size={14}/></>)}</button>:order.linkedJobId&&!compact?<button className="text-link" disabled={mutationLocked} onClick={()=>openJob(order.linkedJobId!,true)}>View card<ArrowUpRight size={14}/></button>:<span className="muted small">{!canEdit&&canPlanSource(order)?'View only':order.planningControl === 'hold' ? 'On hold' : order.planningControl === 'cancel' ? 'Cancelled' : order.planningControl === 'review' ? 'Check status' : order.quantity===0?'No quantity':order.needsReview?'Review order':order.productionStatus==='stock-ready'?'Covered by stock':'Already processed'}</span>}</td>
          </tr>;
        })}</tbody>
      </table></div> : <EmptyState title="No matching orders" text="Import an Excel workbook or adjust the filters."/>}
      <div className="table-foot data-pagination"><span aria-live="polite">{total ? (page - 1) * 50 + 1 : 0}–{Math.min(page * 50, total)} of {total} orders</span><nav aria-label="Order data pages"><button className="button secondary" disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)}><ChevronLeft size={15}/>Previous</button><span>Page {page} of {pages}</span><button className="button secondary" disabled={loading || page >= pages} onClick={() => setPage(value => value + 1)}>Next<ChevronRight size={15}/></button></nav></div>
    </section>{selection.dock}<details className="operation-help"><summary>How production and collection dates work</summary><p>Production lead is days until the Goods Issue Date in MYT. Outstanding is 1 on the issue date and increases daily until collection is complete. Ready includes collected units plus reserved stock. Pickup is overdue only after the issue date when the full balance is available. Production and collection are recorded separately.</p></details>
  </div>;
}

/** Reuse the same guarded order details from a production card without navigating away. */
export function SourceOrderDetails({orderId,onClose,returnLabel='Back to production'}: {orderId:string;onClose:()=>void;returnLabel?:string}) {
  const {savedAt,notify}=useWorkspace();
  const [order,setOrder]=useState<SourceOrderDetail|null>(null);
  const [error,setError]=useState('');
  const [reload,setReload]=useState(0);
  const hasOrder=useRef(false);
  useEffect(()=>{
    let active=true;setError('');
    readSourceOrder(orderId).then(data=>{if(active){setOrder(data);hasOrder.current=true;}}).catch(reason=>{
      if(!active)return;
      const message=reason instanceof Error?reason.message:'Order details could not be loaded.';
      if(hasOrder.current)notify(message,true);else setError(message);
    });
    return()=>{active=false;};
  },[orderId,savedAt,reload]);
  if(order)return <SourceDetail order={order} onClose={onClose} backLabel={returnLabel} onReload={()=>setReload(value=>value+1)}/>;
  return <DetailDialog title="Order details" subtitle={returnLabel === 'Back to production' ? 'Opened from production' : returnLabel==='Back to reservations'?'Opened from reserved stock':'Opened from handover'} closeLabel="Close order details" onClose={onClose}>
    <button type="button" className="text-link source-back-link" onClick={onClose}><ArrowLeft size={15}/>{returnLabel}</button>
    {error?<div className="data-error" role="alert">{error}<p>The production card's saved order allocation is retained.</p><button type="button" className="text-link" onClick={()=>setReload(value=>value+1)}>Retry order details</button></div>:<p role="status">Loading order details…</p>}
  </DetailDialog>;
}

function SourceDetail({ order, onClose, onReload, backLabel }: { order: SourceOrderDetail; onClose: () => void; onReload: () => void; backLabel?:string }) {
  const { commit, mutationLocked, hasConflict, openSource, openJob, canEdit } = useWorkspace();
  const [action, setAction] = useState<'deliver' | 'reopen' | null>(null);
  const [reason, setReason] = useState('');
  const [editingDetails,setEditingDetails]=useState(false);
  const serverNotes = order.manualNotes;
  const [notes, setNotes] = useState(serverNotes);
  const [notesBaseline, setNotesBaseline] = useState(serverNotes);
  const lastServerNotes = useRef(serverNotes);
  const notesGuard = `order-notes-${order.id}`;
  const notesDirty = notes !== notesBaseline;
  useLeaveGuard(notesGuard, notesDirty, 'This order has unsaved manual notes.');
  useEffect(() => { setAction(null); setReason(''); }, [order.id]);
  useEffect(() => { lastServerNotes.current = serverNotes; setNotes(serverNotes); setNotesBaseline(serverNotes); }, [order.id]);
  useEffect(() => {
    if (serverNotes === lastServerNotes.current) return;
    lastServerNotes.current = serverNotes;
    if (!notesDirty) { setNotes(serverNotes); setNotesBaseline(serverNotes); }
  }, [serverNotes, notesDirty]);
  const mayDeliver = !order.linkedJobId || order.productionStatus === 'completed';
  async function save() {
    if (await commit({ type: 'data.setDeliveryStatus', sourceOrderId: order.id, delivered: action === 'deliver', ...(reason.trim() ? { reason: reason.trim() } : {}) }, action === 'deliver' ? 'Delivery recorded.' : 'Delivery reopened.')) { setAction(null); onReload(); }
  }
  const leave = (action: () => void) => { if (!confirmLeave(notesGuard)) return false; clearLeaveGuard(notesGuard); action(); return true; };
  async function saveNotes() {
    if (!canEdit || !notesDirty || mutationLocked || hasConflict) return;
    if (await commit({ type: 'data.setOrderNotes', sourceOrderId: order.id, notes }, 'Manual notes saved.')) { setNotesBaseline(notes); clearLeaveGuard(notesGuard); onReload(); }
  }
  if(editingDetails)return <EditOrder order={order} close={()=>setEditingDetails(false)} saved={()=>{setEditingDetails(false);onReload()}}/>;
  return <DetailDialog title="Order details" subtitle={`${order.doNo} · ${order.materialCode}`} closeLabel="Close order details" onClose={() => leave(onClose)}><section className="source-detail">{backLabel&&<button type="button" className="text-link source-back-link" disabled={mutationLocked} onClick={()=>leave(onClose)}><ArrowLeft size={15}/>{backLabel}</button>}<p>{order.description}</p>
  {canEdit&&<button className="button primary" disabled={mutationLocked||hasConflict||notesDirty} onClick={()=>setEditingDetails(true)}>Edit order</button>}
  {order.orderContext?.actualBags!==undefined&&<div className="order-confirmation">
    <strong>SAP quantity · {order.quantity} Bags</strong><span>Actual Quantity · {order.orderContext.actualBags} Bags</span>
    <span>Effective planning quantity · {order.effectivePlanningQuantity} Bags</span></div>}
  {order.unit==='MT'&&(order.orderContext?.origin??'SAP')==='SAP'&&<div className="order-confirmation">
    <strong>SAP maximum · {order.quantity} MT</strong><span>Actual Quantity · {order.orderContext?.actualMt===undefined?'Legacy · unverified':order.orderContext.actualMt===null?'Pending Confirmation':order.orderContext.actualMt+' MT'}</span>
    <span>Effective planning quantity · {order.orderContext?.actualMt===null?'Pending Confirmation':(order.orderContext?.actualMt??order.quantity)+' MT'}</span></div>}
  {!!order.orderContext?.edits?.length&&<details className="source-versions"><summary>Order edit history · {order.orderContext.edits.length}</summary>{order.orderContext.edits.slice().reverse().map((e,i)=><div key={i}><strong>{e.by} · {fullDateTime(e.at)}</strong><p>{e.reason}</p><pre>Before {e.before}</pre><pre>After {e.after}</pre></div>)}</details>}
  <SourceStatus order={order}/><OrderVerification key={'verification-'+order.id} order={order} onReload={onReload}/>{canEdit&&<OrderPlanningControl order={order} onReload={onReload}/>}<StockOrderPanel key={order.id} orderId={order.id} onLeave={() => leave(onClose)}/>{order.needsReview && order.planningControl !== 'review' && <div className="notice warning">The imported order differs from its production card, or delivery was reported before production finished. Review both records. Existing production quantities and timestamps are retained.</div>}<section className="order-manual-notes" aria-labelledby={`manual-notes-${order.id}`}><div><h3 id={`manual-notes-${order.id}`}>Manual notes</h3><p>Internal planning notes. These are separate from the Excel remark and preserve line breaks.</p></div>{canEdit?<><label className="sr-only" htmlFor={`manual-notes-input-${order.id}`}>Manual notes</label><textarea id={`manual-notes-input-${order.id}`} aria-label="Manual notes" maxLength={2000} value={notes} disabled={mutationLocked||hasConflict} onChange={event=>setNotes(event.target.value)}/><div className="order-manual-notes-actions"><span>{notes.length} / 2000</span><button type="button" className="button secondary" disabled={!notesDirty||mutationLocked||hasConflict} onClick={()=>void saveNotes()}>Save notes</button></div></>:<p className="order-manual-notes-readonly">{serverNotes || 'No manual notes.'}</p>}</section><dl className="source-details-grid">{[
    ['Goods Issue Date', dateLabel(order.deliveryDate)], ['Sold to Party', order.soldToParty], ['Ship to Party', order.shipToParty], ['Quantity', `${order.quantity} ${order.unit}`], ['Remark (Excel)', order.remark], ['Medication', order.medication], ['FMR / OMED', order.fmrOmed], ['Original production lead days', order.deliveryLeadDays], ['Outstanding day (Excel)',order.currentDaysOutstanding], ['Original pickup days', order.daysOutstanding], ['Excel as-of date', order.importAsOfDate], ['Delivery source', order.deliverySource], ['Delivery recorded at', order.deliveryRecordedAt ? fullDateTime(order.deliveryRecordedAt) : 'Not recorded'], ['Delivery reason', order.deliveryReason], ['Latest import', order.importFileName], ['Order version', order.version],
  ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value === null || value === '' ? '—' : value}</dd></div>)}</dl><div className="source-detail-actions">{canEdit&&canPlanSource(order) && <button className="button primary" disabled={mutationLocked || hasConflict} onClick={() => leave(() => { onClose(); openSource(order); })}>Plan production</button>}{order.linkedJobId && <button className="button secondary" disabled={mutationLocked} onClick={() => leave(() => { onClose(); openJob(order.linkedJobId!, true); })}>Open production card</button>}{canEdit&&!order.inventoryTracked && (order.deliveryStatus === 'delivered' ? <button className="button secondary" disabled={mutationLocked || hasConflict} onClick={() => setAction('reopen')}>Reopen delivery</button> : <button className="button secondary" disabled={!mayDeliver || mutationLocked || hasConflict} title={!mayDeliver ? 'Complete the linked production card first' : undefined} onClick={() => setAction('deliver')}>Mark delivered</button>)}</div>{canEdit&&action && <div className="source-delivery-confirm"><p>{action === 'reopen' ? 'Give a reason to reopen this delivery.' : order.linkedJobId ? 'Confirm that the customer has collected this order.' : 'This order has no production card. Confirm external production and customer collection. No actual production timestamps will be created.'}</p><label className="field">{action === 'reopen' ? 'Reason (required)' : 'Delivery note (optional)'}<input value={reason} maxLength={1000} onChange={event => setReason(event.target.value)}/></label><button className="button primary" disabled={mutationLocked || hasConflict || action === 'reopen' && !reason.trim()} onClick={() => void save()}>Confirm {action === 'reopen' ? 'reopen' : 'delivery'}</button><button className="button secondary" disabled={mutationLocked} onClick={() => setAction(null)}>Cancel</button></div>}<OrderObservationHistory orderId={order.id}/><details className="source-versions"><summary>Import history · {order.versionTotal ?? order.versions.length} version{(order.versionTotal ?? order.versions.length) === 1 ? '' : 's'}</summary>{(order.versionTotal ?? order.versions.length)>order.versions.length&&<p className="data-note">Showing the latest {order.versions.length} versions. The full history is included in database backups.</p>}{order.versions.map(version => <div key={version.version}><strong>Version {version.version}</strong> · {fullDateTime(version.importedAt)}<pre>{JSON.stringify(version.fields, null, 2)}</pre></div>)}</details><p className="data-note">“Delivery recorded at” is when this system received the confirmation; it may differ from the physical collection time.</p></section></DetailDialog>;
}


function OrderPlanningControl({order,onReload}:{order:SourceOrderDetail;onReload:()=>void}) {
  const {commit,mutationLocked,hasConflict,toast}=useWorkspace();
  const [action,setAction]=useState<PlanningControlAction>('release');
  const [reason,setReason]=useState('');
  const [impact,setImpact]=useState<ImpactOptions>({});
  const [stockAccounted,setStockAccounted]=useState(false);
  const [open,setOpen]=useState(false);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{setImpact({});setOpen(order.planningControl==='review');setReason('');setStockAccounted(false);setFailed(false);},[order.id]);
  const labels:Record<PlanningControlAction,string>={release:'Release for planning',hold:'Put on hold',cancel:'Cancel order',historicalDone:'Confirm historically production ready (DONE)',historicalOut:'Confirm historically collected (OUT)'};
  const control=order.planningControl??'active';
  return <section className={'order-planning-control control-'+control} aria-label="Order planning control">
    <div><strong>{control==='active'?'Planning status: active':control==='cancel'?'Cancelled - not available for planning':control==='hold'?'On hold - stock reservation retained':'Review historical status before planning'}</strong>{order.planningControlReason&&<p>{order.planningControlReason}</p>}<button className="text-link" aria-expanded={open} onClick={()=>{setImpact({});setAction(control==='hold'||control==='cancel'?control:'release');setOpen(value=>!value);}}>{open?'Close status controls':'Change planning status'}</button></div>
    {open&&<form onSubmit={async event=>{event.preventDefault();setFailed(false);if(await commit({type:'data.setPlanningControl',sourceOrderId:order.id,action,reason:reason.trim(),...((action==='cancel'||action==='hold')?impact:{}),...(action==='historicalOut'?{stockAccounted}:{} )},'Order planning status updated with its reason.')){setReason('');setStockAccounted(false);setOpen(false);onReload();}else setFailed(true);}}>
      <label className="field">Action<select value={action} disabled={mutationLocked} onChange={event=>{setImpact({});setAction(event.target.value as PlanningControlAction);setStockAccounted(false);}}>{Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <p className="data-note">{action==='cancel'?'Cancel blocks new planning and releases stock reservations. Existing production records are retained.':action==='hold'?'Hold blocks new planning and keeps stock reserved.':action==='historicalDone'?'DONE confirms that production was already ready. It does not record a new production receipt or actual start/end time.':action==='historicalOut'?'Use this only to correct historical status when stock has already been accounted for. To record a new customer collection, use Record collection below.':'Release enables this order for planning after its status has been checked. Existing production and stock movements are retained.'}</p>
      {(action==='hold'||action==='cancel')&&<OrderBatchImpact ids={[order.id]} value={impact} onChange={setImpact}/>}
      {action==='historicalOut'&&<label className="checkbox-label"><input type="checkbox" checked={stockAccounted} onChange={event=>setStockAccounted(event.target.checked)}/>The stock for this historical collection has already been deducted. Do not deduct it again.</label>}
      <label className="field">Reason<textarea required maxLength={1000} value={reason} onChange={event=>setReason(event.target.value)} placeholder="Record what was checked and why this status is correct"/></label>
      <button className="button secondary" disabled={mutationLocked||hasConflict||!reason.trim()||(action==='historicalOut'&&!stockAccounted)}>Confirm status change</button>
      {failed&&toast?.error&&<p className="data-error" role="alert">{toast.message}</p>}
    </form>}
  </section>;
}


function OrderObservationHistory({orderId}:{orderId:string}) {
  const {savedAt}=useWorkspace();
  const [open,setOpen]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState('');
  const [observations,setObservations]=useState<SourceOrderObservation[]>([]);
  const [reload,setReload]=useState(0),[page,setPage]=useState(1);
  useEffect(()=>{
    if(!open)return;
    let active=true;setLoading(true);setError('');
    readSourceObservations(orderId).then(rows=>{if(active){setObservations(rows);setPage(1);}}).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:'Could not load report history.');}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[open,orderId,savedAt,reload]);
  return <details className="source-observations" open={open} onToggle={event=>setOpen(event.currentTarget.open)}><summary>Daily report history{open?` - ${observations.length} observations`:''}</summary>
    <p className="data-note">Original dated remarks and day counts are retained for traceability. A blank later remark does not reset an earlier status. These observations do not create actual production or collection timestamps.</p>
    {loading&&<p role="status">Loading daily report history...</p>}
    {error&&<p className="data-error" role="alert">{error} <button className="text-link" onClick={()=>setReload(value=>value+1)}>Retry</button></p>}
    {!loading&&!error&&!observations.length&&<p className="data-note">No dated baseline observations for this order.</p>}
    {!!observations.length&&<><div className="table-scroll import-preview" role="region" aria-label="Daily order observations" tabIndex={0}><table><thead><tr><th>REPORT DATE</th><th>REMARK</th><th>READY / COLLECTION</th><th>QUANTITY</th><th>ISSUE DATE</th><th>LEAD / OUTSTANDING</th></tr></thead><tbody>{observations.slice((page-1)*50,page*50).map(row=><tr key={row.id}><td>{dateLabel(row.asOfDate)}</td><td><strong>{row.rawStatus||'Blank'}</strong></td><td>{row.effectiveStatus.toUpperCase()}</td><td>{orderQuantity(row.fields.quantity,row.fields.unit)}</td><td>{row.fields.deliveryDate?dateLabel(row.fields.deliveryDate):'Not recorded'}</td><td>{row.fields.deliveryLeadDays??'Not recorded'} / {row.fields.daysOutstanding??'Not recorded'}</td></tr>)}</tbody></table></div><div className="data-pagination"><span>{(page-1)*50+1}-{Math.min(page*50,observations.length)} of {observations.length}</span><div><button className="button secondary" disabled={page<=1} onClick={()=>setPage(value=>value-1)}>Previous</button><button className="button secondary" disabled={page*50>=observations.length} onClick={()=>setPage(value=>value+1)}>Next</button></div></div></>}
  </details>;
}
