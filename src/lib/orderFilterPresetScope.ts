const PREFIX = 'millplan.order-filter-presets.v1.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Presets are isolated by the immutable PostgreSQL auth user id. */
export function orderFilterPresetStorageKey(userId: string): string | null {
  const normalized = userId.trim().toLocaleLowerCase('en-US');
  return UUID.test(normalized) ? PREFIX + normalized : null;
}

export function isOrderFilterPresetStorageKey(key: string): boolean {
  return key.startsWith(PREFIX) && UUID.test(key.slice(PREFIX.length));
}

/** Only account-scoped presets survive private browser-state cleanup. */
export function preserveOrderFilterPresetKey(storageName: 'localStorage' | 'sessionStorage', key: string): boolean {
  return storageName === 'localStorage' && isOrderFilterPresetStorageKey(key);
}

/** randomUUID is unavailable on plain LAN HTTP; getRandomValues remains suitable for an opaque local id. */
export function createOrderFilterPresetId(): string {
  const source = globalThis.crypto;
  if (typeof source?.randomUUID === 'function') return source.randomUUID();
  if (!source || typeof source.getRandomValues !== 'function') throw new Error('This browser cannot create a saved filter ID.');
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
