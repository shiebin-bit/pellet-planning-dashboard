import { liveEstimate, delayedQueue } from '../domain/linePace';
import type { ScheduledJob } from '../domain/types';
import type { JobProductionProgress } from '../domain/productionProgress';
import { durationLabel, fullDateTime, numberLabel } from '../lib/format';
import { useLiveProduction } from '../lib/liveProduction';
import './LiveProduction.css';

export function receiptProgressLabel(progress: JobProductionProgress) {
  const digits = progress.unit === 'Bags' ? 0 : 3;
  return `${numberLabel(progress.actualTotal ?? 0, digits)} / ${numberLabel(progress.plannedTotal, digits)} ${progress.unit}`;
}

export function LiveProduction({ jobId, compact = false, queue }: { jobId: string; compact?: boolean; queue?: ScheduledJob[] }) {
  const { jobs, stale, loading, error, retry, now } = useLiveProduction();
  const progress = jobs.get(jobId);
  if (!progress || progress.actualTotal === null) {
    if (compact) return null;
    return <div className="live-production-note">{loading ? 'Loading production progress…' : error || 'Stock receipt progress is unavailable for this production.'}{error && <button type="button" className="text-link" onClick={retry}>Retry progress</button>}</div>;
  }
  const ratio = progress.plannedTotal > 0 ? Math.max(0, Math.min(1, progress.actualTotal / progress.plannedTotal)) : 0;
  const estimate = liveEstimate(progress,now,stale);
  const impact = queue && estimate?.status === 'late' ? delayedQueue(Date.parse(estimate.estimatedCompletionAt),queue) : null;
  const unavailable = progress.estimateUnavailableReason === 'paused' ? 'Paused · estimate resumes after production continues.'
    : progress.estimateUnavailableReason === 'target-reached' ? 'Planned quantity received. Confirm Done when production finishes.'
    : progress.estimateUnavailableReason === 'not-running' ? ''
    : progress.estimateUnavailableReason === 'stale-sample' ? 'A recent output record is needed to estimate the finish.'
    : 'More current-time output records are needed to estimate the finish.';
  const Container = compact ? 'span' : 'div';
  return <Container className={`live-production${compact ? ' compact' : ''}${stale ? ' is-stale' : ''}`}>
    <span className="live-production-total"><strong>{receiptProgressLabel(progress)}</strong><span>received{stale ? ' · last known' : ''}</span></span>
    <span className="live-production-meter" role="progressbar" aria-label="Production received" aria-valuemin={0} aria-valuemax={Math.max(1, progress.plannedTotal)} aria-valuenow={Math.min(progress.actualTotal, Math.max(1, progress.plannedTotal))} aria-valuetext={`${receiptProgressLabel(progress)} received${stale ? ', last known' : ''}`}><i style={{ width: `${ratio * 100}%` }}/></span>
    {queue && <span className={'pace-label '+(estimate?.status??'unknown')}>
      {estimate ? estimate.status==='on-plan' ? 'On track' : Math.round(Math.abs(estimate.deltaMinutes))+' min '+(estimate.status==='late'?'behind':'ahead')
        : stale ? 'Estimate unavailable' : progress.paused ? 'Paused' : progress.estimateUnavailableReason==='target-reached' ? 'Target reached' : 'Insufficient data'}
    </span>}
    {impact && <small>{impact.batches ? impact.batches+' later '+(impact.batches===1?'batch':'batches')+' · '+impact.orders+' linked '+(impact.orders===1?'order':'orders')+' may start late' : 'No later batches at risk on this board'}</small>}
    {estimate && <span className="live-production-estimate">Estimated finish <strong>{fullDateTime(estimate.estimatedCompletionAt)}</strong>{!queue&&<small>{estimate.status === 'on-plan' ? 'Close to planned finish' : `${durationLabel(Math.abs(estimate.deltaMinutes))} ${estimate.status === 'late' ? 'later' : 'earlier'} than plan`}</small>}</span>}
    {!compact && <>{stale ? <p className="live-production-note">{error} <button type="button" className="text-link" onClick={retry}>Retry progress</button></p> : estimate ? <p className="live-production-note">Estimate from {estimate.sampleCount} recorded output samples. Recorded pauses are excluded; future stops may change the finish.</p> : unavailable && <p className="live-production-note">{unavailable}</p>}</>}
  </Container>;
}
