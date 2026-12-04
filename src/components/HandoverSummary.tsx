import { ArrowUpRight, ClipboardList } from 'lucide-react';
import { useHandover } from '../lib/useHandover';
import { useWorkspace } from '../lib/workspace';

export function HandoverSummary() {
  const { navigate, storageMode } = useWorkspace();
  const { data, error, reload } = useHandover(new URLSearchParams({ status: 'open', page: '1' }));
  if (storageMode !== 'database') return null;
  return <section className="handover-overview" aria-label="Shift handover summary">
    <ClipboardList size={19}/><div><strong>Shift handover{data ? ` · ${data.total} open` : ''}</strong><p>{error ? 'Handover notes could not refresh.' : data ? data.total ? data.notes.slice(0, 2).map(note => `${note.lineId ?? 'All PMs'}: ${note.note}`).join(' / ') : 'No open handover items.' : 'Checking open handover items…'}</p></div>
    {error ? <button className="text-link" onClick={reload}>Retry notes</button> : <button className="text-link" onClick={() => navigate('handover')}>View handover<ArrowUpRight size={15}/></button>}
  </section>;
}
