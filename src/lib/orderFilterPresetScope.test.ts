import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOrderFilterPresetId, isOrderFilterPresetStorageKey, orderFilterPresetStorageKey, preserveOrderFilterPresetKey } from './orderFilterPresetScope';

const USER = '5BEE2BAA-8DF7-4C68-9492-6BE0B550A85B';

describe('account-scoped order filter storage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('accepts only complete auth UUIDs and canonicalizes account keys', () => {
    const key = orderFilterPresetStorageKey(` ${USER} `);
    expect(key).toBe('millplan.order-filter-presets.v1.5bee2baa-8df7-4c68-9492-6be0b550a85b');
    expect(isOrderFilterPresetStorageKey(key!)).toBe(true);
    for (const invalid of ['', 'viewer', '5bee2baa-8df7-4c68-9492', `${USER}.extra`]) expect(orderFilterPresetStorageKey(invalid)).toBeNull();
    expect(isOrderFilterPresetStorageKey('millplan.order-filter-presets.v1')).toBe(false);
    expect(isOrderFilterPresetStorageKey('millplan.order-filter-presets.v1.viewer')).toBe(false);
  });

  it('preserves scoped presets only in localStorage during auth cleanup', () => {
    const key = orderFilterPresetStorageKey(USER)!;
    expect(preserveOrderFilterPresetKey('localStorage', key)).toBe(true);
    expect(preserveOrderFilterPresetKey('sessionStorage', key)).toBe(false);
    expect(preserveOrderFilterPresetKey('localStorage', 'millplan.planning-draft.v1')).toBe(false);
    expect(preserveOrderFilterPresetKey('localStorage', 'millplan.order-filter-presets.v1')).toBe(false);
  });

  it('uses randomUUID when available and a valid v4 fallback on plain HTTP', () => {
    const expected = '00000000-0000-4000-8000-000000000001';
    vi.stubGlobal('crypto', { randomUUID: () => expected, getRandomValues: vi.fn() });
    expect(createOrderFilterPresetId()).toBe(expected);

    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => { bytes.fill(0xab); return bytes; } });
    const fallback = createOrderFilterPresetId();
    expect(fallback).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(fallback).toBe('abababab-abab-4bab-abab-abababababab');
  });
});
