import type { Job, LineSchedule } from './types';

/** Actual status determines the current run, never a planned clock position. */
export function wallboardLine(line: LineSchedule, jobs: Job[]) {
  const active = jobs.filter(job => job.lineId === line.lineId && job.status === 'running')
    .sort((a, b) => (a.actualStart ?? a.createdAt).localeCompare(b.actualStart ?? b.createdAt));
  const upcoming = line.jobs.filter(job => job.status === 'pending')
    .sort((a, b) => (a.plannedStart ?? Infinity) - (b.plannedStart ?? Infinity) || a.sequence - b.sequence);
  return { current: active[0] ?? null, activeCount: active.length, upcoming };
}
