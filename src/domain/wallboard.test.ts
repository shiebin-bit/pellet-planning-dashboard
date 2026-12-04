import { describe, expect, it } from 'vitest';
import { wallboardLine } from './wallboard';
import { createSampleState } from './sample';
import { getBoard } from './engine';

describe('wallboard actual and planned work', () => {
  it('does not call a planned task running and omits completed/cancelled next work', () => {
    const state = createSampleState('2026-12-04');
    const line = getBoard(state, '2026-12-04').lines[0];
    const template = line.jobs[0];
    const jobs = [
      { ...template, id: 'later', status: 'pending' as const, plannedStart: 200 },
      { ...template, id: 'done', status: 'completed' as const, plannedStart: 0 },
      { ...template, id: 'cancelled', status: 'cancelled' as const, plannedStart: 0 },
      { ...template, id: 'first', status: 'pending' as const, plannedStart: 100 },
    ];
    const result = wallboardLine({ ...line, jobs }, jobs);
    expect(result.current).toBeNull();
    expect(result.upcoming.map(job => job.id)).toEqual(['first', 'later']);
  });
  it('shows a still-running prior-day task, including multiple actual runs', () => {
    const state = createSampleState('2026-12-04');
    const line = getBoard(state, '2026-12-04').lines[0];
    const running = state.jobs.slice(0, 2).map((job, index) => ({ ...job, id: `older-${index}`, lineId: line.lineId, date: '2026-12-03', status: 'running' as const, actualStart: `2026-12-03T0${index}:00:00Z` }));
    const result = wallboardLine(line, running);
    expect(result.current?.id).toBe('older-0');
    expect(result.activeCount).toBe(2);
  });
});
