import { describe, expect, it } from 'vitest';
import { EMPTY_ORDER_FILTERS, MAX_ORDER_FILTER_PRESETS, parseOrderFilterPresets, resolveOrderFilters, writeOrderFilterPreset, type OrderFilterPreset } from './orderFilterPresets';

const preset = (patch: Partial<OrderFilterPreset> = {}): OrderFilterPreset => ({ id: 'one', name: 'Tomorrow Bags', filters: { ...EMPTY_ORDER_FILTERS, unit: 'Bags' }, search: '', view: 'needs-production', relative: { from: 1, to: 1 }, ...patch });
const parse = (presets: unknown[]) => parseOrderFilterPresets(JSON.stringify({ version: 1, presets }));
describe('explicit saved order filters', () => {
  it('resolves inclusive relative dates on each use across month, year and leap-day boundaries', () => {
    const value = preset();
    expect(resolveOrderFilters(value.filters, value.relative, '2026-12-31')).toMatchObject({ deliveryFrom: '2027-01-01', deliveryTo: '2027-01-01', unit: 'Bags' });
    expect(resolveOrderFilters(value.filters, { from: 1, to: 3 }, '2028-02-28')).toMatchObject({ deliveryFrom: '2028-02-29', deliveryTo: '2028-03-02' });
    expect(resolveOrderFilters(value.filters, { from: -1, to: 0 }, '2027-01-01')).toMatchObject({ deliveryFrom: '2026-12-31', deliveryTo: '2027-01-01' });
    expect(value.filters.deliveryFrom).toBe('');
  });
  it('keeps exact dates and complete filter criteria through a storage round trip', () => {
    const value = preset({ relative: null, search: 'FICTIONAL', filters: { ...EMPTY_ORDER_FILTERS, deliveryFrom: '2026-12-04', deliveryTo: '2026-12-05', unit: 'MT', importId: 'fictional-batch', deliveryStatus: 'pending' } });
    expect(parse([value])).toEqual([value]);
    expect(resolveOrderFilters(value.filters, null, '2027-01-01')).toEqual(value.filters);
  });
  it('does not silently overwrite another named filter and allows explicit rename/update', () => {
    const one = preset();
    expect(() => writeOrderFilterPreset([one], preset({ id: 'two', name: ' tomorrow bags ' }))).toThrow(/already uses/);
    expect(writeOrderFilterPreset([one], preset({ name: 'Next three days', relative: { from: 1, to: 3 } }))).toHaveLength(1);
    expect(writeOrderFilterPreset([one], preset({ name: 'Next three days' }))[0].name).toBe('Next three days');
  });
  it('rejects corrupt, oversized, invalid date, unsupported or out-of-range preferences', () => {
    for (const raw of [null, 'broken', JSON.stringify({ version: 2, presets: [preset()] }), ' '.repeat(100_001)]) expect(parseOrderFilterPresets(raw)).toEqual([]);
    for (const relative of [{ from: 4, to: 1 }, { from: -366, to: 1 }, { from: 1, to: 366 }, { from: 1.5, to: 2 }, { from: null, to: 2 }]) expect(parse([{ ...preset(), relative }])).toEqual([]);
    expect(parse([preset({ filters: { ...EMPTY_ORDER_FILTERS, deliveryFrom: '2026-02-30' } })])).toEqual([]);
    expect(parse([{ ...preset(), view: 'unknown' }])).toEqual([]);
    expect(parse([{ ...preset(), filters: { ...EMPTY_ORDER_FILTERS, unit: 'kg' } }])).toEqual([]);
    expect(parse([preset(), preset({ id: 'two', name: 'TOMORROW BAGS' })])).toHaveLength(1);
    const full = Array.from({ length: MAX_ORDER_FILTER_PRESETS }, (_, index) => preset({ id: String(index), name: 'Filter ' + index }));
    expect(() => writeOrderFilterPreset(full, preset({ id: 'extra', name: 'extra' }))).toThrow(/up to 20/);
  });
});
