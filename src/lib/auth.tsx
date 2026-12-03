import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AuthSessionResponse, AuthUser } from '../domain/auth';
import { confirmLeave } from './leaveGuard';
import { preserveOrderFilterPresetKey } from './orderFilterPresetScope';

type Phase = 'loading' | 'ready' | 'unavailable';
interface AuthContextValue {
  user: AuthUser | null; canEdit: boolean; phase: Phase; setupRequired: boolean; setupToken: string;
  login: (username: string, password: string) => Promise<void>;
  setup: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>; refreshSession: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
}
const AuthContext = createContext<AuthContextValue | null>(null);

// Electron passes its private first-run ticket in the fragment, never in an HTTP URL.
function captureSetupToken() {
  if (typeof window === 'undefined' || !window.location.hash.startsWith('#setup=')) return '';
  const token = new URLSearchParams(window.location.hash.slice(1)).get('setup') ?? '';
  window.history.replaceState(null, '', window.location.pathname + window.location.search + '#/overview');
  return token;
}
const firstRunTicket = captureSetupToken();
function clearPrivateBrowserState() {
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    try {
      const storage = window[name];
      const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
      for (const key of keys) if (key?.startsWith('millplan.') && !preserveOrderFilterPresetKey(name, key)) storage.removeItem(key);
    } catch { /* Unmounting still discards all rendered business state. */ }
  }
}

export async function authRequest<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(path, { method: body === undefined ? 'GET' : method,
      credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 401 && (!path.startsWith('/api/auth/') || path === '/api/auth/logout')) window.dispatchEvent(new Event('millplan-auth-expired'));
      throw new Error(data.error?.message || 'The account request failed.');
    }
    return data as T;
  } finally { clearTimeout(timer); }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [setupRequired, setSetupRequired] = useState(false);
  const epoch = useRef(0);
  const acceptedUserId = useRef<string | null>(null);
  const accept = useCallback((session: AuthSessionResponse) => {
    if (acceptedUserId.current && acceptedUserId.current !== session.user?.id) clearPrivateBrowserState();
    acceptedUserId.current = session.user?.id ?? null;
    if (session.user) {
      try {
        const owner = localStorage.getItem('millplan.auth.owner');
        if (owner !== session.user.id) clearPrivateBrowserState();
        localStorage.setItem('millplan.auth.owner', session.user.id);
      } catch { /* The session remains server-side. */ }
    }
    setUser(session.user); setSetupRequired(session.setupRequired); setPhase('ready');
  }, []);
  const expire = useCallback(() => { epoch.current++; acceptedUserId.current = null; clearPrivateBrowserState(); setUser(null); setPhase('ready'); }, []);
  const refreshSession = useCallback(async () => {
    const current = epoch.current;
    try {
      const session = await authRequest<AuthSessionResponse>('/api/auth/session');
      if (current !== epoch.current) return;
      if (!session.user) clearPrivateBrowserState();
      accept(session);
    } catch { if (current === epoch.current) { setUser(null); setPhase('unavailable'); } }
  }, [accept]);
  useEffect(() => {
    if (window.location.protocol === 'file:') { setPhase('unavailable'); return; }
    void refreshSession();
    const refresh = () => { void refreshSession(); };
    window.addEventListener('millplan-auth-expired', expire);
    window.addEventListener('millplan-auth-refresh', refresh);
    window.addEventListener('focus', refresh);
    const timer = setInterval(refresh, 30_000);
    return () => { clearInterval(timer); window.removeEventListener('millplan-auth-expired', expire); window.removeEventListener('millplan-auth-refresh', refresh); window.removeEventListener('focus', refresh); };
  }, [expire, refreshSession]);
  const login = async (username: string, password: string) => {
    epoch.current++; accept(await authRequest<AuthSessionResponse>('/api/auth/login', { username, password }));
  };
  const setup = async (username: string, password: string) => {
    epoch.current++; accept(await authRequest<AuthSessionResponse>('/api/auth/setup', { token: firstRunTicket, username, password }));
  };
  const logout = async () => {
    if (!confirmLeave()) return;
    await authRequest('/api/auth/logout', {});
    expire();
    // Notify other tabs without storing a credential or business data.
    try { localStorage.setItem('millplan.auth.logout', String(Date.now())); } catch { /* Cookie checks expire other tabs. */ }
  };
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key === 'millplan.auth.logout' && event.newValue) expire(); };
    window.addEventListener('storage', changed); return () => window.removeEventListener('storage', changed);
  }, [expire]);
  const changePassword = async (currentPassword: string, newPassword: string) => {
    epoch.current++;
    await authRequest('/api/auth/change-password', { currentPassword, newPassword });
    expire();
    try { localStorage.setItem('millplan.auth.logout', String(Date.now())); } catch { /* Other sessions are revoked on the server. */ }
  };
  return <AuthContext.Provider value={{ user, canEdit: user?.role === 'admin' && !user.mustChangePassword, phase, setupRequired, setupToken: firstRunTicket, login, setup, logout, refreshSession, changePassword }}>{children}</AuthContext.Provider>;
}
export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('Authentication provider is missing.');
  return value;
}
