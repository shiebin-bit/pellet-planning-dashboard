// Real authentication for legacy business API tests. No server-side test bypass.
import type pg from 'pg';
import { AuthStore } from '../server/auth';

const token = 'fictional-integration-first-admin-ticket';
const credentials = { username: 'integration-admin', password: 'Fictional-integration-only-42' };
const originalFetch = globalThis.fetch;
const sessions = new Map<string, Promise<string>>();

export function createTestAuth(pool: pg.Pool) { return new AuthStore(pool, token); }

export async function cookieFor(origin: string) {
  let response = await originalFetch(origin + '/api/auth/login', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(credentials),
  });
  if (response.status === 401) response = await originalFetch(origin + '/api/auth/setup', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...credentials, displayName: 'Fictional test admin', token }),
  });
  if (!response.ok) throw new Error(`Test administrator login failed (${response.status}).`);
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('Test administrator session cookie missing.');
  return cookie;
}

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (!process.env.TEST_DATABASE_URL || !['localhost', '127.0.0.1'].includes(url.hostname) || !url.port || url.port === '8080' || url.pathname.startsWith('/api/auth/')) return originalFetch(input, init);
  let pending = sessions.get(url.origin);
  if (!pending) { pending = cookieFor(url.origin); sessions.set(url.origin, pending); }
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  if (!headers.has('Cookie')) headers.set('Cookie', await pending);
  return originalFetch(input, { ...init, headers });
};
