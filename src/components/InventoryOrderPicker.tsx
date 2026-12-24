import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { InventoryOrderProgress } from '../domain/inventoryTypes';
import { dateLabel, numberLabel } from '../lib/format';
import { ProductIdentity } from './ProductIdentity';
import './InventoryOrderPicker.css';
import { isDraftReviewOrder } from '../domain/draftOrderReview';

export function InventoryOrderPicker({
  orders,
  issueDates,
  sourceOrderIds,
  disabled,
  loading,
  stale,
  error,
  onIssueDatesChange,
  onSourceOrderIdsChange,
  onRefresh,
}: {
  orders: InventoryOrderProgress[];
  issueDates: string[];
  sourceOrderIds?: string[];
  disabled: boolean;
  loading: boolean;
  stale: boolean;
  error: string;
  onIssueDatesChange: (dates: string[]) => void;
  onSourceOrderIdsChange: (ids: string[] | undefined) => void;
  onRefresh: () => void;
}) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(true);
  const eligible = useMemo(() => orders.filter(order => order.planningEligible === true), [orders]);
  const dates = useMemo(() => {
    const counts = new Map<string, { eligible: number; review: number }>();
    for (const order of orders) {
      if (order.planningEligible !== true && !isDraftReviewOrder(order)) continue;
      const count = counts.get(order.dueDate) ?? { eligible: 0, review: 0 };
      if (order.planningEligible === true) count.eligible++; else count.review++;
      counts.set(order.dueDate, count);
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [orders]);
  const issueDateSet = useMemo(() => new Set(issueDates), [issueDates]);
  const matching = useMemo(() => eligible.filter(order => issueDateSet.has(order.dueDate)), [eligible, issueDateSet]);
  const query = search.trim().toLocaleLowerCase();
  const filtered = useMemo(() => matching.filter(order => !query || [order.doNo, order.materialCode, order.description, order.manualNotes ?? ''].some(value => value.toLocaleLowerCase().includes(query))), [matching, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / 50));
  const pageRows = filtered.slice((page - 1) * 50, page * 50);
  const selectedSet = useMemo(() => sourceOrderIds === undefined ? null : new Set(sourceOrderIds), [sourceOrderIds]);
  const selected = selectedSet === null ? matching : matching.filter(order => selectedSet.has(order.sourceOrderId));
  const bags = selected.filter(order => order.unit === 'Bags').reduce((sum, order) => sum + order.netToPlan, 0);
  const mt = selected.filter(order => order.unit === 'MT').reduce((sum, order) => sum + order.netToPlan, 0);

  useEffect(() => setPage(previous => Math.min(previous, pages)), [pages]);

  const changeDates = (next: string[]) => {
    onIssueDatesChange([...new Set(next)].sort());
    setPage(1);
  };
  const toggleOrder = (id: string, checked: boolean) => {
    const next = selectedSet === null ? new Set(matching.map(order => order.sourceOrderId)) : new Set(selectedSet);
    if (checked) next.add(id); else next.delete(id);
    onSourceOrderIdsChange([...next]);
  };

  return <section className="inventory-order-picker" aria-labelledby="eligible-orders-title" data-testid="inventory-issue-date-picker">
    <div className="inventory-order-picker-heading">
      <div><h3 id="eligible-orders-title"><button type="button" className="inventory-order-picker-toggle" aria-expanded={open} aria-controls="eligible-orders-content" onClick={() => setOpen(value => !value)}>Goods Issue Date</button></h3><p>Select non-consecutive dates, then optionally exclude individual orders. Adding dates includes their eligible orders and keeps your exclusions. Use All matching to reset.</p></div>
      <button type="button" className="button secondary" disabled={disabled || loading} onClick={onRefresh}><RefreshCw size={15}/>{loading ? 'Refreshing…' : 'Refresh eligible orders'}</button>
    </div>
    <div id="eligible-orders-content" hidden={!open}>
    {(stale || error) && <div className="notice warning" role="alert">{error || 'Eligible order data is out of date. Refresh it before generating a new draft.'}</div>}
    <div className="inventory-order-date-actions" role="group" aria-label="Goods Issue Date selection actions">
      <button type="button" className="text-link" disabled={disabled || !dates.length} onClick={() => changeDates(dates.map(([date]) => date))}>All dates</button>
      <button type="button" className="text-link" disabled={disabled} onClick={() => changeDates([])}>None</button>
      <span>{issueDates.length} of {dates.length} dates selected</span>
    </div>
    <div className="inventory-order-dates" aria-label="Eligible Goods Issue Dates">
      {dates.map(([date, count]) => <label key={date}><input type="checkbox" aria-label={`Issue date ${date}`} disabled={disabled} checked={issueDateSet.has(date)} onChange={event => changeDates(event.target.checked ? [...issueDates, date] : issueDates.filter(value => value !== date))}/><span><strong>{dateLabel(date, true)}</strong><small>{count.eligible} eligible {count.eligible === 1 ? 'order' : 'orders'}{count.review > 0 ? ` · ${count.review} need review` : ''}</small></span></label>)}
      {!loading && !dates.length && <p>No planning-eligible orders are available.</p>}
    </div>
    <div className="inventory-order-toolbar">
      <label><Search size={15}/><span className="sr-only">Search selected-date orders</span><input type="search" value={search} placeholder="Search DO, product or notes" onChange={event => { setSearch(event.target.value); setPage(1); }}/></label>
      <button type="button" className="text-link" disabled={!search} onClick={() => { setSearch(''); setPage(1); }}>Clear search</button>
      <span aria-live="polite"><strong>{selected.length}</strong> of {matching.length} orders selected · {numberLabel(bags, 0)} Bags · {numberLabel(mt, 3)} MT</span>
      <button type="button" className="text-link" disabled={disabled || sourceOrderIds === undefined} onClick={() => onSourceOrderIdsChange(undefined)}>All matching</button>
      <button type="button" className="text-link" disabled={disabled || sourceOrderIds?.length === 0} onClick={() => onSourceOrderIdsChange([])}>Clear selected orders</button>
    </div>
    <div className="table-scroll inventory-order-table" role="region" aria-label="Planning-eligible orders" tabIndex={0}>
      <table><thead><tr><th>SELECT</th><th>DO</th><th>PRODUCT</th><th>ISSUE DATE</th><th>REMAINING</th><th>MANUAL NOTES</th></tr></thead><tbody>
        {pageRows.map(order => <tr key={order.sourceOrderId}><td><input type="checkbox" disabled={disabled} aria-label={`Select order ${order.doNo}`} data-testid="eligible-order-checkbox" checked={selectedSet === null || selectedSet.has(order.sourceOrderId)} onChange={event => toggleOrder(order.sourceOrderId, event.target.checked)}/></td><td><strong>{order.doNo}</strong></td><td><ProductIdentity materialCode={order.materialCode} description={order.description} unit={order.unit} variant="compact"/></td><td>{dateLabel(order.dueDate, true)}</td><td>{numberLabel(order.netToPlan, order.unit === 'Bags' ? 0 : 3)} {order.unit}</td><td className="inventory-order-notes">{order.manualNotes || <span>—</span>}</td></tr>)}
        {!pageRows.length && <tr><td colSpan={6} className="data-empty">{issueDates.length ? 'No selected-date orders match this search.' : 'Choose at least one Goods Issue Date for new make-to-order work.'}</td></tr>}
      </tbody></table>
    </div>
    <div className="data-pagination"><span>{filtered.length ? (page - 1) * 50 + 1 : 0}–{Math.min(page * 50, filtered.length)} of {filtered.length}</span><div><button type="button" className="button secondary" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button><span>Page {page} of {pages}</span><button type="button" className="button secondary" disabled={page >= pages} onClick={() => setPage(value => value + 1)}>Next</button></div></div>
    </div>
  </section>;
}
