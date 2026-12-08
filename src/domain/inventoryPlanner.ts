import { getAvailableIntervals, getBoard, getRate, getScheduledJobs, getShiftWindow, getWorkingHoursForDate } from './engine';
import { LINE_IDS, type AppState, type LineId, type ScheduleSegment } from './types';
import type { CarryoverPlanningContext, DraftCarryover } from './dailyPlanning';
import { allocateCarryover, applyDraftCarryovers } from './carryoverPlanner';
import { getLinePreferenceTier, preferredLinesForProduct } from './linePreferences';
export { applyDraftCarryovers } from './carryoverPlanner';
import type { DraftBacklogReason, InventoryDraftBacklogExplanation, InventoryDraftJob, InventoryDraftJobExplanation, InventoryDraftPreview, InventoryDraftRequest, InventoryPlanningDemandRow } from './inventoryTypes';

const MINUTE = 60_000;
const addDay = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const malaysiaDate = (timestamp: number) => new Date(timestamp + 8 * 60 * MINUTE).toISOString().slice(0, 10);
const identity = (row: { materialCode: string; medication?: string; fmrOmed?: string }) => [row.materialCode, row.medication ?? '', row.fmrOmed ?? ''].map(x => x.trim().toLowerCase()).join('\u0000');

type PlanningCandidate = {
  date: string;
  lineId: LineId;
  quantity: number;
  start: number;
  end: number;
  slots: Array<[number,number]>;
  change: number;
  rate: number;
  maxScaled: number;
  preference: number;
  ordersFirst?: {
    reason: "orders-first" | "soft-preference";
    kind: "whole" | "split" | "capacity-split";
    lines: LineId[];
    finish: number;
  };
};

type OrdersFirstPlan = {
  shares: PlanningCandidate[];
  finish: number;
  completionDate: string;
  quantityScaled: number;
  lines: LineId[];
  maxPreference: number;
  sumPreference: number;
};

const SOFT_PREFERENCE_MS = 30 * MINUTE;

/** Bounded, deterministic append-only draft. It never moves an existing task. */
export function planInventoryDraft(state: AppState, demands: InventoryPlanningDemandRow[], request: InventoryDraftRequest, revision: number, nowIso: string, context?: CarryoverPlanningContext): InventoryDraftPreview {
  const days: string[] = [];
  for (let date = request.fromDate; date <= request.toDate; date = addDay(date)) {
    if (days.length >= 31) throw new Error('Generate up to 31 planning days at a time.');
    days.push(date);
  }
  if (!days.length) throw new Error('Planning end date must follow the start date.');
  let workingState = state;
  const existing = getScheduledJobs(state);
  const cursor = Object.fromEntries(LINE_IDS.map(line => [line, Math.max(Date.parse(nowIso), ...existing.filter(j => j.lineId === line && j.status !== 'cancelled').map(j => j.plannedEnd ?? 0))])) as Record<LineId, number>;
  const previous = Object.fromEntries(LINE_IDS.map(line => {
    const last = existing.filter(j => j.lineId === line && j.status !== 'cancelled' && j.plannedEnd !== null).sort((a, b) => b.plannedEnd! - a.plannedEnd!)[0];
    return [line, last ? identity({ materialCode: last.productCode, medication: last.medication, fmrOmed: last.fmrOmed }) : ''];
  })) as Record<LineId, string>;
  const jobs: InventoryDraftJob[] = [], backlog: InventoryPlanningDemandRow[] = [];
  const jobExplanations: InventoryDraftJobExplanation[] = [];
  const backlogReasons = new Map<string, DraftBacklogReason>();
  const carryovers: DraftCarryover[] = [], carryoverBacklog: InventoryDraftPreview['carryoverBacklog'] = [];
  const extraOccupied: ScheduleSegment[] = [];
  const extraVariants = new Map<string,string>();
  const draftEnds = new Map<string, number>();
  const ordered = [...demands].sort((a, b) => (a.purpose === 'mts' ? 1 : 0) - (b.purpose === 'mts' ? 1 : 0) || (a.priorityDate ?? a.dueDate).localeCompare(b.priorityDate ?? b.dueDate) || (a.priorityOrdinal ?? 0) - (b.priorityOrdinal ?? 0) || a.key.localeCompare(b.key));
  const work = ordered.map(demand => {
    const scale = demand.unit === 'Bags' ? 1 : 1000;
    const quantityScaled = Math.round(demand.quantity * scale);
    const allocationScaled = demand.sourceOrderId
      ? Math.min(quantityScaled, Math.round((demand.sourceAllocationQuantity ?? demand.quantity) * scale))
      : 0;
    return { demand, scale, allocationRemaining: allocationScaled, extraRemaining: quantityScaled - allocationScaled };
  });
  const queue = [
    ...demandBatches(work, request.combineSameProduct !== false).map(batch => ({ type: 'new' as const, batch, tier: batch[0].demand.purpose === 'mts' ? 2 : 1, priority: batch[0].demand.priorityDate ?? batch[0].demand.dueDate, ordinal: batch[0].demand.priorityOrdinal ?? 0 })),
    ...(context?.candidates ?? []).map(candidate => ({ type: 'carry' as const, candidate, tier: candidate.kind === 'continuation' ? 0 : 1, priority: candidate.priorityDate, ordinal: candidate.ordinal })),
  ].sort((a,b) => a.tier - b.tier || a.priority.localeCompare(b.priority) || a.ordinal - b.ordinal);
  for (const entry of queue) {
    if (entry.type === 'carry') {
      const result = allocateCarryover(workingState, entry.candidate, days, nowIso, extraOccupied, extraVariants);
      if (!result) { carryoverBacklog.push(entry.candidate); continue; }
      carryovers.push(result);
      workingState = applyDraftCarryovers(workingState, [result], nowIso);
      const scheduled = getScheduledJobs(workingState);
      for (const line of LINE_IDS) {
        cursor[line] = Math.max(Date.parse(nowIso), ...scheduled.filter(job => job.lineId === line).map(job => job.plannedEnd ?? 0), ...extraOccupied.filter(segment => segment.lineId === line).map(segment => segment.end));
        const last = scheduled.filter(job => job.lineId === line && job.plannedEnd !== null).sort((a,b) => b.plannedEnd! - a.plannedEnd!)[0];
        if (last && !extraOccupied.some(segment => segment.lineId === line && segment.end >= last.plannedEnd!)) previous[line] = identity({ materialCode: last.productCode, medication: last.medication, fmrOmed: last.fmrOmed });
      }
      if (result.kind === 'continuation') {
        const original = workingState.jobs.find(job => job.id === result.jobId)!;
        const plannedMt = result.segments.filter(segment => segment.kind === 'production').reduce((sum,segment) => sum + (segment.end-segment.start)/MINUTE,0) / 60 * getRate(state.settings,result.lineId,original.productCode);
        const plannedNative = result.unit === 'Bags' ? plannedMt * 1000 / (original.bagWeightKgSnapshot ?? state.settings.bagWeightKg) : plannedMt;
        const scale = result.unit === 'Bags' ? 1 : 1000;
        const unplanned = Math.max(0, Math.round((result.remainingQuantity - plannedNative) * scale) / scale);
        if (unplanned > 0) carryoverBacklog.push({ ...entry.candidate, remainingQuantity: unplanned });
      }
      continue;
    }
    const batch = entry.batch;
    const demand = batch[0].demand;
    const scale = batch[0].scale;
    const mtPerBase = demand.unit === 'Bags' ? (demand.bagWeightKg ?? 0) / 1000 : 1;
    if (mtPerBase <= 0) {
      for (const row of batch) backlogReasons.set(row.demand.key, 'invalid-bag-weight');
      continue;
    }
    const notBefore = Math.max(Date.parse(nowIso), ...batch.map(row => Date.parse(row.demand.notBefore)));
    let plannedShares: PlanningCandidate[] = [];
    while (batchRemaining(batch) > 0 && jobs.length < 2000) {
      const pendingAllocations = batch.filter(row => row.allocationRemaining > 0);
      const allocationWindow = pendingAllocations.slice(0, 500);
      const iterationLimit = pendingAllocations.length > allocationWindow.length
        ? allocationWindow.reduce((sum, row) => sum + row.allocationRemaining, 0)
        : batchRemaining(batch);
      if (!plannedShares.length) {
        const candidates: PlanningCandidate[] = [];
        for (const date of days) for (const lineId of LINE_IDS) {
          const settings = getWorkingHoursForDate(state.settings, date, lineId);
          const shift = getShiftWindow(settings, date);
          const start = Math.max(shift.start, cursor[lineId], notBefore);
          if (start >= shift.end) continue;
          const slots = getAvailableIntervals(state.settings, lineId, date)
            .map(interval => [Math.max(start, interval.start), interval.end] as [number, number])
            .filter(([slotStart, slotEnd]) => slotStart < slotEnd);
          const free = slots.reduce((sum, [a, b]) => sum + (b - a) / MINUTE, 0);
          const change = previous[lineId] && previous[lineId] !== identity(demand) ? state.settings.changeoverMinutes : 0;
          const rate = getRate(state.settings, lineId, demand.materialCode);
          const maxScaled = Math.floor(Math.max(0, free - change) / 60 * rate / mtPerBase * scale + 1e-7);
          const quantity = Math.min(iterationLimit, maxScaled) / scale;
          if (quantity <= 0) continue;
          candidates.push({ date, lineId, quantity, start, end: finishForQuantity(slots, change, rate, mtPerBase, scale, Math.round(quantity*scale)), slots, change, rate, maxScaled, preference: getLinePreferenceTier(state.settings, demand, lineId) });
        }
        if (request.planningMode === 'balanced') plannedShares = balancedDayShares(candidates, iterationLimit, scale, mtPerBase);
        else if (request.planningMode === 'orders-first' && demand.purpose === 'mto') plannedShares = ordersFirstShares(candidates, iterationLimit, scale, mtPerBase);
        else {
          candidates.sort((a, b) => a.date.localeCompare(b.date) || a.preference - b.preference || a.end - b.end || a.start - b.start || a.lineId.localeCompare(b.lineId));
          plannedShares = candidates.slice(0,1);
        }
      }
      const best = plannedShares.shift();
      if (!best) {
        const reason = releasedAfterPlanningRange(state, days, notBefore) ? 'released-after-range' : 'no-capacity';
        for (const row of batch) if (row.allocationRemaining + row.extraRemaining > 0) backlogReasons.set(row.demand.key, reason);
        break;
      }
      let capacity = Math.round(best.quantity * scale);
      const sourceAllocations: Array<{ sourceOrderId: string; plannedQuantity: number }> = [];
      for (const row of batch) {
        if (!capacity || !row.demand.sourceOrderId || row.allocationRemaining <= 0) continue;
        const consumed = Math.min(capacity, row.allocationRemaining);
        sourceAllocations.push({ sourceOrderId: row.demand.sourceOrderId, plannedQuantity: consumed / scale });
        row.allocationRemaining -= consumed;
        capacity -= consumed;
      }
      for (const row of batch) {
        if (!capacity || row.extraRemaining <= 0) continue;
        const consumed = Math.min(capacity, row.extraRemaining);
        row.extraRemaining -= consumed;
        capacity -= consumed;
      }
      const quantityScaled = Math.round(best.quantity * scale) - capacity;
      const firstOrder = sourceAllocations.length
        ? batch.find(row => row.demand.sourceOrderId === sourceAllocations[0].sourceOrderId)?.demand
        : null;
      const draftId = `draft-${jobs.length + 1}`;
      const job: InventoryDraftJob = {
        draftId,
        itemId: demand.itemId,
        sourceOrderId: sourceAllocations.length === 1 ? sourceAllocations[0].sourceOrderId : null,
        ...(sourceAllocations.length ? { sourceAllocations } : {}),
        orderNo: firstOrder?.orderNo ? `${firstOrder.orderNo}${sourceAllocations.length > 1 ? ` +${sourceAllocations.length - 1}` : ''}` : `STOCK-${demand.materialCode}`,
        materialCode: demand.materialCode,
        description: demand.description,
        unit: demand.unit,
        bagWeightKg: demand.bagWeightKg,
        productionPurpose: demand.purpose,
        date: best.date,
        lineId: best.lineId,
        quantity: quantityScaled / scale,
        notBefore: new Date(best.start).toISOString(),
        bin: '',
        remarks: '',
        medication: demand.medication,
        fmrOmed: demand.fmrOmed,
      };
      jobs.push(job);
      jobExplanations.push(explainAssignment(state, request, demand, best, job));
      draftEnds.set(draftId, best.end);
      // Preserve already allocated draft capacity while later carryovers are considered.
      extraOccupied.push({ jobId: draftId, lineId: best.lineId, kind: 'production', start: best.start, end: best.end });
      extraVariants.set(draftId, identity(demand));
      cursor[best.lineId] = best.end;
      previous[best.lineId] = identity(demand);
    }
  }
  for (const row of work) {
    const remaining = row.allocationRemaining + row.extraRemaining;
    if (remaining > 0) {
      if (jobs.length >= 2000 && !backlogReasons.has(row.demand.key)) backlogReasons.set(row.demand.key, 'card-limit');
      backlog.push({ ...row.demand, quantity: remaining / row.scale, ...(row.demand.sourceOrderId ? { sourceAllocationQuantity: row.allocationRemaining / row.scale } : {}) });
    }
  }
  const backlogExplanations = backlog.map(row => explainBacklog(row.key, backlogReasons.get(row.key) ?? 'no-capacity', request));
  const utilization = days.flatMap(date => getBoard(workingState, date).lines.map(line => {
    const extra = jobs.filter(j => j.date === date && j.lineId === line.lineId).reduce((sum, j) => sum + (j.unit === 'Bags' ? j.quantity * j.bagWeightKg! / 1000 : j.quantity) / getRate(state.settings, line.lineId, j.materialCode), 0);
    return { date, lineId: line.lineId, hours: line.productionMinutes / 60 + extra, availableHours: line.availableMinutes / 60 };
  }));
  const late = ordered.flatMap(d => {
    const matched = jobs.filter(j => j.itemId === d.itemId && (j.sourceOrderId === d.sourceOrderId || j.sourceAllocations?.some(row => row.sourceOrderId === d.sourceOrderId)) && j.productionPurpose === d.purpose);
    const plannedEnd = Math.max(...matched.map(job => draftEnds.get(job.draftId) ?? Number.NEGATIVE_INFINITY));
    const plannedDate = Number.isFinite(plannedEnd) ? malaysiaDate(plannedEnd) : null;
    const unplanned = backlog.find(b => b.key === d.key)?.quantity ?? 0;
    return unplanned > 0 || plannedDate && plannedDate > d.dueDate ? [{ key: d.key, dueDate: d.dueDate, plannedDate, quantity: unplanned || d.quantity }] : [];
  });
  return { revision, generatedAt: nowIso, request, demand: ordered, jobs, backlog, utilization, late, carryovers, carryoverBacklog, jobExplanations, backlogExplanations };
}

function explainAssignment(state: AppState, request: InventoryDraftRequest, demand: InventoryPlanningDemandRow, candidate: PlanningCandidate, job: InventoryDraftJob): InventoryDraftJobExplanation {
  const capacity = candidate.maxScaled / (demand.unit === 'Bags' ? 1 : 1000);
  const capacityLabel = `${formatQuantity(capacity, demand.unit)} ${demand.unit}`;
  const changeover = candidate.change > 0 ? ` A ${candidate.change}-minute changeover is included.` : '';
  let reason: InventoryDraftJobExplanation['reason'];
  let summary: string;
  let detail: string;
  if (candidate.ordersFirst) {
    reason = candidate.ordersFirst.reason;
    if (candidate.ordersFirst.kind === 'whole') {
      summary = reason === 'soft-preference' ? `Soft preference · ${candidate.lineId}` : `Orders first · ${candidate.lineId}`;
      detail = reason === 'soft-preference'
        ? `${candidate.lineId} is preferred and finishes within 30 minutes of the fastest whole-card option, so the order stays whole without materially delaying completion.${changeover}`
        : `${candidate.lineId} is the earliest finishing whole-card option after confirmed work and unavailable periods.${changeover}`;
    } else {
      const lines = candidate.ordersFirst.lines.join(' / ');
      summary = candidate.ordersFirst.kind === 'capacity-split' ? `Orders first · available capacity` : `Orders first · earlier split`;
      detail = candidate.ordersFirst.kind === 'capacity-split'
        ? `The order uses the earliest available capacity across ${lines}; any quantity that cannot fit the planning range remains unscheduled.${changeover}`
        : `Splitting the order across ${lines} completes it on an earlier calendar date or at least 30 minutes sooner than the best whole-card option.${changeover}`;
    }
  } else if (request.planningMode === 'balanced') {
    reason = 'balanced';
    summary = 'Balanced across available PMs';
    detail = `${candidate.lineId} shares the earliest day's work to use available line capacity. At selection time it could accept up to ${capacityLabel} after confirmed work and unavailable periods.${changeover}`;
  } else if (state.settings.linePreferences?.enabled === false) {
    reason = 'preferences-off';
    summary = 'Earliest available capacity';
    detail = `Line preferences are off. ${candidate.lineId} was the earliest available choice on ${formatDate(candidate.date)}, with up to ${capacityLabel} of usable capacity after confirmed work and unavailable periods.${changeover}`;
  } else if (candidate.preference === 0) {
    reason = 'preferred';
    summary = `Preferred PM · ${candidate.lineId}`;
    detail = `${candidate.lineId} is a saved preferred line for this product and packaging. At selection time it had up to ${capacityLabel} of usable capacity after confirmed work and unavailable periods.${changeover}`;
  } else {
    const preferred = preferredLinesForProduct(state.settings, demand).join(' / ');
    reason = 'capacity-diversion';
    summary = `Capacity diversion · ${preferred} → ${candidate.lineId}`;
    detail = `None of the preferred lines (${preferred}) had usable capacity on ${formatDate(candidate.date)}. ${candidate.lineId} could accept up to ${capacityLabel} after confirmed work and unavailable periods.${changeover}`;
  }
  return { draftId: job.draftId, reason, summary, detail, generatedDate: job.date, generatedLineId: job.lineId, generatedQuantity: job.quantity, generatedNotBefore: job.notBefore };
}

function explainBacklog(demandKey: string, reason: DraftBacklogReason, request: InventoryDraftRequest): InventoryDraftBacklogExplanation {
  switch (reason) {
    case 'released-after-range': return { demandKey, reason, message: `This demand becomes available after the selected planning range ends on ${request.toDate}.`, nextAction: 'Extend Plan through to include the release date, then regenerate.' };
    case 'invalid-bag-weight': return { demandKey, reason, message: 'This bagged product has no valid 25 kg or 50 kg bag weight, so its production duration cannot be calculated.', nextAction: 'Set the product bag weight in Stock or Settings, then regenerate.' };
    case 'card-limit': return { demandKey, reason, message: 'The draft reached its 2,000-card safety limit before all demand could be placed.', nextAction: 'Use a smaller order or date range, confirm it, then generate the remaining work.' };
    default: return { demandKey, reason, message: `No usable line capacity remains between ${request.fromDate} and ${request.toDate} after confirmed work, unavailable periods and required changeovers.`, nextAction: 'Extend the planning range, free line capacity, or adjust working hours, then regenerate.' };
  }
}

function releasedAfterPlanningRange(state: AppState, days: string[], notBefore: number): boolean {
  const latestShiftEnd = Math.max(...days.flatMap(date => LINE_IDS.map(lineId => getShiftWindow(getWorkingHoursForDate(state.settings, date, lineId), date).end)));
  return notBefore >= latestShiftEnd;
}

function formatQuantity(value: number, unit: InventoryPlanningDemandRow['unit']): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: unit === 'Bags' ? 0 : 3 });
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${value}T12:00:00Z`));
}

type DemandWork = {
  demand: InventoryPlanningDemandRow;
  scale: number;
  allocationRemaining: number;
  extraRemaining: number;
};

function demandBatches(rows: DemandWork[], combine: boolean): DemandWork[][] {
  if (!combine) return rows.map(row => [row]);
  const result: DemandWork[][] = [];
  let previousKey: string | null = null;
  for (const row of rows) {
    if (row.demand.purpose !== 'mto' || !row.demand.sourceOrderId) {
      result.push([row]);
      previousKey = null;
      continue;
    }
    const key = JSON.stringify([
      row.demand.priorityDate ?? row.demand.dueDate,
      row.demand.dueDate,
      row.demand.itemId,
      row.demand.materialCode.trim().toLowerCase(),
      row.demand.unit,
      row.demand.bagWeightKg,
      identity(row.demand),
    ]);
    // Preserve admission order: a later compatible order cannot jump over
    // another product merely to make a larger physical batch.
    const batch = previousKey === key ? result.at(-1) : undefined;
    if (batch) batch.push(row);
    else {
      const created = [row];
      result.push(created);
    }
    previousKey = key;
  }
  return result;
}

function batchRemaining(batch: DemandWork[]): number {
  return batch.reduce((sum, row) => sum + row.allocationRemaining + row.extraRemaining, 0);
}

function ordersFirstShares(candidates: PlanningCandidate[], requestedScaled: number, scale: number, mtPerBase: number): PlanningCandidate[] {
  if (!candidates.length || requestedScaled <= 0) return [];
  const whole = chooseWholeCandidate(candidates, requestedScaled, scale, mtPerBase);
  const splitPlans = buildOrdersFirstSplitPlans(candidates, requestedScaled, scale, mtPerBase);
  const fullSplit = chooseSplitPlan(splitPlans.filter(plan => plan.quantityScaled === requestedScaled), false);
  if (whole && fullSplit) {
    // Compare splitting with the fastest whole-card option, before the soft
    // preference allowance. Otherwise a tiny order can be split merely because
    // its preferred PM was allowed to finish up to 30 minutes later.
    const fastestWholeFinish = Math.min(...candidates.filter(candidate => candidate.maxScaled >= requestedScaled)
      .map(candidate => finishForQuantity(candidate.slots, candidate.change, candidate.rate, mtPerBase, scale, requestedScaled)));
    const splitIsMeaningfullyEarlier = fullSplit.completionDate < malaysiaDate(fastestWholeFinish)
      || (fullSplit.completionDate === malaysiaDate(fastestWholeFinish) && fullSplit.finish <= fastestWholeFinish - SOFT_PREFERENCE_MS);
    return splitIsMeaningfullyEarlier ? decorateSplit(fullSplit, 'split') : [whole];
  }
  if (whole) return [whole];
  if (fullSplit) return decorateSplit(fullSplit, 'split');
  const partialSplit = chooseSplitPlan(splitPlans, true);
  if (partialSplit) return decorateSplit(partialSplit, 'capacity-split');
  const fallback = [...candidates].sort((a,b) => a.date.localeCompare(b.date) || a.end-b.end || a.preference-b.preference || a.start-b.start || a.lineId.localeCompare(b.lineId))[0];
  return fallback ? [{ ...fallback, ordersFirst: { reason: 'orders-first', kind: 'capacity-split', lines: [fallback.lineId], finish: fallback.end } }] : [];
}

function chooseWholeCandidate(candidates: PlanningCandidate[], requestedScaled: number, scale: number, mtPerBase: number): PlanningCandidate | null {
  const alternatives = candidates.filter(candidate => candidate.maxScaled >= requestedScaled).map(candidate => ({
    ...candidate,
    quantity: requestedScaled / scale,
    end: finishForQuantity(candidate.slots, candidate.change, candidate.rate, mtPerBase, scale, requestedScaled),
  }));
  if (!alternatives.length) return null;
  const earliestCompletion = alternatives.reduce((value,candidate) => Math.min(value, Number(malaysiaDate(candidate.end).replaceAll('-',''))), Number.POSITIVE_INFINITY);
  const onEarliestDate = alternatives.filter(candidate => Number(malaysiaDate(candidate.end).replaceAll('-','')) === earliestCompletion);
  const fastestFinish = Math.min(...onEarliestDate.map(candidate => candidate.end));
  const fastestPreference = Math.min(...onEarliestDate.filter(candidate => candidate.end === fastestFinish).map(candidate => candidate.preference));
  const chosen = onEarliestDate.filter(candidate => candidate.end <= fastestFinish + SOFT_PREFERENCE_MS)
    .sort((a,b) => a.preference-b.preference || a.end-b.end || a.start-b.start || a.lineId.localeCompare(b.lineId))[0];
  const reason = chosen.end > fastestFinish && chosen.preference < fastestPreference ? 'soft-preference' as const : 'orders-first' as const;
  return { ...chosen, ordersFirst: { reason, kind: 'whole', lines: [chosen.lineId], finish: chosen.end } };
}

function buildOrdersFirstSplitPlans(candidates: PlanningCandidate[], requestedScaled: number, scale: number, mtPerBase: number): OrdersFirstPlan[] {
  const byDate = new Map<string,PlanningCandidate[]>();
  for (const candidate of candidates) {
    const rows = byDate.get(candidate.date) ?? [];
    rows.push(candidate);
    byDate.set(candidate.date, rows);
  }
  const plans:OrdersFirstPlan[]=[];
  for (const rows of byDate.values()) {
    const count = rows.length;
    for (let mask=1;mask<(1<<count);mask++) {
      const subset=rows.filter((_,index)=>(mask&(1<<index))!==0);
      if(subset.length<2)continue;
      const shares=balancedDayShares(subset,requestedScaled,scale,mtPerBase);
      if(shares.length<2)continue;
      const quantityScaled=shares.reduce((sum,share)=>sum+Math.round(share.quantity*scale),0);
      const finish=Math.max(...shares.map(share=>share.end));
      const lines=shares.map(share=>share.lineId).sort();
      plans.push({shares,finish,completionDate:malaysiaDate(finish),quantityScaled,lines,maxPreference:Math.max(...shares.map(share=>share.preference)),sumPreference:shares.reduce((sum,share)=>sum+share.preference,0)});
    }
  }
  return plans;
}

function chooseSplitPlan(plans: OrdersFirstPlan[], partial: boolean): OrdersFirstPlan | null {
  if(!plans.length)return null;
  const earliestDate=[...plans].sort((a,b)=>a.completionDate.localeCompare(b.completionDate))[0].completionDate;
  let eligible=plans.filter(plan=>plan.completionDate===earliestDate);
  if(partial){const most=Math.max(...eligible.map(plan=>plan.quantityScaled));eligible=eligible.filter(plan=>plan.quantityScaled===most);}
  const fastest=Math.min(...eligible.map(plan=>plan.finish));
  return eligible.filter(plan=>plan.finish<=fastest+SOFT_PREFERENCE_MS).sort((a,b)=>a.lines.length-b.lines.length||a.maxPreference-b.maxPreference||a.sumPreference-b.sumPreference||a.finish-b.finish||a.lines.join(',').localeCompare(b.lines.join(',')))[0]??null;
}

function decorateSplit(plan: OrdersFirstPlan, kind: 'split'|'capacity-split'): PlanningCandidate[] {
  return plan.shares.map(share=>({...share,ordersFirst:{reason:'orders-first',kind,lines:plan.lines,finish:plan.finish}}));
}

function balancedDayShares(candidates: PlanningCandidate[], requestedScaled: number, scale: number, mtPerBase: number): PlanningCandidate[] {
  const firstDate = candidates[0]?.date;
  if (!firstDate) return [];
  const day = candidates.filter(candidate => candidate.date === firstDate);
  const targetScaled = Math.min(requestedScaled, day.reduce((sum,candidate)=>sum+candidate.maxScaled,0));
  if (!targetScaled) return [];
  const earliest = Math.min(...day.map(candidate=>candidate.slots[0][0]));
  const latest = Math.max(...day.map(candidate=>candidate.slots.at(-1)![1]));
  let low=earliest,high=latest;
  while(low<high){
    const middle=Math.floor((low+high)/2);
    const capacity=day.reduce((sum,candidate)=>sum+capacityAt(candidate,middle,scale,mtPerBase),0);
    if(capacity>=targetScaled)high=middle;else low=middle+1;
  }
  const target=low;
  const shares=new Map<LineId,number>();
  let assigned=0;
  for(const candidate of day){
    const base=capacityAt(candidate,target-1,scale,mtPerBase);
    shares.set(candidate.lineId,base);assigned+=base;
  }
  let residual=targetScaled-assigned;
  const residualOrder=[...day].sort((a,b)=>{
    const aEnd=finishForQuantity(a.slots,a.change,a.rate,mtPerBase,scale,(shares.get(a.lineId)??0)+1);
    const bEnd=finishForQuantity(b.slots,b.change,b.rate,mtPerBase,scale,(shares.get(b.lineId)??0)+1);
    return aEnd-bEnd||a.preference-b.preference||a.lineId.localeCompare(b.lineId);
  });
  for(const candidate of residualOrder){
    if(!residual)break;
    const available=capacityAt(candidate,target,scale,mtPerBase)-(shares.get(candidate.lineId)??0);
    const added=Math.min(residual,available);
    shares.set(candidate.lineId,(shares.get(candidate.lineId)??0)+added);residual-=added;
  }
  if(residual)throw new Error('Balanced planning could not conserve the requested quantity.');
  return day.flatMap(candidate=>{
    const quantityScaled=shares.get(candidate.lineId)??0;
    return quantityScaled>0?[{...candidate,quantity:quantityScaled/scale,end:finishForQuantity(candidate.slots,candidate.change,candidate.rate,mtPerBase,scale,quantityScaled)}]:[];
  }).sort((a,b)=>a.end-b.end||a.start-b.start||a.preference-b.preference||a.lineId.localeCompare(b.lineId));
}

function capacityAt(candidate: PlanningCandidate, target: number, scale: number, mtPerBase: number): number {
  const availableMinutes=candidate.slots.reduce((sum,[start,end])=>sum+Math.max(0,Math.min(end,target)-start)/MINUTE,0);
  return Math.min(candidate.maxScaled,Math.floor(Math.max(0,availableMinutes-candidate.change)/60*candidate.rate/mtPerBase*scale+1e-7));
}

function finishForQuantity(slots: Array<[number,number]>, change: number, rate: number, mtPerBase: number, scale: number, quantityScaled: number): number {
  let needed=(change+quantityScaled/scale*mtPerBase/rate*60)*MINUTE;
  let finish=slots[0]?.[0]??Number.POSITIVE_INFINITY;
  for(const [start,end] of slots){
    const used=Math.min(needed,end-start);finish=start+used;needed-=used;if(needed<0.01)break;
  }
  return finish;
}
