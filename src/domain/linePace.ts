import type { ScheduledJob } from './types';
import type { JobProductionProgress } from './productionProgress';
import { PROGRESS_MAX_SAMPLE_AGE_MINUTES } from './productionProgress';
import { getJobSourceAllocations } from './jobSources';

export function liveEstimate(progress: JobProductionProgress, now:number, stale:boolean) {
  const latest = Math.max(...progress.samples.filter(s=>s.trustworthy).map(s=>Date.parse(s.sampledAt)));
  if (stale || progress.paused || progress.status !== 'running' || now<latest ||
      now-latest>PROGRESS_MAX_SAMPLE_AGE_MINUTES*60000) return null;
  return progress.estimate;
}

// Propagate only the part of a delay that cannot be absorbed by a planned gap.
// Count distinct order lines on the displayed PM queue, including combined batches.
export function delayedQueue(finish:number, upcoming:ScheduledJob[]) {
  const orders=new Set<string>();
  let batches=0;
  for(const job of upcoming) {
    if(job.status!=='pending'||job.plannedStart==null||job.plannedEnd==null)continue;
    const start=job.segments.reduce((min,s)=>Math.min(min,s.start),job.plannedStart);
    const slip=finish-start;
    if(slip<=0)break;
    batches++;
    for(const a of getJobSourceAllocations(job)) orders.add(a.sourceOrderId);
    if(job.sourceOrderId)orders.add(job.sourceOrderId);
    finish=job.plannedEnd+slip;
  }
  return {batches,orders:orders.size};
}
