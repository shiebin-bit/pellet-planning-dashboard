import { applyDraftCarryovers } from './carryoverPlanner';
import { draftPlanningFloor } from './draftTiming';
import { getBoard, getScheduledJobs, getShiftWindow, getWorkingHoursForDate } from './engine';
import type { InventoryDraftJob, InventoryDraftPreview } from './inventoryTypes';
import { getLinePreferenceTier } from './linePreferences';
import { LINE_IDS, type AppState, type Job, type LineId, type ScheduledJob } from './types';

export interface DraftScheduleProjection {
  state: AppState;
  byId: Map<string, ScheduledJob>;
  utilization: Array<{ date: string; lineId: LineId; hours: number; available: number }>;
  invalid: boolean;
}

export interface BulkAdjustmentTarget {
  /** Null means keep each selected card's current PM. */
  lineId: LineId | null;
  /** Null means keep each selected card's current date. */
  date: string | null;
}

export interface BulkAdjustmentBlocker {
  draftId: string | null;
  message: string;
}

export interface BulkAdjustmentChange {
  draftId: string;
  before: { date: string; lineId: LineId; plannedEnd: number | null };
  after: { date: string; lineId: LineId; plannedEnd: number | null };
}

export interface BulkAdjustmentAffectedJob {
  id: string;
  label: string;
  date: string;
  lineId: LineId;
  plannedStart: number | null;
  plannedEnd: number | null;
}

export interface BulkAdjustmentPreview {
  candidateJobs: InventoryDraftJob[];
  changes: BulkAdjustmentChange[];
  affectedUnselected: BulkAdjustmentAffectedJob[];
  utilization: DraftScheduleProjection['utilization'];
  blockers: BulkAdjustmentBlocker[];
  warnings: string[];
  canApply: boolean;
}

export interface BulkAdjustmentInput {
  state: AppState;
  preview: InventoryDraftPreview;
  jobs: readonly InventoryDraftJob[];
  selectedIds: ReadonlySet<string>;
  target: BulkAdjustmentTarget;
  fromDate: string;
  toDate: string;
  nowIso: string;
}

const cloneDraftJob = (job: InventoryDraftJob): InventoryDraftJob => ({
  ...job,
  sourceAllocations: job.sourceAllocations?.map(allocation => ({ ...allocation })),
});

/** Build the same complete draft schedule used by edit validation and bulk preview. */
export function projectInventoryDraft(state: AppState, preview: InventoryDraftPreview, draftJobs: readonly InventoryDraftJob[]): DraftScheduleProjection {
  const continued = applyDraftCarryovers(state, preview.carryovers ?? [], preview.generatedAt);
  const additional: Job[] = draftJobs.map((job, index) => ({
    id: job.draftId,
    inventoryItemId: job.itemId,
    ...(job.sourceOrderId ? { sourceOrderId: job.sourceOrderId } : {}),
    productCode: job.materialCode,
    description: job.description,
    date: job.date,
    lineId: job.lineId,
    orderNo: job.orderNo,
    bin: job.bin,
    mode: job.unit === 'Bags' ? 'bags' : 'bulk',
    bagCount: job.unit === 'Bags' ? job.quantity : null,
    quantityMt: job.unit === 'Bags' ? job.quantity * job.bagWeightKg! / 1000 : job.quantity,
    status: 'pending',
    actualStart: null,
    actualEnd: null,
    binNeedsReview: false,
    sequence: Math.max(0, ...continued.jobs.filter(old => old.lineId === job.lineId && old.date === job.date).map(old => old.sequence)) + index + 1,
    remarks: job.remarks,
    createdAt: preview.generatedAt,
    updatedAt: preview.generatedAt,
    notBefore: job.notBefore,
    medication: job.medication,
    fmrOmed: job.fmrOmed,
    productionPurpose: job.productionPurpose,
    ...(job.bagWeightKg ? { bagWeightKgSnapshot: job.bagWeightKg } : {}),
  }));
  const augmented: AppState = { ...continued, jobs: [...continued.jobs, ...additional] };
  const placed = new Set([
    ...additional.map(job => job.id),
    ...(preview.carryovers ?? []).filter(row => row.kind === 'reschedule').map(row => row.jobId),
  ]);
  for (const date of new Set(augmented.jobs.filter(job => placed.has(job.id)).map(job => job.date))) {
    for (const lineId of LINE_IDS) {
      let sequence = Math.max(0, ...augmented.jobs.filter(job => !placed.has(job.id) && job.date === date && job.lineId === lineId).map(job => job.sequence));
      augmented.jobs
        .filter(job => placed.has(job.id) && job.date === date && job.lineId === lineId)
        .sort((a, b) => (a.notBefore ?? '').localeCompare(b.notBefore ?? '') || a.sequence - b.sequence)
        .forEach(job => { job.sequence = ++sequence; });
    }
  }
  const schedule = getScheduledJobs(augmented);
  const byId = new Map(schedule.map(job => [job.id, job]));
  const dates = [...new Set([
    ...preview.utilization.map(row => row.date),
    ...draftJobs.map(job => job.date),
    ...(preview.carryovers ?? []).map(row => row.date),
  ])].sort();
  const utilization = dates.flatMap(date => getBoard(augmented, date).lines.map(line => ({
    date,
    lineId: line.lineId,
    hours: line.productionMinutes / 60,
    available: line.availableMinutes / 60,
  })));
  const invalid = draftJobs.some(job => {
    const calendar = getWorkingHoursForDate(state.settings, job.date, job.lineId);
    const end = getShiftWindow(calendar, job.date).end;
    const scheduled = byId.get(job.draftId);
    return !Number.isFinite(job.quantity)
      || job.quantity <= 0
      || (job.unit === 'Bags' && !Number.isInteger(job.quantity))
      || !scheduled
      || scheduled.plannedStart === null
      || scheduled.plannedEnd === null
      || scheduled.overflow
      || scheduled.plannedEnd > end;
  });
  return { state: augmented, byId, utilization, invalid };
}

function dateInTimeZone(now: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function sameSchedule(a: ScheduledJob | undefined, b: ScheduledJob | undefined): boolean {
  return !!a && !!b && a.lineId === b.lineId && a.date === b.date && a.plannedStart === b.plannedStart && a.plannedEnd === b.plannedEnd;
}

function addBlocker(blockers: BulkAdjustmentBlocker[], draftId: string | null, message: string) {
  if (!blockers.some(row => row.draftId === draftId && row.message === message)) blockers.push({ draftId, message });
}

/**
 * Preview an atomic edit. The returned candidate is always a copy; callers must
 * apply it only when `canApply` is true.
 */
export function previewBulkDraftAdjustment(input: BulkAdjustmentInput): BulkAdjustmentPreview {
  const { state, preview, jobs, selectedIds, target, fromDate, toDate, nowIso } = input;
  const blockers: BulkAdjustmentBlocker[] = [];
  const warnings: string[] = [];
  const now = Date.parse(nowIso);
  const today = dateInTimeZone(now, state.settings.timeZone);
  const floor = Date.parse(draftPlanningFloor(nowIso));
  const candidateJobs = jobs.map(cloneDraftJob);
  const selected = candidateJobs.filter(job => selectedIds.has(job.draftId));

  if (!selected.length) addBlocker(blockers, null, 'Select at least one new production card.');
  for (const id of selectedIds) if (!candidateJobs.some(job => job.draftId === id)) addBlocker(blockers, id, 'The selected card is no longer in this draft.');
  if (target.lineId === null && target.date === null) addBlocker(blockers, null, 'Choose a new PM, a new date, or both.');

  for (const job of selected) {
    const original = jobs.find(row => row.draftId === job.draftId)!;
    const date = target.date ?? job.date;
    const lineId = target.lineId ?? job.lineId;
    if (date < fromDate || date > toDate) addBlocker(blockers, job.draftId, `Date must be between ${fromDate} and ${toDate}.`);
    if (date < today) addBlocker(blockers, job.draftId, 'Production cannot be moved to a past date.');
    const calendar = getWorkingHoursForDate(state.settings, date, lineId);
    if (calendar.availableHours <= 0) addBlocker(blockers, job.draftId, `${lineId} has no working hours on ${date}.`);
    if (date !== original.date || lineId !== original.lineId) {
      const shiftStart = getShiftWindow(calendar, date).start;
      job.date = date;
      job.lineId = lineId;
      job.notBefore = new Date(Math.max(shiftStart, floor)).toISOString();
    }
    if (getLinePreferenceTier(state.settings, job, lineId) > 0) warnings.push(`${job.orderNo || job.materialCode} is assigned outside its preferred PM.`);
  }
  if (selected.length && !selected.some(job => {
    const original = jobs.find(row => row.draftId === job.draftId)!;
    return original.date !== job.date || original.lineId !== job.lineId;
  })) addBlocker(blockers, null, 'The selected cards already use those values.');

  for (const job of candidateJobs) {
    if (!Number.isFinite(job.quantity) || job.quantity <= 0) addBlocker(blockers, job.draftId, 'Quantity must be greater than zero.');
    if (job.unit === 'Bags' && !Number.isInteger(job.quantity)) addBlocker(blockers, job.draftId, 'Bag quantity must be a whole number.');
    if (job.unit === 'Bags' && !job.bagWeightKg) addBlocker(blockers, job.draftId, 'Bag weight is required.');
    if (job.sourceAllocations?.some(allocation => !Number.isFinite(allocation.plannedQuantity) || allocation.plannedQuantity <= 0)) addBlocker(blockers, job.draftId, 'Every order allocation must be greater than zero.');
    const allocated = job.sourceAllocations?.reduce((sum, allocation) => sum + allocation.plannedQuantity, 0) ?? (job.sourceOrderId ? job.quantity : 0);
    if (allocated > job.quantity + 1e-9) addBlocker(blockers, job.draftId, 'Order allocations cannot exceed the card quantity.');
    if (job.date < fromDate || job.date > toDate) addBlocker(blockers, job.draftId, `Date must be between ${fromDate} and ${toDate}.`);
    if (job.date < today) addBlocker(blockers, job.draftId, 'Production cannot be scheduled on a past date.');
    const proposedStart = Date.parse(job.notBefore);
    if (!Number.isFinite(proposedStart) || proposedStart <= now) addBlocker(blockers, job.draftId, 'The proposed production start has passed. Regenerate the draft.');
    if (getWorkingHoursForDate(state.settings, job.date, job.lineId).availableHours <= 0) addBlocker(blockers, job.draftId, `${job.lineId} has no working hours on ${job.date}.`);
  }
  for (const carryover of preview.carryovers ?? []) {
    if (carryover.date < fromDate || carryover.date > toDate) addBlocker(blockers, carryover.jobId, `Carryover date must be between ${fromDate} and ${toDate}.`);
    if (carryover.date < today) addBlocker(blockers, carryover.jobId, 'Carryover production cannot be scheduled on a past date.');
    const starts = [Date.parse(carryover.notBefore), ...carryover.segments.map(segment => segment.start)];
    if (starts.some(start => !Number.isFinite(start) || start <= now)) addBlocker(blockers, carryover.jobId, 'The proposed carryover start has passed. Regenerate the draft.');
  }

  let baseProjection: DraftScheduleProjection | null = null;
  let candidateProjection: DraftScheduleProjection | null = null;
  try {
    baseProjection = projectInventoryDraft(state, preview, jobs);
  } catch (reason) {
    addBlocker(blockers, null, reason instanceof Error ? reason.message : 'The original draft schedule could not be calculated.');
  }
  try {
    candidateProjection = projectInventoryDraft(state, preview, candidateJobs);
  } catch (reason) {
    addBlocker(blockers, null, reason instanceof Error ? reason.message : 'The adjusted draft schedule could not be calculated.');
  }

  if (candidateProjection) {
    for (const job of candidateJobs) {
      const scheduled = candidateProjection.byId.get(job.draftId);
      if (!scheduled || scheduled.plannedStart === null || scheduled.plannedEnd === null) addBlocker(blockers, job.draftId, 'This card has no available production schedule.');
      else if (scheduled.overflow) addBlocker(blockers, job.draftId, 'This card would extend beyond its assigned production day.');
    }
    for (const carryover of preview.carryovers ?? []) {
      const scheduled = candidateProjection.byId.get(carryover.jobId);
      if (!scheduled || scheduled.plannedStart === null || scheduled.plannedEnd === null) addBlocker(blockers, carryover.jobId, 'This carryover has no available production schedule.');
      else if (carryover.kind === 'reschedule' && scheduled.overflow) addBlocker(blockers, carryover.jobId, 'This carryover would extend beyond its assigned production day.');
    }
    if (candidateProjection.invalid && !blockers.length) addBlocker(blockers, null, 'The complete draft contains an invalid or unscheduled card.');
    const carryoverIds = new Set((preview.carryovers ?? []).map(row => row.jobId));
    const beforeExisting = new Map(getScheduledJobs(state).filter(job => !carryoverIds.has(job.id)).map(job => [job.id, job]));
    for (const [id, before] of beforeExisting) {
      const after = candidateProjection.byId.get(id);
      if (!sameSchedule(before, after)) addBlocker(blockers, id, 'The adjustment would change an existing confirmed card.');
    }
    for (const job of candidateJobs) {
      const scheduled = candidateProjection.byId.get(job.draftId);
      const refs = job.sourceAllocations?.map(row => row.sourceOrderId) ?? (job.sourceOrderId ? [job.sourceOrderId] : []);
      const dueDates = preview.demand.filter(row => row.sourceOrderId && refs.includes(row.sourceOrderId)).map(row => row.dueDate);
      const plannedDate = scheduled?.plannedEnd ? dateInTimeZone(scheduled.plannedEnd, state.settings.timeZone) : null;
      const baseEnd = baseProjection?.byId.get(job.draftId)?.plannedEnd;
      const baseDate = baseEnd ? dateInTimeZone(baseEnd, state.settings.timeZone) : null;
      const isLate = !!plannedDate && dueDates.some(dueDate => plannedDate > dueDate);
      const wasLate = !!baseDate && dueDates.some(dueDate => baseDate > dueDate);
      if (isLate && (selectedIds.has(job.draftId) || !wasLate)) warnings.push(`${job.orderNo || job.materialCode} would finish after an allocated order's delivery date.`);
    }
  }

  const changes: BulkAdjustmentChange[] = selected.map(job => ({
    draftId: job.draftId,
    before: {
      date: jobs.find(row => row.draftId === job.draftId)!.date,
      lineId: jobs.find(row => row.draftId === job.draftId)!.lineId,
      plannedEnd: baseProjection?.byId.get(job.draftId)?.plannedEnd ?? null,
    },
    after: { date: job.date, lineId: job.lineId, plannedEnd: candidateProjection?.byId.get(job.draftId)?.plannedEnd ?? null },
  }));
  const selectedSet = new Set(selected.map(job => job.draftId));
  const affectedUnselected = candidateProjection && baseProjection
    ? [...candidateProjection.byId.values()]
      .filter(after => !selectedSet.has(after.id) && !sameSchedule(baseProjection!.byId.get(after.id), after))
      .map(after => ({ id: after.id, label: after.orderNo || after.productCode, date: after.date, lineId: after.lineId, plannedStart: after.plannedStart, plannedEnd: after.plannedEnd }))
    : [];
  const affectedGroups = new Set(changes.flatMap(change => [`${change.before.date}\0${change.before.lineId}`, `${change.after.date}\0${change.after.lineId}`]));
  const utilization = candidateProjection?.utilization.filter(row => affectedGroups.has(`${row.date}\0${row.lineId}`)) ?? [];

  return {
    candidateJobs,
    changes,
    affectedUnselected,
    utilization,
    blockers,
    warnings: [...new Set(warnings)],
    canApply: blockers.length === 0 && changes.length > 0,
  };
}

