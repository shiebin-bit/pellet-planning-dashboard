import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ClipboardList, Maximize, Minimize, RefreshCw, WifiOff } from 'lucide-react';
import { wallboardLine } from '../domain/wallboard';
import { isJobPaused } from '../domain/production-results';
import { useWorkspace } from '../lib/workspace';
import { useLiveProduction } from '../lib/liveProduction';
import { useHandover } from '../lib/useHandover';
import { dateLabel, fullDateTime, localDate, numberLabel, timeLabel } from '../lib/format';
import { productLabel } from '../lib/productLabel';
import { StatusBadge } from '../components/Shared';
import { LiveProduction } from '../components/LiveProduction';
import logo from '../assets/ffm-logo.jpg';
import './Wallboard.css';

export function WallboardPage() {
  const { state, board, date, setDate, navigate, refresh, lastSyncedAt, storageWarning, storageMode } = useWorkspace();
  const { now } = useLiveProduction();
  const today = localDate(new Date(now));
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement);
  const [fullscreenError, setFullscreenError] = useState('');
  const enteredFullscreen = useRef(false);
  const handover = useHandover(new URLSearchParams({ status: 'open', page: '1' }));
  useEffect(() => { if (date !== today) setDate(today); }, [date, today, setDate]);
  useEffect(() => {
    const changed = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', changed);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      if (enteredFullscreen.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);
  const toggleFullscreen = async () => {
    setFullscreenError('');
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else { await document.documentElement.requestFullscreen(); enteredFullscreen.current = true; }
    } catch { setFullscreenError('Full screen is unavailable. You can continue in this display view.'); }
  };
  const disconnected = storageMode !== 'database' || !!storageWarning || lastSyncedAt === null || Date.now() - lastSyncedAt > 45_000;
  return <main className="plant-wallboard" aria-label="Plant wallboard">
    <header className="wallboard-header">
      <div className="wallboard-site"><img src={logo} alt="FFM"/><div><h1>{state.settings.siteName}</h1><span>Plant display · Read only</span></div></div>
      <div className="wallboard-clock"><strong>{timeLabel(now)}</strong><span>{dateLabel(today, true)} · MYT</span></div>
      <div className="wallboard-actions"><button className="button secondary" onClick={() => navigate('planning')}><ArrowLeft size={17}/>Back to board</button><button className="button secondary" onClick={() => void toggleFullscreen()}>{fullscreen ? <Minimize size={17}/> : <Maximize size={17}/>}<span>{fullscreen ? 'Exit full screen' : 'Full screen'}</span></button></div>
    </header>
    <div className={'wallboard-sync' + (disconnected ? ' disconnected' : '')} role={disconnected ? 'alert' : 'status'}>
      <span>{disconnected ? <WifiOff size={17}/> : <RefreshCw size={15}/>}<strong>{disconnected ? 'Connection needs attention · last known data' : 'Connected · refreshes every 15 seconds'}</strong></span>
      <span>Last connected: {lastSyncedAt ? fullDateTime(lastSyncedAt) : 'Not confirmed'}</span>
      {disconnected && <button className="text-link" onClick={() => void refresh()}>Retry connection</button>}
    </div>
    {fullscreenError && <p className="notice warning" role="alert">{fullscreenError}</p>}
    <div className="wallboard-lines">
      {board.lines.map(line => {
        const { current, activeCount, upcoming } = wallboardLine(line, state.jobs);
        const status = current?.issue ? 'issue' : current && isJobPaused(current) ? 'paused' : current ? 'running' : 'idle';
        return <section className={'wallboard-line ' + status} key={line.lineId} aria-label={line.lineId + ' production'}>
          <header><h2>{line.lineId}</h2>{current ? <StatusBadge status={current.status} issue={!!current.issue} paused={isJobPaused(current)}/> : <span className="wallboard-idle">No run started</span>}</header>
          <div className="wallboard-current">
            <span className="wallboard-label">Current production</span>
            {current ? <><h3>{productLabel(current)}</h3><p className="wallboard-product">{current.description}</p><p className="wallboard-quantity">{numberLabel(current.quantityMt, 1)} MT <span>{current.mode === 'bags' ? 'Bags' : 'Bulk'}</span></p><small>Started {fullDateTime(current.actualStart)}{current.date !== today ? ' · carried from ' + dateLabel(current.date, true) : ''}</small>
              {current.inventoryItemId ? <LiveProduction jobId={current.id}/> : <p className="wallboard-note">{current.actualQuantityMt != null ? `${numberLabel(current.actualQuantityMt, 3)} MT recorded on this card.` : 'Actual output has not been recorded on this card.'}</p>}
              {current.issue && <p className="wallboard-problem"><strong>Issue</strong> {current.issue.reason}</p>}
              {isJobPaused(current) && <p className="wallboard-problem"><strong>Paused</strong> {current.pauseIntervals?.find(pause => !pause.resumedAt)?.reason}</p>}
              {activeCount > 1 && <p className="wallboard-problem">{activeCount} cards marked running on this PM. Review the planning board.</p>}
            </> : <><h3 className="wallboard-waiting">Ready for next run</h3><p className="wallboard-product">Planned times do not start a production automatically.</p></>}
          </div>
          <div className="wallboard-next"><h3>Next scheduled <span>{upcoming.length} pending</span></h3>{upcoming.slice(0, 2).map(job => <div key={job.id} className="wallboard-next-row"><strong>{productLabel(job)}</strong><span>{numberLabel(job.quantityMt, 1)} MT · {job.mode === 'bags' ? 'Bags' : 'Bulk'}</span><small>{job.plannedStart === null ? 'Needs quantity / schedule' : fullDateTime(job.plannedStart)}{job.issue ? ' · Issue' : ''}</small></div>)}{!upcoming.length && <p>No pending work in today's plan.</p>}{upcoming.length > 2 && <p>+{upcoming.length - 2} more on the planning board</p>}</div>
          <footer>Planned utilisation <strong>{line.utilisation === null ? '—' : numberLabel(line.utilisation * 100, 0) + '%'}</strong></footer>
        </section>;
      })}
    </div>
    <section className="wallboard-handover" aria-label="Open handover notes">
      <header><h2><ClipboardList size={20}/>Open handover {handover.data && <span>{handover.data.total}</span>}</h2><button className="text-link" onClick={() => navigate('handover')}>View all handover notes</button></header>
      {handover.error && <p className="data-error" role="alert">Handover could not refresh. {handover.data ? 'Notes below are last known.' : ''} <button className="text-link" onClick={handover.reload}>Retry notes</button></p>}
      {!handover.data && !handover.error && <p role="status">{storageMode === 'database' ? 'Loading handover…' : 'Handover notes require the PostgreSQL workspace.'}</p>}
      {handover.data && <div className="wallboard-note-strip">{handover.data.notes.slice(0, 3).map(note => <article key={note.id}><strong>{note.lineId ?? 'All PMs'} · {note.category === 'machine' ? 'Machine issue' : note.category === 'unfinished' ? 'Unfinished work' : 'Reminder'}</strong><p>{note.note}</p><small>{dateLabel(note.shiftDate, true)} · {note.createdByUsername}</small></article>)}{!handover.data.total && <p>No open handover notes.</p>}</div>}
      {handover.data && handover.data.total > 3 && <p className="wallboard-note">Showing 3 of {handover.data.total} open notes. Open handover to review the rest.</p>}
    </section>
    <footer className="wallboard-footnote">Status and output follow staff entries. This display is not a live machine sensor feed. Use a Viewer account for a shared screen.</footer>
  </main>;
}
