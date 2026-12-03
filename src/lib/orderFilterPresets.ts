import { addDays } from './format';

export const EMPTY_ORDER_FILTERS = { deliveryFrom: '', deliveryTo: '', unit: '', productionStatus: '', deliveryStatus: '', overdue: '', importId: '' };
export type OrderFilters = typeof EMPTY_ORDER_FILTERS;
export type OrderView = 'all' | 'needs-production' | 'ready-pickup' | 'needs-review';
export interface RelativeIssueDates { from: number; to: number }
export interface OrderFilterSelection { filters: OrderFilters; search: string; view: OrderView; relative: RelativeIssueDates | null }
export interface OrderFilterPreset extends OrderFilterSelection { id: string; name: string }
export const MAX_ORDER_FILTER_PRESETS = 20;

export function resolveOrderFilters(filters: OrderFilters, relative: RelativeIssueDates | null, today: string): OrderFilters {
  return relative ? { ...filters, deliveryFrom: addDays(today, relative.from), deliveryTo: addDays(today, relative.to) } : { ...filters };
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown) => typeof value === 'string' && (value === '' || /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T12:00:00Z').toISOString().slice(0, 10) === value);
const choices: Record<keyof OrderFilters, readonly string[] | null> = {
  deliveryFrom: null, deliveryTo: null, unit: ['', 'MT', 'Bags'],
  productionStatus: ['', 'unplanned', 'pending', 'running', 'stock-ready', 'completed', 'external-complete'],
  deliveryStatus: ['', 'pending', 'delivered'], overdue: ['', 'production', 'pickup'], importId: null,
};

export function validRelativeIssueDates(value: unknown): value is RelativeIssueDates {
  return object(value) && Number.isInteger(value.from) && Number.isInteger(value.to) && Number(value.from) >= -365 && Number(value.to) <= 365 && Number(value.from) <= Number(value.to);
}

/** Explicitly saved browser preferences only; reject corrupted or unsupported data. */
export function parseOrderFilterPresets(raw: string | null): OrderFilterPreset[] {
  if (!raw || raw.length > 100_000) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!object(value) || value.version !== 1 || !Array.isArray(value.presets) || value.presets.length > MAX_ORDER_FILTER_PRESETS) return [];
    const ids = new Set<string>(), names = new Set<string>();
    return value.presets.flatMap((entry: unknown) => {
      if (!object(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 100 || typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 60 || typeof entry.search !== 'string' || entry.search.length > 200 || !['all', 'needs-production', 'ready-pickup', 'needs-review'].includes(String(entry.view)) || !object(entry.filters) || entry.relative !== null && !validRelativeIssueDates(entry.relative)) return [];
      const filters = { ...EMPTY_ORDER_FILTERS };
      for (const key of Object.keys(filters) as Array<keyof OrderFilters>) {
        const val = entry.filters[key];
        if (typeof val !== 'string' || val.length > 200 || choices[key] && !choices[key]!.includes(val)) return [];
        if ((key === 'deliveryFrom' || key === 'deliveryTo') && !date(val)) return [];
        filters[key] = val;
      }
      if (filters.deliveryFrom && filters.deliveryTo && filters.deliveryFrom > filters.deliveryTo) return [];
      const name = entry.name.trim(), folded = name.toLocaleLowerCase();
      if (ids.has(entry.id) || names.has(folded)) return [];
      ids.add(entry.id); names.add(folded);
      return [{ id: entry.id, name, filters, search: entry.search, view: entry.view as OrderView, relative: entry.relative === null ? null : { from: entry.relative.from as number, to: entry.relative.to as number } }];
    });
  } catch { return []; }
}

export function writeOrderFilterPreset(presets: OrderFilterPreset[], candidate: OrderFilterPreset): OrderFilterPreset[] {
  const name = candidate.name.trim();
  if (!name || name.length > 60) throw new Error('Use a name between 1 and 60 characters.');
  if (presets.some(preset => preset.id !== candidate.id && preset.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error('A saved filter already uses this name.');
  const exists = presets.some(preset => preset.id === candidate.id);
  if (!exists && presets.length >= MAX_ORDER_FILTER_PRESETS) throw new Error('You can save up to 20 filters. Delete one before adding another.');
  const next = exists ? presets.map(preset => preset.id === candidate.id ? { ...candidate, name } : preset) : [...presets, { ...candidate, name }];
  if (parseOrderFilterPresets(JSON.stringify({ version: 1, presets: next })).length !== next.length) throw new Error('Check the filter dates, search length and relative day range (−365 to 365).');
  return next;
}
