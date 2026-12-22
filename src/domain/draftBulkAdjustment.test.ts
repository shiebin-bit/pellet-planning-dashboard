import { compareMetrics } from './planComparison';
import { describe, expect, it } from 'vitest';
import { createEmptyState } from './defaults';
import { previewBulkDraftAdjustment } from './draftBulkAdjustment';
import type { DraftCarryover } from './dailyPlanning';
import { createJob, getShiftWindow, getWorkingHoursForDate } from './engine';
import type { InventoryDraftJob, InventoryDraftPreview, InventoryPlanningDemandRow } from './inventoryTypes';
import type { AppState, LineId } from './types';

const FROM = '2030-01-10';
const TO = '2030-01-11';
const NOW = '2030-01-09T00:00:00.000Z';

function release(state: AppState, date: string, lineId: LineId): string {
  return new Date(getShiftWindow(getWorkingHoursForDate(state.settings, date, lineId), date).start).toISOString();
}

function row(state: AppState, id: string, patch: Partial<InventoryDraftJob> = {}): InventoryDraftJob {
  const lineId = patch.lineId ?? 'PM3';
  const date = patch.date ?? FROM;
  return {
    draftId: id,
    itemId: `item-${id}`,
    sourceOrderId: null,
    sourceAllocations: [{ sourceOrderId: `source-${id}`, plannedQuantity: .75 }],
    orderNo: `DO-${id}`,
    materialCode: `MAT-${id}`,
    description: 'FS 5220 TEST FEED',
    unit: 'MT',
    bagWeightKg: null,
    productionPurpose: 'mto',
    date,
    lineId,
    quantity: 1,
    notBefore: release(state, date, lineId),
    bin: 'B1',
    remarks: 'Keep me',
    medication: 'MED',
    fmrOmed: 'FMR',
    ...patch,
  };
}

function demand(job: InventoryDraftJob): InventoryPlanningDemandRow {
  const sourceOrderId = job.sourceAllocations?.[0]?.sourceOrderId ?? `source-${job.draftId}`;
  return {
    key: sourceOrderId,
    itemId: job.itemId,
    materialCode: job.materialCode,
    description: job.description,
    unit: job.unit,
    bagWeightKg: job.bagWeightKg,
    strategy: 'mto',
    purpose: 'mto',
    sourceOrderId,
    orderNo: job.orderNo,
    dueDate: FROM,
    notBefore: job.notBefore,
    sourceAllocationQuantity: job.sourceAllocations?.[0]?.plannedQuantity,
    quantity: job.quantity,
    medication: job.medication,
    fmrOmed: job.fmrOmed,
  };
}

function preview(jobs: InventoryDraftJob[], carryovers: DraftCarryover[] = []): InventoryDraftPreview {
  return {
    revision: 1,
    generatedAt: NOW,
    request: { fromDate: FROM, toDate: TO },
    demand: jobs.map(demand),
    jobs,
    backlog: [],
    utilization: [FROM, TO].flatMap(date => (['PM1', 'PM2', 'PM3', 'PM4'] as LineId[]).map(lineId => ({ date, lineId, hours: 0, availableHours: 12 }))),
    late: [],
    carryovers,
    carryoverBacklog: [],
  };
}

it('counts distinct late orders separately from incomplete demand and excludes replenishment', () => {
  const state=createEmptyState();
  const a=row(state,'a');
  const b=row(state,'b',{sourceAllocations:a.sourceAllocations});
  const plan=preview([a,b]);
  plan.demand.forEach(d=>d.dueDate='2030-01-09');
  const original=JSON.stringify(state);
  expect(compareMetrics(state,plan,[])).toMatchObject({late:1,unplanned:0,invalid:false});
  plan.backlog=[plan.demand[0],{...plan.demand[0],sourceOrderId:null,purpose:'mts'}];
  expect(compareMetrics(state,plan,[])).toMatchObject({late:0,unplanned:1});
  expect(JSON.stringify(state)).toBe(original);
});

function adjust(state: AppState, jobs: InventoryDraftJob[], ids: string[], lineId: LineId | null, date: string | null, carryovers: DraftCarryover[] = []) {
  return previewBulkDraftAdjustment({ state, preview: preview(jobs, carryovers), jobs, selectedIds: new Set(ids), target: { lineId, date }, fromDate: FROM, toDate: TO, nowIso: NOW });
}

function fixedJob(state: AppState, quantityMt: number, lineId: LineId = 'PM4', date = TO): AppState {
  return createJob(state, { date, lineId, orderNo: 'CONFIRMED', productCode: 'FIXED', description: 'Confirmed plan', bin: '', mode: 'bulk', bagCount: null, quantityMt, remarks: '', notBefore: release(state, date, lineId) });
}

describe('atomic draft bulk adjustment', () => {
  it('moves PM and date while preserving identity, quantity, allocations, extras and the input objects', () => {
    const state = createEmptyState();
    state.settings.rates = { PM1: 10, PM2: 10, PM3: 10, PM4: 10 };
    const jobs = [row(state, 'a'), row(state, 'b')];
    const stateBefore = structuredClone(state), jobsBefore = structuredClone(jobs), draftBefore = structuredClone(preview(jobs));
    const result = previewBulkDraftAdjustment({ state, preview: draftBefore, jobs, selectedIds: new Set(['a', 'b']), target: { lineId: 'PM2', date: TO }, fromDate: FROM, toDate: TO, nowIso: NOW });

    expect(result.canApply).toBe(true);
    expect(result.candidateJobs.map(job => [job.draftId, job.date, job.lineId])).toEqual([['a', TO, 'PM2'], ['b', TO, 'PM2']]);
    expect(result.candidateJobs.map(job => ({ quantity: job.quantity, allocations: job.sourceAllocations, extra: job.quantity - (job.sourceAllocations?.reduce((sum, allocation) => sum + allocation.plannedQuantity, 0) ?? 0) })))
      .toEqual(jobsBefore.map(job => ({ quantity: job.quantity, allocations: job.sourceAllocations, extra: job.quantity - (job.sourceAllocations?.reduce((sum, allocation) => sum + allocation.plannedQuantity, 0) ?? 0) })));
    expect(result.candidateJobs.map(job => job.draftId)).toEqual(jobs.map(job => job.draftId));
    expect(state).toEqual(stateBefore);
    expect(jobs).toEqual(jobsBefore);
    expect(draftBefore.jobs).toEqual(jobsBefore);
  });

  it('rejects the whole selected group when one selected card overflows', () => {
    let state = createEmptyState();
    state.settings.rates = { PM1: 10, PM2: 10, PM3: 10, PM4: 10 };
    state = fixedJob(state, 119);
    const jobs = [row(state, 'first', { date: FROM, lineId: 'PM3' }), row(state, 'second', { date: FROM, lineId: 'PM3' })];
    const before = structuredClone(jobs);
    const result = adjust(state, jobs, ['first', 'second'], 'PM4', TO);
    expect(result.canApply).toBe(false);
    expect(result.blockers.some(blocker => blocker.draftId === 'second' && /beyond/i.test(blocker.message))).toBe(true);
    expect(jobs).toEqual(before);
  });

  it('rejects the whole group when an unselected card would overflow', () => {
    const state = createEmptyState();
    state.settings.rates = { PM1: 10, PM2: 10, PM3: 10, PM4: 10 };
    const jobs = [row(state, 'selected', { lineId: 'PM2' }), row(state, 'unselected', { lineId: 'PM4', quantity: 120 })];
    const result = adjust(state, jobs, ['selected'], 'PM4', null);
    expect(result.canApply).toBe(false);
    expect(result.blockers.some(blocker => blocker.draftId === 'unselected' && /beyond/i.test(blocker.message))).toBe(true);
  });

  it('rejects the whole group when an unselected card has an invalid quantity or allocation', () => {
    const state = createEmptyState();
    const jobs = [row(state, 'selected', { lineId: 'PM2' }), row(state, 'unselected', { unit: 'Bags', bagWeightKg: 50, quantity: 1.5, sourceAllocations: [{ sourceOrderId: 'source-unselected', plannedQuantity: 2 }] })];
    const result = adjust(state, jobs, ['selected'], 'PM4', null);
    expect(result.canApply).toBe(false);
    expect(result.blockers.filter(blocker => blocker.draftId === 'unselected').map(blocker => blocker.message)).toEqual(expect.arrayContaining([
      expect.stringMatching(/whole number/i),
      expect.stringMatching(/cannot exceed/i),
    ]));
  });

  it('checks carryover capacity as part of the complete draft', () => {
    let state = createEmptyState();
    state.settings.rates = { PM1: 10, PM2: 10, PM3: 10, PM4: 10 };
    state = fixedJob(state, 121, 'PM1', FROM);
    const original = state.jobs[0];
    const carryover: DraftCarryover = { jobId: original.id, kind: 'reschedule', remainingQuantity: 121, unit: 'MT', priorityDate: FROM, ordinal: 1, originalDate: FROM, originalLineId: 'PM1', date: TO, lineId: 'PM4', notBefore: release(state, TO, 'PM4'), segments: [] };
    const jobs = [row(state, 'selected')];
    const result = adjust(state, jobs, ['selected'], 'PM2', null, [carryover]);
    expect(result.canApply).toBe(false);
    expect(result.blockers.some(blocker => blocker.draftId === original.id && /carryover.*beyond/i.test(blocker.message))).toBe(true);
  });

  it('rejects past and out-of-horizon targets without changing candidates', () => {
    const state = createEmptyState();
    const jobs = [row(state, 'a')];
    const past = previewBulkDraftAdjustment({ state, preview: preview(jobs), jobs, selectedIds: new Set(['a']), target: { lineId: null, date: '2030-01-08' }, fromDate: FROM, toDate: TO, nowIso: NOW });
    const future = previewBulkDraftAdjustment({ state, preview: preview(jobs), jobs, selectedIds: new Set(['a']), target: { lineId: null, date: '2030-01-12' }, fromDate: FROM, toDate: TO, nowIso: NOW });
    expect(past.canApply).toBe(false);
    expect(past.blockers.flatMap(blocker => blocker.message)).toEqual(expect.arrayContaining([expect.stringMatching(/between/i), expect.stringMatching(/past/i)]));
    expect(future.canApply).toBe(false);
    expect(future.blockers.some(blocker => /between/i.test(blocker.message))).toBe(true);
    expect(jobs[0]).toMatchObject({ date: FROM, lineId: 'PM3' });
  });

  it('protects an existing confirmed schedule from a full-draft change', () => {
    let state = createEmptyState();
    state.settings.rates = { PM1: 10, PM2: 10, PM3: 10, PM4: 10 };
    state = fixedJob(state, 10, 'PM1', FROM);
    state = createJob(state, { date: FROM, lineId: 'PM1', orderNo: 'RUNNING', productCode: 'RUN', description: 'Running card', bin: '', mode: 'bulk', bagCount: null, quantityMt: 10, remarks: '', notBefore: release(state, FROM, 'PM1') });
    state.jobs[1].status = 'running';
    const rescheduled = state.jobs[0];
    const carryover: DraftCarryover = { jobId: rescheduled.id, kind: 'reschedule', remainingQuantity: 10, unit: 'MT', priorityDate: FROM, ordinal: 1, originalDate: FROM, originalLineId: 'PM1', date: TO, lineId: 'PM2', notBefore: release(state, TO, 'PM2'), segments: [] };
    const jobs = [row(state, 'selected')];
    const result = adjust(state, jobs, ['selected'], 'PM4', null, [carryover]);
    expect(result.canApply).toBe(false);
    expect(result.blockers).toContainEqual({ draftId: state.jobs[1].id, message: 'The adjustment would change an existing confirmed card.' });
  });

  it('reports non-preferred PM and late-delivery warnings without blocking a valid move', () => {
    const state = createEmptyState();
    state.settings.rates = { PM1: 10, PM2: 10, PM3: 10, PM4: 10 };
    const jobs = [row(state, 'warning', { lineId: 'PM1', quantity: 10 })];
    const result = adjust(state, jobs, ['warning'], 'PM3', TO);
    expect(result.canApply).toBe(true);
    expect(result.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/preferred PM/i), expect.stringMatching(/delivery date/i)]));
  });

  it('warns when a selected move pushes an unselected order past its delivery date', () => {
    const state = createEmptyState();
    state.settings.dayStart = '20:00';
    state.settings.availableHours = 8;
    state.settings.rates = { PM1: 10, PM2: 10, PM3: 10, PM4: 10 };
    const jobs = [
      row(state, 'selected', { lineId: 'PM2', quantity: 20, notBefore: release(state, FROM, 'PM2') }),
      row(state, 'unselected', { lineId: 'PM4', quantity: 30, notBefore: release(state, FROM, 'PM4') }),
    ];
    const result = adjust(state, jobs, ['selected'], 'PM4', null);
    expect(result.canApply).toBe(true);
    expect(result.affectedUnselected.some(job => job.id === 'unselected')).toBe(true);
    expect(result.warnings.some(message => message.includes('DO-unselected') && /delivery date/i.test(message))).toBe(true);
  });

  it('requires a selection and a real date or PM change', () => {
    const state = createEmptyState();
    const jobs = [row(state, 'a')];
    expect(adjust(state, jobs, [], 'PM2', null).canApply).toBe(false);
    const same = adjust(state, jobs, ['a'], 'PM3', null);
    expect(same.canApply).toBe(false);
    expect(same.blockers.some(blocker => /already use/i.test(blocker.message))).toBe(true);
  });
});

