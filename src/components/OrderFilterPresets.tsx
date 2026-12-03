import { useEffect, useId, useState } from 'react';
import { Bookmark } from 'lucide-react';
import { dateLabel } from '../lib/format';
import { MAX_ORDER_FILTER_PRESETS, parseOrderFilterPresets, resolveOrderFilters, writeOrderFilterPreset, type OrderFilterPreset, type OrderFilterSelection } from '../lib/orderFilterPresets';
import { useAuth } from '../lib/auth';
import { createOrderFilterPresetId, orderFilterPresetStorageKey } from '../lib/orderFilterPresetScope';
import './OrderFilterPresets.css';

interface Props { current: OrderFilterSelection; today: string; onApply: (value: OrderFilterSelection) => void }
export function OrderFilterPresets(props: Props) {
  const { user } = useAuth();
  const storageKey = user ? orderFilterPresetStorageKey(user.id) : null;
  return storageKey ? <StoredOrderFilterPresets {...props} key={storageKey} storageKey={storageKey}/> : null;
}
function StoredOrderFilterPresets({ current, today, onApply, storageKey }: Props & { storageKey: string }) {
  const [presets, setPresets] = useState(() => {
    try { return parseOrderFilterPresets(localStorage.getItem(storageKey)); } catch { return []; }
  });
  const [selected, setSelected] = useState('');
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [dateMode, setDateMode] = useState<'fixed' | 'relative'>('fixed');
  const [from, setFrom] = useState(1), [to, setTo] = useState(3);
  const [message, setMessage] = useState(''), [error, setError] = useState('');
  const id = useId();
  const preset = presets.find(item => item.id === selected);
  const modified = !!preset && (JSON.stringify(resolveOrderFilters(preset.filters, preset.relative, today)) !== JSON.stringify(current.filters) || preset.search !== current.search || preset.view !== current.view || JSON.stringify(preset.relative) !== JSON.stringify(current.relative));
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setPresets(parseOrderFilterPresets(event.newValue));
    };
    window.addEventListener('storage', changed); return () => window.removeEventListener('storage', changed);
  }, [storageKey]);
  useEffect(() => {
    if (!preset) { setSelected(''); return; }
  }, [preset]);

  function apply(value: OrderFilterPreset) {
    setSelected(value.id); setName(value.name); setDateMode(value.relative ? 'relative' : 'fixed');
    setFrom(value.relative?.from ?? 1); setTo(value.relative?.to ?? 3);
    onApply({ ...value, filters: resolveOrderFilters(value.filters, value.relative, today) });
    setError(''); setMessage(`Applied “${value.name}”.`);
  }
  function persist(next: OrderFilterPreset[]) {
    localStorage.setItem(storageKey, JSON.stringify({ version: 1, presets: next }));
    setPresets(next);
  }
  function save(update: boolean) {
    try {
      const latest = parseOrderFilterPresets(localStorage.getItem(storageKey));
      if (update && !latest.some(item => item.id === selected)) throw new Error('This filter was removed in another window. Save it as a new filter.');
      const value: OrderFilterPreset = { ...current, filters: { ...current.filters }, relative: dateMode === 'relative' ? { from, to } : null, id: update ? selected : createOrderFilterPresetId(), name };
      const next = writeOrderFilterPreset(latest, value);
      persist(next); apply(next.find(item => item.id === value.id)!); setOpen(false); setMessage(`Saved “${name.trim()}” in this browser.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Browser storage is unavailable. Filters were not saved.'); }
  }
  function remove() {
    try {
      const latest = parseOrderFilterPresets(localStorage.getItem(storageKey));
      persist(latest.filter(item => item.id !== selected)); setSelected(''); setName(''); setError('');
      setMessage('Saved filter deleted. Current order filters are unchanged.');
    } catch { setError('Browser storage is unavailable. The saved filter was not deleted.'); }
  }
  return <section className="order-filter-presets" aria-label="Saved order filters">
    <div className="order-preset-toolbar">
      <label><Bookmark size={16}/><span>Saved filters</span><select aria-label="Saved order filter" value={selected} onChange={event => { const item = presets.find(value => value.id === event.target.value); if (item) apply(item); else { setSelected(''); setMessage(''); } }}><option value="">Current filters</option>{presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <button type="button" className="text-link" aria-expanded={open} aria-controls={id} onClick={() => { setOpen(value => !value); setError(''); if (!preset) { setName(''); setDateMode(current.relative ? 'relative' : 'fixed'); setFrom(current.relative?.from ?? 1); setTo(current.relative?.to ?? 3); } }}>Save / manage filters</button>
      {modified && <><span className="order-preset-relative">Modified · not saved</span><button type="button" className="text-link" onClick={() => preset && apply(preset)}>Reapply saved filter</button></>}
      {current.relative && <span className="order-preset-relative">Updates daily · MYT</span>}
    </div>
    {open && <div id={id} className="order-preset-editor">
      <p>Save the current search, view and advanced filters on this computer for this account. They stay available after sign-out and are not shared with other accounts.</p>
      <div className="order-preset-fields">
        <label>Filter name<input maxLength={60} value={name} placeholder="e.g. Tomorrow Bags" onChange={event => setName(event.target.value)}/></label>
        <label>Issue date behaviour<select value={dateMode} onChange={event => setDateMode(event.target.value as 'fixed' | 'relative')}><option value="fixed">Fixed dates</option><option value="relative">Relative (MYT)</option></select></label>
        {dateMode === 'relative' && <><label>From day offset<input type="number" min={-365} max={365} step={1} value={Number.isFinite(from) ? from : ''} onChange={event => setFrom(event.target.value === '' ? NaN : Number(event.target.value))}/></label><label>Through day offset<input type="number" min={Number.isFinite(from) ? from : -365} max={365} step={1} value={Number.isFinite(to) ? to : ''} onChange={event => setTo(event.target.value === '' ? NaN : Number(event.target.value))}/></label></>}
      </div>
      {dateMode === 'relative' && <p className="order-preset-date-help">0 = today, 1 = tomorrow, −1 = yesterday. {Number.isInteger(from) && Number.isInteger(to) && from >= -365 && to <= 365 && from <= to ? <>Currently {dateLabel(resolveOrderFilters(current.filters, { from, to }, today).deliveryFrom, true)} – {dateLabel(resolveOrderFilters(current.filters, { from, to }, today).deliveryTo, true)}.</> : 'Choose a valid range from −365 to 365.'}</p>}
      <div className="order-preset-actions"><button type="button" className="button secondary" onClick={() => save(false)}>Save as new & apply</button><button type="button" className="button secondary" disabled={!preset} onClick={() => save(true)}>Update selected & apply</button><button type="button" className="text-link danger-text" disabled={!preset} onClick={remove}>Delete selected</button><span>{presets.length} / {MAX_ORDER_FILTER_PRESETS} saved</span></div>
    </div>}
    {message && <p className="order-preset-feedback" role="status">{message}</p>}
    {error && <p className="data-error" role="alert">{error}</p>}
  </section>;
}
