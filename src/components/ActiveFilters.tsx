import { X } from 'lucide-react';
import './ActiveFilters.css';

export interface ActiveFilter { id: string; label: string; remove: () => void }

export function ActiveFilters({label, filters}: {label: string; filters: ActiveFilter[]}) {
  if (!filters.length) return null;
  return <div className="active-filters" role="group" aria-label={label}>
    <span>Applied</span>{filters.map(filter => <button type="button" key={filter.id} title={filter.label} aria-label={`Remove ${filter.label}`} onClick={filter.remove}><span>{filter.label}</span><X size={13} aria-hidden="true"/></button>)}
  </div>;
}
