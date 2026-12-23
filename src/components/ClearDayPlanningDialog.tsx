import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Trash2, X } from 'lucide-react';
import { dateLabel } from '../lib/format';
import { useWorkspace } from '../lib/workspace';
import { useModal } from './useModal';
import './ProductionEditor.css';
import './ClearDayPlanningDialog.css';

export function ClearDayPlanningDialog({ date, onClose }: { date: string; onClose: () => void }) {
  const { state, revision, commit, mutationLocked, hasConflict, resolveConflict, storageWarning, refresh, toast, confirmedRetry } = useWorkspace();
  const pending = state.jobs.filter(job => job.date === date && job.status === 'pending' && !job.positionLocked);
  const snapshot = `${revision}:${pending.map(job => `${job.id}:${job.updatedAt}`).join('|')}`;
  const [confirmedSnapshot, setConfirmedSnapshot] = useState<string | null>(null);
  const initialToast = useRef(toast);
  const retryAtMount = useRef(confirmedRetry?.nonce ?? 0);
  const confirmed = confirmedSnapshot === snapshot;
  const close = () => { if (!mutationLocked) onClose(); };
  const modal = useModal(close, true);

  useEffect(() => {
    if (confirmedRetry && confirmedRetry.nonce > retryAtMount.current && confirmedRetry.type === 'job.clearPendingDay') onClose();
  }, [confirmedRetry?.nonce]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!confirmed || !pending.length || mutationLocked || hasConflict) return;
    if (await commit({ type: 'job.clearPendingDay', date }, `Not-started planning cleared for ${dateLabel(date)}. Orders and stock retained.`)) onClose();
  }

  return createPortal(<div className="editor-layer">
    <button type="button" className="editor-scrim" tabIndex={-1} disabled={mutationLocked} onClick={close} aria-label="Dismiss planning deletion"/>
    <section ref={modal} className="production-editor clear-day-dialog" role="dialog" aria-modal="true" aria-labelledby="clear-day-title" tabIndex={-1}>
      <header className="editor-header"><div><h2 id="clear-day-title">Delete day's planning?</h2><p>{dateLabel(date)} · All four PMs</p></div><button type="button" className="icon-button" disabled={mutationLocked} onClick={close} aria-label="Close planning deletion"><X size={20}/></button></header>
      <form onSubmit={submit}>
        <div className="editor-body">
          <p className="clear-day-count"><strong>{pending.length}</strong> not-started {pending.length === 1 ? 'card' : 'cards'} on this planning date</p>
          <p>Remove these cards from the board so their orders can be planned again. Cards are kept as cancelled records in History.</p>
          <ul className="clear-day-kept"><li>Position locks are kept.</li><li>Started, completed and production-recorded cards are kept.</li><li>Orders, stock and other planning dates are kept.</li></ul>
          <p className="field-help">The planning date is the card's assigned date, even if its shift continues after midnight. This action cannot be undone with the board's Undo button.</p>
          {hasConflict && <div className="notice warning" role="alert">The workspace changed. Reload and check the cards again before deleting.<button type="button" className="text-link" disabled={mutationLocked} onClick={resolveConflict}>Reload latest workspace</button></div>}
          {storageWarning && <div className="notice warning" role="alert">{storageWarning} <button type="button" className="text-link" onClick={() => void refresh()}>Retry connection</button></div>}
          {toast && toast !== initialToast.current && toast.error && <p className="data-error" role="alert">{toast.message}</p>}
          <label className="clear-day-confirm"><input type="checkbox" checked={confirmed} disabled={mutationLocked || hasConflict || !pending.length} onChange={event => setConfirmedSnapshot(event.target.checked ? snapshot : null)}/><span>Delete the eligible not-started cards for {dateLabel(date)}.</span></label>
        </div>
        <footer className="editor-footer"><button type="button" className="button secondary" disabled={mutationLocked} onClick={close}>Keep planning</button><button type="submit" className="button danger" disabled={mutationLocked || hasConflict || !confirmed || !pending.length}><Trash2 size={16}/>{mutationLocked ? 'Deleting…' : 'Delete not-started planning'}</button></footer>
      </form>
    </section>
  </div>, document.body);
}
