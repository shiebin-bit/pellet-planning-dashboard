import { useEffect, useState } from 'react';
import type { HandoverListResponse } from '../domain/handover';
import { dataRequest } from './dataApi';
import { useWorkspace } from './workspace';

export function useHandover(query: URLSearchParams) {
  const { revision, storageMode } = useWorkspace();
  const key = query.toString();
  const [snapshot, setSnapshot] = useState<{ key: string; data: HandoverListResponse } | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (storageMode !== 'database') { setLoading(false); return; }
    let active = true, inFlight = false;
    const load = async () => {
      if (!active || inFlight || document.visibilityState === 'hidden') return;
      inFlight = true; setLoading(true);
      try {
        const data = await dataRequest<HandoverListResponse>('/api/handover?' + key);
        if (active) { setSnapshot({ key, data }); setFailure(null); }
      } catch (reason) {
        if (active) setFailure({ key, message: reason instanceof Error ? reason.message : 'Handover notes could not be loaded.' });
      } finally { inFlight = false; if (active) setLoading(false); }
    };
    void load();
    const timer = setInterval(() => void load(), 15_000);
    const visible = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [key, revision, storageMode, attempt]);
  return { data: snapshot?.key === key ? snapshot.data : null, error: failure?.key === key ? failure.message : '', loading, reload: () => setAttempt(value => value + 1) };
}
