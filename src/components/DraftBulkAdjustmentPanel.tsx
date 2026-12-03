import { useEffect, useState } from 'react';
import type { InventoryDraftJob, InventoryDraftPreview } from '../domain/inventoryTypes';
import { previewBulkDraftAdjustment } from '../domain/draftBulkAdjustment';
import { LINE_IDS, type AppState, type LineId } from '../domain/types';
import { fullDateTime, dateLabel } from '../lib/format';

interface Props {
  state: AppState;
  preview: InventoryDraftPreview;
  jobs: InventoryDraftJob[];
  selectedIds: ReadonlySet<string>;
  fromDate: string;
  toDate: string;
  disabled: boolean;
  onApply: (jobs: InventoryDraftJob[]) => void;
  onCancel: () => void;
}

function datesBetween(fromDate: string, toDate: string): string[] {
  const values: string[] = [];
  let cursor = Date.parse(`${fromDate}T12:00:00Z`);
  const end = Date.parse(`${toDate}T12:00:00Z`);
  while (cursor <= end && values.length < 370) {
    values.push(new Date(cursor).toISOString().slice(0, 10));
    cursor += 86_400_000;
  }
  return values;
}

export function DraftBulkAdjustmentPanel({ state, preview, jobs, selectedIds, fromDate, toDate, disabled, onApply, onCancel }: Props) {
  const [targetLine, setTargetLine] = useState<LineId | ''>('');
  const [targetDate, setTargetDate] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const selectionKey = [...selectedIds].sort().join('\0');
  useEffect(() => setShowPreview(false), [selectionKey, jobs, state, preview, disabled]);
  const result = showPreview ? previewBulkDraftAdjustment({
    state,
    preview,
    jobs,
    selectedIds,
    target: { lineId: targetLine || null, date: targetDate || null },
    fromDate,
    toDate,
    nowIso: new Date().toISOString(),
  }) : null;
  const dates = datesBetween(fromDate, toDate);

  return <section className="draft-bulk-panel" aria-label="Bulk adjustment preview" data-testid="draft-bulk-preview">
    <div className="draft-bulk-header"><div><h4>Bulk adjust selected</h4><p className="data-note">Preview the complete draft before changing any cards. The adjustment is all-or-nothing.</p></div><button type="button" className="text-link" disabled={disabled} onClick={onCancel}>Close bulk adjustment</button></div>
    <div className="draft-bulk-controls">
      <label className="field">Target PM<select aria-label="Target PM" id="draft-bulk-line" data-testid="draft-bulk-line" value={targetLine} disabled={disabled} onChange={event => { setTargetLine(event.target.value as LineId | ''); setShowPreview(false); }}><option value="">Keep unchanged</option>{LINE_IDS.map(line => <option key={line}>{line}</option>)}</select></label>
      <label className="field">Target date<select aria-label="Target date" id="draft-bulk-date" data-testid="draft-bulk-date" value={targetDate} disabled={disabled} onChange={event => { setTargetDate(event.target.value); setShowPreview(false); }}><option value="">Keep unchanged</option>{dates.map(date => <option key={date} value={date}>{dateLabel(date, true)}</option>)}</select></label>
      <button type="button" className="button secondary" disabled={disabled || selectedIds.size === 0} onClick={() => setShowPreview(true)}>Preview changes</button>
    </div>
    {result && <div className="draft-bulk-result" role="status">
      <h4>Selected cards</h4>
      <div className="table-scroll"><table><thead><tr><th>CARD</th><th>BEFORE DATE / PM</th><th>BEFORE FINISH</th><th>AFTER DATE / PM</th><th>AFTER FINISH</th></tr></thead><tbody>{result.changes.map(change => <tr key={change.draftId}><td>{jobs.find(job => job.draftId === change.draftId)?.orderNo || change.draftId}</td><td>{dateLabel(change.before.date, true)} · {change.before.lineId}</td><td>{fullDateTime(change.before.plannedEnd)}</td><td>{dateLabel(change.after.date, true)} · {change.after.lineId}</td><td>{fullDateTime(change.after.plannedEnd)}</td></tr>)}</tbody></table></div>
      {result.affectedUnselected.length > 0 && <><h4>Affected unselected cards</h4><ul>{result.affectedUnselected.map(job => <li key={job.id}>{job.label} · {dateLabel(job.date, true)} · {job.lineId} · finishes {fullDateTime(job.plannedEnd)}</li>)}</ul></>}
      {result.utilization.length > 0 && <><h4>Affected capacity</h4><div className="draft-line-stats">{result.utilization.map(row => <span key={`${dateLabel(row.date, true)}-${row.lineId}`}>{dateLabel(row.date, true)} · {row.lineId} <strong>{row.available > 0 ? Math.round(row.hours / row.available * 100) : 0}%</strong></span>)}</div></>}
      {result.warnings.length > 0 && <div className="notice warning"><strong>Warnings</strong><ul>{result.warnings.map(message => <li key={message}>{message}</li>)}</ul></div>}
      {result.blockers.length > 0 && <div className="notice warning" role="alert"><strong>This group cannot be applied</strong><ul>{result.blockers.map((blocker, index) => <li key={`${blocker.draftId}-${index}`}>{blocker.draftId ? `${jobs.find(job => job.draftId === blocker.draftId)?.orderNo || blocker.draftId}: ` : ''}{blocker.message}</li>)}</ul><p>No cards were changed.</p></div>}
      <div className="draft-bulk-actions"><button type="button" className="button primary" disabled={disabled || !result.canApply} onClick={() => result.canApply && onApply(result.candidateJobs)}>Apply to draft</button></div>
    </div>}
  </section>;
}

