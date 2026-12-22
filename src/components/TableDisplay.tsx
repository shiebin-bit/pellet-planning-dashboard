import { useEffect, useId, useRef, useState } from 'react';
import { currentDensity, densityEvent } from './Density';
import { SlidersHorizontal } from 'lucide-react';
import './TableDisplay.css';

export type DisplayColumn = { id: string; label: string; optional?: boolean };
type Preference = { density: 'compact' | 'comfortable'; hidden: string[] };

/** Presentation only: never changes query parameters, totals or report exports. */
export function useTableDisplay(key: string, columns: readonly DisplayColumn[]) {
  // Only layout enums/column IDs live here, so shared-device sign-out can retain them.
  const storageKey = `millplan-ui.table-display.v1.${key}`;
  const [preference, setPreference] = useState<Preference>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      return {
        density: saved?.density === 'compact' || saved?.density === 'comfortable' ? saved.density : currentDensity(),
        hidden: Array.isArray(saved?.hidden) ? columns.filter(column => column.optional && saved.hidden.includes(column.id)).map(column => column.id) : [],
      };
    } catch { return { density: currentDensity(), hidden: [] }; }
  });
  useEffect(()=>{
    const sync=()=>setPreference(p=>({...p,density:currentDensity()}));
    window.addEventListener(densityEvent,sync);
    return ()=>window.removeEventListener(densityEvent,sync);
  },[]);
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(preference)); setSaveFailed(false); }
    catch { setSaveFailed(true); }
  }, [storageKey, preference]);
  return {
    ...preference, columns, saveFailed,
    tableProps: { className: 'display-table', 'data-density': preference.density },
    column: (id: string) => ({ hidden: columns.some(column => column.id === id && column.optional) && preference.hidden.includes(id) }),
    setDensity: (density: Preference['density']) => setPreference(previous => ({ ...previous, density })),
    toggleColumn: (id: string) => {
      if (!columns.some(column => column.id === id && column.optional)) return;
      setPreference(previous => ({ ...previous, hidden: previous.hidden.includes(id) ? previous.hidden.filter(value => value !== id) : [...previous.hidden, id] }));
    },
    reset: () => setPreference({ density: currentDensity(), hidden: [] }),
  };
}

export function TableDisplayControls({ label, view }: { label: string; view: ReturnType<typeof useTableDisplay> }) {
  const id = useId();
  const details = useRef<HTMLDetailsElement>(null);
  return <details ref={details} className="table-display-controls" onKeyDown={event => {
    if (event.key === 'Escape' && details.current?.open) {
      event.preventDefault(); event.stopPropagation(); details.current.open = false; details.current.querySelector('summary')?.focus();
    }
  }}>
    <summary aria-label={`${label} display options`}><SlidersHorizontal size={15}/><strong>Display</strong><span>{view.density === 'compact' ? 'Compact' : 'Comfortable'}{view.hidden.length > 0 ? ` · ${view.hidden.length} hidden` : ''}</span></summary>
    <div className="table-display-panel">
      <fieldset><legend>Row density</legend><div className="table-density-options">{(['comfortable', 'compact'] as const).map(density => <label key={density}><input type="radio" name={`density-${id}`} checked={view.density === density} onChange={() => view.setDensity(density)}/>{density === 'compact' ? 'Compact' : 'Comfortable'}</label>)}</div></fieldset>
      <fieldset><legend>Optional columns</legend><div className="table-column-options">{view.columns.filter(column => column.optional).map(column => <label key={column.id}><input type="checkbox" checked={!view.hidden.includes(column.id)} onChange={() => view.toggleColumn(column.id)}/>{column.label}</label>)}</div></fieldset>
      <div className="table-display-footer"><p>{view.saveFailed ? 'Preferences could not be saved. Changes apply for this session.' : 'Saved on this device. Filters, totals and exports stay unchanged.'}</p><button type="button" className="text-link" onClick={view.reset}>Reset display</button></div>
    </div>
  </details>;
}
