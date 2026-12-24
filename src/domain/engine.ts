import {
  LINE_IDS,
  type AppState,
  type Board,
  type CalendarPeriod,
  type CatalogProduct,
  type Downtime,
  type DateLineWorkingHoursOverride,
  type HistoryEvent,
  type HistoryChange,
  type Job,
  type JobInput,
  type LineId,
  type LineSchedule,
  type ScheduleSegment,
  type ScheduledJob,
  type Settings,
} from "./types";
import { validateLinePreferences } from './linePreferences';
import {
  getCatalogHistoryChanges,
  getJobHistoryChanges,
  getSettingsHistoryChanges,
} from "./audit";
import type {
  CatalogCreateInput,
  CatalogUpdatePatch,
  CopyBatchItem,
  SplitPendingGroup,
} from "./commands";
import {
  getJobSourceAllocations,
  getOrderTransferBatchIdentity,
  getProductionBatchIdentity,
  isTransferableOrderBatch,
  mergeSourceAllocations,
} from "./jobSources";
import { quantityToScaled, scaledToQuantity } from './inventory';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const MALAYSIA_OFFSET_MINUTES = 8 * 60;
const MAX_SEARCH_DAYS = 3_700;
const MAX_NOTE_LENGTH = 1_000;
const MAX_CALENDAR_PERIODS = 10_000;
const MAX_WORKING_HOURS_OVERRIDES = 40_000;

export interface TimeInterval {
  start: number;
  end: number;
}

type Interval = TimeInterval;

interface ScheduleResult {
  byLine: Record<LineId, ScheduledJob[]>;
  byId: Map<string, ScheduledJob>;
}

export function getRate(
  settings: Settings,
  lineId: LineId,
  productCode: string,
): number {
  if (
    lineId === "PM2" &&
    settings.slowProductPrefixes.some((prefix) => {
      const normalizedPrefix = prefix.trim();
      return normalizedPrefix.length > 0 && productCode.trim().startsWith(normalizedPrefix);
    })
  ) {
    return settings.slowRatePM2;
  }
  return settings.rates[lineId];
}

export function getBoard(state: AppState, date: string): Board {
  assertDate(date, "Board date");
  validateSettings(state.settings);

  const calendar = getCalendarForDate(state.settings, date);
  const defaultWindow = getShiftWindow(calendar, date);
  const lineWindows = new Map(LINE_IDS.map(lineId => [lineId, getWorkingHoursForDate(state.settings, date, lineId)]));
  const openWindows = [...lineWindows.values()].filter(window => window.availableHours > 0).map(window => getShiftWindow(window, date));
  const start = openWindows.length ? Math.min(...openWindows.map(window => window.start)) : defaultWindow.start;
  const end = openWindows.length ? Math.max(...openWindows.map(window => window.end)) : defaultWindow.end;
  const scheduled = scheduleState(state);

  const lines = LINE_IDS.map((lineId): LineSchedule => {
    const lineHours = lineWindows.get(lineId)!;
    const lineWindow = getShiftWindow(lineHours, date);
    const allLineJobs = scheduled.byLine[lineId];
    const jobs = allLineJobs.filter(
      (job) =>
        job.date === date ||
        (job.date < date &&
          job.segments.some(
            (segment) => segment.start < end && segment.end > start,
          )),
    );
    const boardSegments = jobs
      .flatMap((job) => job.segments)
      .filter((segment) => segment.start < end && segment.end > start)
      .map((segment) => ({
        ...segment,
        start: Math.max(start, segment.start),
        end: Math.min(end, segment.end),
      }))
      .sort(compareSegments);

    const productionMinutes = minutesForKind(boardSegments, "production");
    const changeoverMinutes = minutesForKind(boardSegments, "changeover");
    const availableMinutes = getAvailableIntervals(
      state.settings,
      lineId,
      date,
    ).reduce(
      (total, interval) =>
        total +
        overlapMinutes(interval.start, interval.end, start, end),
      0,
    );
    const datedJobs = allLineJobs.filter((job) => job.date === date);
    const finishAt = maxOrNull(
      datedJobs
        .map((job) => job.plannedEnd)
        .filter((value): value is number => value !== null),
    );

    return {
      lineId,
      jobs,
      segments: boardSegments,
      workingWindow: { ...lineWindow, source: lineHours.source },
      availableMinutes,
      productionMinutes,
      changeoverMinutes,
      utilisation:
        availableMinutes > 0
          ? productionMinutes / availableMinutes
          : null,
      plannedMt: datedJobs.reduce((sum, job) => sum + job.quantityMt, 0) + jobs.filter(job => job.date !== date && job.continuationPlan).reduce((sum, job) => sum + plannedMtInWindow(job, start, end), 0),
      totalProductionMinutes: datedJobs.reduce(
        (sum, job) => sum + job.durationMinutes,
        0,
      ),
      overflowMinutes: datedJobs.reduce(
        (sum, job) =>
          sum +
          job.segments.reduce(
            (jobSum, segment) =>
              jobSum + Math.max(
                0,
                (segment.end - segment.start) / MINUTE_MS
                  - overlapMinutes(segment.start, segment.end, lineWindow.start, lineWindow.end),
              ),
            0,
          ),
        0,
      ),
      finishAt,
    };
  });

  const backlog = state.jobs
    .filter(
      (job) =>
        job.date === date && job.status !== "cancelled" && job.quantityMt <= 0,
    )
    .sort(compareJobs)
    .map(cloneJob);

  return { date, start, end, lines, backlog };
}

/** Computes every schedulable production record once without clipping it to a board date. */
export function getScheduledJobs(state: AppState): ScheduledJob[] {
  validateSettings(state.settings);
  const scheduled = scheduleState(state);
  return LINE_IDS.flatMap((lineId) => scheduled.byLine[lineId]);
}

/** Quantity represented inside a time window, keeping historical and continuation quantities separate. */
export function plannedMtInWindow(job: ScheduledJob, start: number, end: number): number {
  const minutes = (segments: ScheduleSegment[], clip: boolean) => segments.filter(segment => segment.kind === 'production').reduce((sum, segment) => sum + Math.max(0, (clip ? Math.min(end, segment.end) - Math.max(start, segment.start) : segment.end - segment.start)), 0);
  const continuation = job.continuationPlan;
  if (!continuation) {
    const total = minutes(job.segments, false);
    return total > 0 ? job.quantityMt * minutes(job.segments, true) / total : 0;
  }
  const isFuture = (segment: ScheduleSegment) => continuation.segments.some(future => future.start === segment.start && future.end === segment.end && future.kind === segment.kind);
  const history = job.segments.filter(segment => !isFuture(segment));
  const originalTotal = minutes(history, false), futureTotal = minutes(continuation.segments, false);
  return (originalTotal > 0 ? job.quantityMt * minutes(history, true) / originalTotal : 0)
    + (futureTotal > 0 ? continuation.remainingQuantityMt * minutes(continuation.segments, true) / futureTotal : 0);
}

export function createJob(state: AppState, input: JobInput, place?: (job: Job) => Job[]): AppState {
  validateSettings(state.settings);
  const normalized = normalizeInput(input, state.settings);
  const now = new Date().toISOString();
  const sequence =
    Math.max(
      0,
      ...state.jobs
        .filter(
          (job) => job.date === normalized.date && job.lineId === normalized.lineId,
        )
        .map((job) => job.sequence),
    ) + 1;
  const job: Job = {
    ...normalized,
    id: makeId("job"),
    sequence,
    status: "pending",
    actualStart: null,
    actualEnd: null,
    binNeedsReview: false,
    createdAt: now,
    updatedAt: now,
  };
  return finalizeMutation(
    state,
    place ? place(job) : [...state.jobs, job],
    event(
      "job.created",
      `Created order ${job.orderNo}.`,
      job.id,
      now,
      getJobHistoryChanges(null, job),
    ),
  );
}

export function updateJob(
  state: AppState,
  id: string,
  patch: Partial<JobInput>,
): AppState {
  const current = requireJob(state, id);
  requirePending(current, "edit");
  if (getJobSourceAllocations(current).length) {
    const protectedFields: Array<keyof JobInput> = ["orderNo", "productCode", "description", "mode", "bagCount", "quantityMt"];
    if (protectedFields.some(field => Object.prototype.hasOwnProperty.call(patch, field))) {
      throw new Error("Imported order, product, unit, and quantity fields cannot be edited on the production card.");
    }
  }
  const normalizationSettings = current.bagWeightKgSnapshot
    ? { ...state.settings, bagWeightKg: current.bagWeightKgSnapshot }
    : state.settings;
  const normalized = normalizeInput({ ...toInput(current), ...patch }, normalizationSettings);
  const now = new Date().toISOString();
  let jobs = state.jobs.map((job) =>
    job.id === id
      ? {
          ...job,
          ...normalized,
          binNeedsReview:
            normalized.lineId !== current.lineId ? true : job.binNeedsReview,
          updatedAt: now,
        }
      : job,
  );
  if (normalized.lineId !== current.lineId || normalized.date !== current.date) {
    jobs = resequence(jobs, current.lineId, current.date);
    jobs = resequence(jobs, normalized.lineId, normalized.date);
  }
  return finalizeMutation(
    state,
    jobs,
    event(
      "job.updated",
      `Updated order ${current.orderNo}.`,
      id,
      now,
      getJobHistoryChanges(current, jobFrom(jobs, id)),
    ),
  );
}

export function moveJob(
  state: AppState,
  id: string,
  toLineId: LineId,
  beforeJobId?: string,
  nowIso = new Date().toISOString(),
): AppState {
  assertIsoDateTime(nowIso, "Move time");
  assertLineId(toLineId);
  const current = requireJob(state, id);
  requirePending(current, "move");
  if (beforeJobId === id) {
    throw new Error("A job cannot be moved before itself.");
  }

  const before = beforeJobId ? requireJob(state, beforeJobId) : undefined;
  if (
    before &&
    (before.lineId !== toLineId || before.date !== current.date)
  ) {
    throw new Error("The target job must be on the destination line and date.");
  }

  const now = new Date(nowIso).toISOString();
  const moved: Job = {
    ...current,
    lineId: toLineId,
    binNeedsReview:
      current.lineId === toLineId ? current.binNeedsReview : true,
    updatedAt: now,
  };
  const remaining = state.jobs.filter((job) => job.id !== id);
  const destination = remaining
    .filter((job) => job.lineId === toLineId && job.date === current.date)
    .sort(compareJobs);
  const insertionIndex = before
    ? destination.findIndex((job) => job.id === before.id)
    : destination.length;
  destination.splice(insertionIndex, 0, moved);
  const destinationIds = new Set(destination.map((job) => job.id));
  let jobs = remaining
    .filter((job) => !destinationIds.has(job.id))
    .concat(destination.map((job, index) => ({ ...job, sequence: index + 1 })));
  jobs = resequence(jobs, current.lineId, current.date);
  jobs = compactCalendarManagedReleaseFloors(
    jobs,
    state.settings,
    current.date,
    new Set([current.lineId, toLineId]),
    now,
  );

  return finalizeMutation(
    state,
    jobs,
    event(
      "job.moved",
      `Moved order ${current.orderNo} to ${toLineId}.`,
      id,
      now,
      getJobHistoryChanges(current, jobFrom(jobs, id)),
    ),
  );
}

export function startJob(
  state: AppState,
  id: string,
  actualStartIso: string,
): AppState {
  const current = requireJob(state, id);
  requirePending(current, "start");
  assertIsoDateTime(actualStartIso, "Actual start");
  const startedAt = new Date(actualStartIso).toISOString();
  const alreadyRunning = state.jobs.find(
    (job) => job.lineId === current.lineId && job.status === "running",
  );
  if (alreadyRunning) {
    throw new Error(
      `Finish the current running job on ${current.lineId} before starting another.`,
    );
  }
  if (current.quantityMt <= 0) {
    throw new Error("A job must have a positive quantity before it can start.");
  }
  const scheduled = scheduleState(state).byId.get(id);
  const isSuppressedPostedPlan =
    current.continuationPlan?.remainingQuantityMt === 0 &&
    current.continuationPlan.segments.length === 0;
  if ((!scheduled || scheduled.segments.length === 0) && !isSuppressedPostedPlan) {
    throw new Error("The job cannot start because no production capacity is available.");
  }
  const now = startedAt;
  const jobs = state.jobs.map((job) =>
    job.id === id
      ? {
          ...withoutPositionFlag(job),
          status: "running" as const,
          actualStart: startedAt,
          actualEnd: null,
          lockedSegments: isSuppressedPostedPlan ? [] : scheduled!.segments.filter(segment => !job.continuationPlan?.segments.some(future => future.start === segment.start && future.end === segment.end && future.kind === segment.kind)).map((segment) => ({ ...segment })),
          updatedAt: now,
        }
      : job,
  );
  return withEvent(
    state,
    jobs,
    event(
      "job.started",
      `Started order ${current.orderNo}.`,
      id,
      now,
      getJobHistoryChanges(current, jobFrom(jobs, id)),
    ),
  );
}

export function correctActualTimes(state:AppState,id:string,actualStartIso:string,actualEndIso:string|undefined,reason:string,nowIso=new Date().toISOString()):AppState {
  const current=requireJob(state,id);
  if(current.status!=="running"&&current.status!=="completed")throw new Error("Only a running or completed job can have actual times corrected.");
  assertIsoDateTime(actualStartIso,"Actual start");assertIsoDateTime(nowIso,"Correction time");
  const actualStart=new Date(actualStartIso).toISOString(),now=new Date(nowIso).toISOString();
  let actualEnd:string|null=null;
  if(current.status==="completed"){
    if(!actualEndIso)throw new Error("Completed production requires an actual end time.");
    assertIsoDateTime(actualEndIso,"Actual end");actualEnd=new Date(actualEndIso).toISOString();
  }else if(actualEndIso!==undefined)throw new Error("A running job cannot have an actual end time.");
  if(Date.parse(actualStart)>Date.parse(now)||actualEnd&&Date.parse(actualEnd)>Date.parse(now))throw new Error("Actual production times cannot be in the future.");
  if(actualEnd&&Date.parse(actualEnd)<Date.parse(actualStart))throw new Error("Actual end cannot be earlier than actual start.");
  const intervalEnd=actualEnd??now;
  for(const pause of current.pauseIntervals??[]){
    if(Date.parse(pause.pausedAt)<Date.parse(actualStart)||Date.parse(pause.pausedAt)>Date.parse(intervalEnd))throw new Error("Recorded pauses must remain inside the corrected actual times.");
    if(pause.resumedAt===null){if(current.status!=="running")throw new Error("Completed production cannot contain an open pause.");}
    else if(Date.parse(pause.resumedAt)<Date.parse(pause.pausedAt)||Date.parse(pause.resumedAt)>Date.parse(intervalEnd))throw new Error("Recorded pauses must remain inside the corrected actual times.");
  }
  const overlap=state.jobs.find(job=>job.id!==id&&job.lineId===current.lineId&&(job.status==="running"||job.status==="completed")&&job.actualStart&&(
    Date.parse(actualStart)<Date.parse(job.actualEnd??now)&&Date.parse(job.actualStart)<Date.parse(intervalEnd)
  ));
  if(overlap)throw new Error(`Actual production overlaps another job on ${current.lineId}.`);
  const normalizedReason=requiredText(reason,"Correction reason");
  const corrected={...current,actualStart,actualEnd,updatedAt:now};
  const jobs=state.jobs.map(job=>job.id===id?corrected:job);
  return withEvent(state,jobs,event("job.actualTimesCorrected",`Corrected actual production times for order ${current.orderNo}: ${normalizedReason}.`,id,now,getJobHistoryChanges(current,corrected)));
}

export function completeJob(
  state: AppState,
  id: string,
  actualQuantityMt: number,
  completionNote?: string,
  nowIso = new Date().toISOString(),
): AppState {
  const current = requireJob(state, id);
  if (current.status !== "running") {
    throw new Error("Only a running job can be completed.");
  }
  assertActualQuantity(actualQuantityMt);
  const normalizedNote = optionalNote(completionNote, "Completion note");
  assertIsoDateTime(nowIso, "Actual end");
  const actualEnd = new Date(nowIso).toISOString();
  if (
    current.actualStart &&
    new Date(actualEnd).getTime() < new Date(current.actualStart).getTime()
  ) {
    throw new Error("Actual end cannot be earlier than actual start.");
  }
  const openPause = current.pauseIntervals?.at(-1)?.resumedAt === null
    ? current.pauseIntervals.at(-1)
    : undefined;
  if (openPause && Date.parse(actualEnd) < Date.parse(openPause.pausedAt)) {
    throw new Error("Actual end cannot be earlier than the active pause.");
  }
  const pauseIntervals = current.pauseIntervals?.map((pause, index, pauses) => ({
    ...pause,
    resumedAt: index === pauses.length - 1 && pause.resumedAt === null ? actualEnd : pause.resumedAt,
  }));
  const frozenSegments = (
    current.lockedSegments ?? scheduleState(state).byId.get(id)?.segments ?? []
  ).map((segment) => ({ ...segment }));
  const changedAt = actualEnd;
  const priorIssueReason = current.issue?.reason;
  const jobs = state.jobs.map((job) => {
    if (job.id !== id) return job;
    const { issue: _issue, completionNote: _completionNote, continuationPlan: _continuationPlan, ...withoutIssue } = job;
    return {
      ...withoutIssue,
      status: "completed" as const,
      actualEnd,
      actualQuantityMt,
      ...(frozenSegments.length > 0 ? { lockedSegments: frozenSegments } : {}),
      ...(normalizedNote ? { completionNote: normalizedNote } : {}),
      ...(pauseIntervals ? { pauseIntervals } : {}),
      updatedAt: changedAt,
    };
  });
  const varianceMt = actualQuantityMt - current.quantityMt;
  const details = [
    `Completed order ${current.orderNo} at ${formatMt(actualQuantityMt)} actual output`,
    `planned ${formatMt(current.quantityMt)}`,
    `variance ${formatSignedMt(varianceMt)}`,
  ];
  if (normalizedNote) details.push(`note: ${normalizedNote}`);
  if (priorIssueReason) details.push(`resolved issue: ${priorIssueReason}`);
  return withEvent(
    state,
    jobs,
    event(
      "job.completed",
      `${details.join("; ")}.`,
      id,
      changedAt,
      getJobHistoryChanges(current, jobFrom(jobs, id), { includePauseState: Boolean(openPause) }),
    ),
  );
}

export function recordActualOutput(
  state: AppState,
  id: string,
  actualQuantityMt: number,
  completionNote?: string,
): AppState {
  const current = requireJob(state, id);
  if (current.status !== "completed") {
    throw new Error("Actual output can only be recorded for a completed job.");
  }
  assertActualQuantity(actualQuantityMt);
  const normalizedNote =
    completionNote === undefined
      ? current.completionNote
      : optionalNote(completionNote, "Completion note");
  const now = new Date().toISOString();
  const jobs = state.jobs.map((job) => {
    if (job.id !== id) return job;
    const { completionNote: _completionNote, ...withoutNote } = job;
    return {
      ...withoutNote,
      actualQuantityMt,
      ...(normalizedNote ? { completionNote: normalizedNote } : {}),
      updatedAt: now,
    };
  });
  const varianceMt = actualQuantityMt - current.quantityMt;
  const priorActual =
    typeof current.actualQuantityMt === "number" && Number.isFinite(current.actualQuantityMt)
      ? current.actualQuantityMt
      : null;
  const action =
    priorActual === null
      ? `Recorded actual output for order ${current.orderNo}: ${formatMt(actualQuantityMt)}`
      : `Corrected actual output for order ${current.orderNo} from ${formatMt(priorActual)} to ${formatMt(actualQuantityMt)}`;
  const details = [`planned ${formatMt(current.quantityMt)}`, `variance ${formatSignedMt(varianceMt)}`];
  if (normalizedNote) details.push(`note: ${normalizedNote}`);
  else if (completionNote !== undefined && current.completionNote) details.push("completion note cleared");
  return withEvent(
    state,
    jobs,
    event(
      "job.actual-output-recorded",
      `${action}; ${details.join("; ")}.`,
      id,
      now,
      getJobHistoryChanges(current, jobFrom(jobs, id)),
    ),
  );
}

export function cancelJob(state: AppState, id: string, nowIso = new Date().toISOString()): AppState {
  const current = requireJob(state, id);
  requirePending(current, "cancel");
  const now = new Date(nowIso).toISOString();
  const jobs = state.jobs.map((job) => {
    if (job.id !== id) return job;
    const { issue: _issue, continuationPlan: _continuationPlan, ...withoutIssue } = job;
    return { ...withoutIssue, status: "cancelled" as const, updatedAt: now };
  });
  return withEvent(
    state,
    jobs,
    event(
      "job.cancelled",
      `Cancelled order ${current.orderNo}.`,
      id,
      now,
      getJobHistoryChanges(current, jobFrom(jobs, id)),
    ),
  );
}

/** Cancel a server-selected set of pending cards as one planning mutation. */
export function clearPendingJobsForDay(
  state: AppState,
  date: string,
  jobIds: readonly string[],
  nowIso: string,
  protectedJobIds: ReadonlySet<string> = new Set(),
): AppState {
  if (!jobIds.length) throw new Error("Choose at least one pending job to clear.");
  const selectedIds = new Set(jobIds);
  if (selectedIds.size !== jobIds.length) throw new Error("Pending jobs to clear cannot contain duplicates.");
  const selected = jobIds.map(id => requireJob(state, id));
  for (const current of selected) {
    requirePending(current, "cancel");
    if (current.date !== date) throw new Error("Pending jobs to clear must belong to the selected date.");
  }
  const now = new Date(nowIso).toISOString();
  const affectedLines = new Set(selected.map(job => job.lineId));
  let jobs = state.jobs.map(job => {
    if (!selectedIds.has(job.id)) return job;
    const { issue: _issue, continuationPlan: _continuationPlan, ...withoutTransientPlanning } = job;
    return { ...withoutTransientPlanning, status: "cancelled" as const, updatedAt: now };
  });
  jobs = compactCalendarManagedReleaseFloors(jobs, state.settings, date, affectedLines, now, protectedJobIds);
  const byId = new Map(jobs.map(job => [job.id, job]));
  return {
    ...state,
    jobs,
    events: [
      ...state.events,
      ...selected.map(current => event(
        "job.cancelled",
        `Cancelled order ${current.orderNo}.`,
        current.id,
        now,
        getJobHistoryChanges(current, byId.get(current.id)!),
      )),
    ],
  };
}

export function reportJobIssue(
  state: AppState,
  id: string,
  reason: string,
): AppState {
  const current = requireJob(state, id);
  if (current.status !== "pending" && current.status !== "running") {
    throw new Error("Only a pending or running job can report an issue.");
  }
  const normalizedReason = requiredText(reason, "Issue reason");
  const now = new Date().toISOString();
  const jobs = state.jobs.map((job) =>
    job.id === id
      ? {
          ...job,
          issue: { reason: normalizedReason, reportedAt: now },
          updatedAt: now,
        }
      : job,
  );
  return withEvent(
    state,
    jobs,
    event(
      "job.issue-reported",
      `Reported issue for order ${current.orderNo}: ${normalizedReason}.`,
      id,
      now,
      getJobHistoryChanges(current, jobFrom(jobs, id)),
    ),
  );
}

export function resolveJobIssue(state: AppState, id: string): AppState {
  const current = requireJob(state, id);
  if (!current.issue) {
    throw new Error("This job has no issue to resolve.");
  }
  const now = new Date().toISOString();
  const jobs = state.jobs.map((job) => {
    if (job.id !== id) return job;
    const { issue: _issue, ...withoutIssue } = job;
    return { ...withoutIssue, updatedAt: now };
  });
  return withEvent(
    state,
    jobs,
    event(
      "job.issue-resolved",
      `Resolved issue for order ${current.orderNo}: ${current.issue.reason}.`,
      id,
      now,
      getJobHistoryChanges(current, jobFrom(jobs, id)),
    ),
  );
}

export function confirmBin(state: AppState, id: string): AppState {
  const current = requireJob(state, id);
  if (current.status === "cancelled") {
    throw new Error("A cancelled job cannot have its bin confirmed.");
  }
  if (!current.binNeedsReview) return state;
  const now = new Date().toISOString();
  const jobs = state.jobs.map((job) =>
    job.id === id ? { ...job, binNeedsReview: false, updatedAt: now } : job,
  );
  return withEvent(
    state,
    jobs,
    event(
      "job.bin-confirmed",
      `Confirmed bin for order ${current.orderNo}.`,
      id,
      now,
      getJobHistoryChanges(current, jobFrom(jobs, id)),
    ),
  );
}

export function pauseJob(
  state: AppState,
  id: string,
  reason: string,
  nowIso = new Date().toISOString(),
): AppState {
  const current = requireJob(state, id);
  if (current.status !== "running") throw new Error("Only a running job can be paused.");
  if (current.pauseIntervals?.at(-1)?.resumedAt === null) throw new Error("This job is already paused.");
  const normalizedReason = optionalNote(reason, "Pause reason");
  if (!normalizedReason) throw new Error("Pause reason is required.");
  assertIsoDateTime(nowIso, "Pause time");
  const pausedAt = new Date(nowIso).toISOString();
  if (!current.actualStart || Date.parse(pausedAt) < Date.parse(current.actualStart)) {
    throw new Error("Pause time cannot be earlier than actual start.");
  }
  const previousResume = current.pauseIntervals?.at(-1)?.resumedAt;
  if (previousResume && Date.parse(pausedAt) < Date.parse(previousResume)) {
    throw new Error("Pause time cannot be earlier than the previous resume time.");
  }
  const jobs = state.jobs.map((job) => job.id === id ? {
    ...job,
    pauseIntervals: [
      ...(job.pauseIntervals?.map((pause) => ({ ...pause })) ?? []),
      { pausedAt, resumedAt: null, reason: normalizedReason },
    ],
    updatedAt: pausedAt,
  } : job);
  return withEvent(
    state,
    jobs,
    event(
      "job.paused",
      `Paused order ${current.orderNo}: ${normalizedReason}.`,
      id,
      pausedAt,
      getJobHistoryChanges(current, jobFrom(jobs, id), { includePauseState: true }),
    ),
  );
}

export function resumeJob(
  state: AppState,
  id: string,
  nowIso = new Date().toISOString(),
): AppState {
  const current = requireJob(state, id);
  if (current.status !== "running") throw new Error("Only a running job can be resumed.");
  const openPause = current.pauseIntervals?.at(-1);
  if (!openPause || openPause.resumedAt !== null) throw new Error("This job is not paused.");
  assertIsoDateTime(nowIso, "Resume time");
  const resumedAt = new Date(nowIso).toISOString();
  if (Date.parse(resumedAt) < Date.parse(openPause.pausedAt)) {
    throw new Error("Resume time cannot be earlier than pause time.");
  }
  const jobs = state.jobs.map((job) => job.id === id ? {
    ...job,
    pauseIntervals: job.pauseIntervals!.map((pause, index, pauses) =>
      index === pauses.length - 1 ? { ...pause, resumedAt } : { ...pause },
    ),
    updatedAt: resumedAt,
  } : job);
  return withEvent(
    state,
    jobs,
    event(
      "job.resumed",
      `Resumed order ${current.orderNo}.`,
      id,
      resumedAt,
      getJobHistoryChanges(current, jobFrom(jobs, id), { includePauseState: true }),
    ),
  );
}

export function updateSettings(
  state: AppState,
  settings: Settings,
  nowIso = new Date().toISOString(),
): AppState {
  assertIsoDateTime(nowIso, "Settings update time");
  validateSettings(state.settings);
  validateSettings(settings, true);
  if (JSON.stringify(settings.calendarHistory ?? null) !== JSON.stringify(state.settings.calendarHistory ?? null)
    || JSON.stringify(settings.calendarCutover ?? null) !== JSON.stringify(state.settings.calendarCutover ?? null)
    || JSON.stringify(settings.workingHoursOverrides ?? null) !== JSON.stringify(state.settings.workingHoursOverrides ?? null)) {
    throw new Error("Production calendar metadata cannot be edited in ordinary settings.");
  }
  const now = new Date(nowIso).toISOString();
  const effectiveFrom = malaysiaDateAt(now);
  const calendarChanged = settings.dayStart !== state.settings.dayStart
    || settings.availableHours !== state.settings.availableHours;
  const oldSchedule = calendarChanged
    ? new Map(getScheduledJobs(state).map(job => [job.id, job]))
    : new Map<string, ScheduledJob>();
  const copiedSettings = cloneSettings(settings);
  if (calendarChanged) {
    const calendarHistory = materializeCalendarHistory(state.settings);
    const last = calendarHistory.at(-1)!;
    if (last.effectiveFrom !== null && last.effectiveFrom > effectiveFrom) {
      throw new Error("Production hours cannot be edited while a later calendar period exists.");
    }
    const period: CalendarPeriod = {
      effectiveFrom,
      dayStart: settings.dayStart,
      availableHours: settings.availableHours,
      activatedAt: now,
    };
    if (last.effectiveFrom === effectiveFrom) calendarHistory[calendarHistory.length - 1] = period;
    else calendarHistory.push(period);
    copiedSettings.calendarHistory = calendarHistory;
    delete copiedSettings.calendarCutover;
  }
  validateSettings(copiedSettings);
  const jobs = state.jobs.map((job) => {
    let updated = job;
    if (calendarChanged && (job.status === "running" || job.status === "completed") && !job.lockedSegments?.length && job.quantityMt > 0) {
      const segments = oldSchedule.get(job.id)?.segments;
      if (!segments?.length) throw new Error(`Cannot update production hours until the existing plan for order ${job.orderNo} can be frozen.`);
      updated = { ...updated, lockedSegments: segments.map(segment => ({ ...segment })) };
    }
    if (calendarChanged && job.status === "pending" && !job.lockedSegments?.length && job.calendarManagedRelease === true && job.notBefore && job.date >= effectiveFrom) {
      const calendar = getWorkingHoursForDate(copiedSettings, job.date, job.lineId);
      if (calendar.availableHours > 0) {
        const shift = getShiftWindow(calendar, job.date);
        const releaseFloor = job.date === effectiveFrom ? Math.max(shift.start, Date.parse(now)) : shift.start;
        const nextNotBefore = new Date(releaseFloor).toISOString();
        if (updated.notBefore !== nextNotBefore) updated = { ...updated, notBefore: nextNotBefore, updatedAt: now };
      }
    }
    if (updated.mode === "bags" && updated.status === "pending" && !updated.sourceOrderId && !updated.sourceAllocations?.length && !updated.bagWeightKgSnapshot) {
      const quantityMt = quantityFromBags(updated.bagCount ?? 0, copiedSettings.bagWeightKg);
      if (updated.quantityMt !== quantityMt) updated = { ...updated, quantityMt, updatedAt: now };
    }
    return updated;
  });
  return finalizeMutation(
    { ...state, settings: copiedSettings },
    jobs,
    event(
      "settings.updated",
      "Updated planning settings.",
      undefined,
      now,
      getSettingsHistoryChanges(state.settings, copiedSettings),
    ),
  );
}

export function replaceWorkingHoursOverrides(
  state: AppState,
  date: string,
  lines: Array<{ lineId: LineId; dayStart: string; availableHours: number }>,
  reason: string,
  nowIso = new Date().toISOString(),
): AppState {
  assertDate(date, "Working-hours date");
  assertIsoDateTime(nowIso, "Working-hours update time");
  const now = new Date(nowIso).toISOString();
  const today = malaysiaDateAt(now);
  if (date < today) throw new Error("Past working-hours overrides cannot be changed.");
  const normalizedReason = requiredText(reason, "Working-hours reason");
  if (normalizedReason.length > MAX_NOTE_LENGTH) throw new Error(`Working-hours reason cannot exceed ${MAX_NOTE_LENGTH} characters.`);
  if (lines.length > LINE_IDS.length || new Set(lines.map(line => line.lineId)).size !== lines.length) {
    throw new Error("Working-hours override lines must be unique.");
  }
  const replacement: DateLineWorkingHoursOverride[] = lines.map(line => {
    assertLineId(line.lineId);
    timeToMinutes(line.dayStart, "Working-hours start");
    if (!Number.isFinite(line.availableHours) || line.availableHours < 0 || line.availableHours > 24) {
      throw new Error("Working-hours available hours must be between 0 and 24.");
    }
    return { date, lineId: line.lineId, dayStart: line.dayStart, availableHours: line.availableHours, reason: normalizedReason, activatedAt: now };
  });
  const beforeRows = (state.settings.workingHoursOverrides ?? []).filter(row => row.date === date);
  const oldSchedule = new Map(getScheduledJobs(state).map(job => [job.id, job]));
  const nextRows = [...(state.settings.workingHoursOverrides ?? []).filter(row => row.date !== date), ...replacement]
    .sort((left, right) => left.date.localeCompare(right.date) || LINE_IDS.indexOf(left.lineId) - LINE_IDS.indexOf(right.lineId));
  const settings = cloneSettings({ ...state.settings, ...(nextRows.length ? { workingHoursOverrides: nextRows } : {}) });
  if (!nextRows.length) delete settings.workingHoursOverrides;
  validateSettings(settings);
  const affectedLines = new Set<LineId>([...beforeRows.map(row => row.lineId), ...replacement.map(row => row.lineId)]);
  const rebasedJobs = state.jobs.map(job => {
    let updated = job;
    if (job.status === "pending" && job.date === date && affectedLines.has(job.lineId) && job.calendarManagedRelease === true && job.notBefore) {
      const hours = getWorkingHoursForDate(settings, date, job.lineId);
      if (hours.availableHours > 0) {
        const shift = getShiftWindow(hours, date);
        const releaseFloor = date === today ? Math.max(shift.start, Date.parse(now)) : shift.start;
        const notBefore = new Date(releaseFloor).toISOString();
        if (notBefore !== job.notBefore) updated = { ...updated, notBefore, updatedAt: now };
      }
    }
    return updated;
  });
  const projectedSchedule = new Map(getScheduledJobs({ ...state, settings, jobs: rebasedJobs }).map(job => [job.id, job]));
  const jobs = rebasedJobs.map(job => {
    if ((job.status !== "running" && job.status !== "completed") || job.lockedSegments?.length || job.quantityMt <= 0) return job;
    const oldSegments = oldSchedule.get(job.id)?.segments ?? [];
    const projectedSegments = projectedSchedule.get(job.id)?.segments ?? [];
    if (sameScheduleSegments(oldSegments, projectedSegments)) return job;
    if (!oldSegments.length) throw new Error(`Cannot update working hours until the existing plan for order ${job.orderNo} can be frozen.`);
    return { ...job, lockedSegments: oldSegments.map(segment => ({ ...segment })) };
  });
  const next = { ...state, settings, jobs };
  validateFutureDayCollisions(next);
  return withEvent(next, jobs, event("settings.workingHours.updated", `Updated working hours for ${date}: ${normalizedReason}.`, undefined, now, [{
    field: "settings.workingHoursOverrides",
    before: compactAuditRows(beforeRows),
    after: compactAuditRows(replacement),
  }]));
}

export function createCatalogProduct(
  state: AppState,
  input: CatalogCreateInput,
  nowIso = new Date().toISOString(),
): AppState {
  assertIsoDateTime(nowIso, "Catalog update time");
  const normalized = normalizeCatalogInput(input);
  assertUniqueCatalogCode(state.catalog, normalized.code);
  const product: CatalogProduct = {
    id: makeId("product"),
    ...normalized,
    active: true,
  };
  return {
    ...state,
    catalog: [...state.catalog.map(cloneCatalogProduct), product],
    events: [
      ...state.events,
      event(
        "catalog.created",
        `Created catalog product ${product.code}.`,
        undefined,
        nowIso,
        getCatalogHistoryChanges(null, product),
      ),
    ],
  };
}

export function updateCatalogProduct(
  state: AppState,
  productId: string,
  patch: CatalogUpdatePatch,
  nowIso = new Date().toISOString(),
): AppState {
  assertIsoDateTime(nowIso, "Catalog update time");
  const current = requireCatalogProduct(state, productId);
  if (Object.keys(patch).length === 0) throw new Error("Catalog update must contain at least one change.");
  const normalized = normalizeCatalogInput({
    code: patch.code ?? current.code,
    description: patch.description ?? current.description,
    defaultMode: patch.defaultMode ?? current.defaultMode,
  });
  assertUniqueCatalogCode(state.catalog, normalized.code, current.id);
  return {
    ...state,
    catalog: state.catalog.map((product) =>
      product.id === current.id ? { ...product, ...normalized } : cloneCatalogProduct(product),
    ),
    events: [
      ...state.events,
      event(
        "catalog.updated",
        `Updated catalog product ${normalized.code}.`,
        undefined,
        nowIso,
        getCatalogHistoryChanges(current, { ...current, ...normalized }),
      ),
    ],
  };
}

export function setCatalogProductActive(
  state: AppState,
  productId: string,
  active: boolean,
  nowIso = new Date().toISOString(),
): AppState {
  assertIsoDateTime(nowIso, "Catalog update time");
  if (typeof active !== "boolean") throw new Error("Catalog active state must be true or false.");
  const current = requireCatalogProduct(state, productId);
  return {
    ...state,
    catalog: state.catalog.map((product) =>
      product.id === current.id ? { ...product, active } : cloneCatalogProduct(product),
    ),
    events: [
      ...state.events,
      event(
        "catalog.activation-changed",
        `${active ? "Activated" : "Deactivated"} catalog product ${current.code}.`,
        undefined,
        nowIso,
        getCatalogHistoryChanges(current, { ...current, active }),
      ),
    ],
  };
}

export function copyJobBatch(
  state: AppState,
  sourceDate: string,
  targetDate: string,
  items: CopyBatchItem[],
  nowIso = new Date().toISOString(),
): AppState {
  assertDate(sourceDate, "Source date");
  assertDate(targetDate, "Target date");
  assertIsoDateTime(nowIso, "Copy time");
  if (sourceDate === targetDate) throw new Error("Target date must differ from source date.");
  if (!Array.isArray(items) || items.length === 0 || items.length > 500) {
    throw new Error("Copy batch must contain between 1 and 500 items.");
  }
  if (state.jobs.length + items.length > 10_000) {
    throw new Error("Copy batch would exceed the workspace limit of 10000 jobs.");
  }

  const seen = new Set<string>();
  const validated = items.map((item, index) => {
    const sourceJobId = boundedReference(item.sourceJobId, `Copy item ${index + 1} source job id`);
    const orderNo = boundedReference(item.orderNo, `Copy item ${index + 1} order number`);
    if (seen.has(sourceJobId)) throw new Error(`Source job ${sourceJobId} is duplicated in the copy batch.`);
    seen.add(sourceJobId);
    const source = requireJob(state, sourceJobId);
    if (source.date !== sourceDate) throw new Error(`Source job ${sourceJobId} is not on ${sourceDate}.`);
    if (source.status === "cancelled") throw new Error(`Cancelled source job ${sourceJobId} cannot be copied.`);
    if (getJobSourceAllocations(source).length) throw new Error(`Imported source job ${sourceJobId} cannot be copied.`);
    if (!item.quantity || item.quantity.mode !== source.mode) {
      throw new Error(`Copy quantity mode for source job ${sourceJobId} must match ${source.mode}.`);
    }
    if (item.quantity.mode === "bags") {
      assertFiniteNonnegative(item.quantity.bagCount, `Copy item ${index + 1} bag count`);
    } else {
      assertFiniteNonnegative(item.quantity.quantityMt, `Copy item ${index + 1} quantity`);
    }
    return { source, orderNo, quantity: item.quantity };
  });

  validated.sort((left, right) => compareJobs(left.source, right.source));
  const nextSequence = new Map<LineId, number>(
    LINE_IDS.map((lineId) => [
      lineId,
      Math.max(
        0,
        ...state.jobs
          .filter((job) => job.date === targetDate && job.lineId === lineId)
          .map((job) => job.sequence),
      ),
    ]),
  );
  const copied = validated.map(({ source, orderNo, quantity }): Job => {
    const sequence = (nextSequence.get(source.lineId) ?? 0) + 1;
    nextSequence.set(source.lineId, sequence);
    const bags = quantity.mode === "bags" ? quantity.bagCount : null;
    return {
      ...(source.inventoryItemId ? { inventoryItemId: source.inventoryItemId, medication: source.medication ?? '', fmrOmed: source.fmrOmed ?? '', productionPurpose: source.productionPurpose ?? 'mts' } : {}),
      ...(source.bagWeightKgSnapshot ? { bagWeightKgSnapshot: source.bagWeightKgSnapshot } : {}),
      id: makeId("job"),
      date: targetDate,
      lineId: source.lineId,
      sequence,
      orderNo,
      productCode: source.productCode,
      description: source.description,
      bin: source.bin,
      mode: quantity.mode,
      bagCount: bags,
      quantityMt: quantity.mode === "bags"
        ? quantityFromBags(quantity.bagCount, source.bagWeightKgSnapshot ?? state.settings.bagWeightKg)
        : quantity.quantityMt,
      status: "pending",
      remarks: source.remarks,
      actualStart: null,
      actualEnd: null,
      binNeedsReview: source.binNeedsReview,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  });

  return finalizeMutation(
    state,
    [...state.jobs, ...copied],
    event(
      "plan.copied",
      `Copied ${copied.length} production ${copied.length === 1 ? "job" : "jobs"} from ${sourceDate} to ${targetDate}.`,
      undefined,
      nowIso,
    ),
  );
}

export function combinePendingJobs(
  state: AppState,
  jobIds: string[],
  bin: string,
  remarks: string,
  nowIso = new Date().toISOString(),
): AppState {
  assertIsoDateTime(nowIso, "Combine time");
  if (!Array.isArray(jobIds) || jobIds.length < 2 || jobIds.length > 500) {
    throw new Error("Choose between 2 and 500 production cards to combine.");
  }
  const uniqueIds = [...new Set(jobIds)];
  if (uniqueIds.length !== jobIds.length) throw new Error("A production card cannot be selected more than once.");
  const members = uniqueIds.map(id => requireJob(state, id)).sort(compareJobs);
  for (const member of members) requirePending(member, "combine");
  const survivor = members[0];
  if (members.some(job => getProductionBatchIdentity(job) !== getProductionBatchIdentity(survivor))) {
    throw new Error("Combined cards must share the same date, line, product, unit, bag weight and inventory variant.");
  }
  const allocations = mergeSourceAllocations(members.flatMap(getJobSourceAllocations));
  if (members.some(job => getJobSourceAllocations(job).length === 0)) throw new Error("Only source-order cards can be combined.");
  if (typeof bin !== "string" || bin.length > 200) throw new Error("Destination bin must be text of 200 characters or fewer.");
  const normalizedBin = bin.trim();
  const normalizedRemarks = optionalNote(remarks, "Remarks") ?? "";
  const bagCount = survivor.mode === "bags" ? members.reduce((sum, job) => sum + (job.bagCount ?? 0), 0) : null;
  const quantityMt = Number(members.reduce((sum, job) => sum + job.quantityMt, 0).toFixed(9));
  const orderNo = allocations.length === 1 ? allocations[0].sourceSnapshot.doNo : `${allocations[0].sourceSnapshot.doNo} +${allocations.length - 1}`;
  const memberIds = new Set(members.map(job => job.id));
  let jobs = state.jobs.map(job => {
    if (!memberIds.has(job.id)) return job;
    if (job.id !== survivor.id) return { ...job, status: "cancelled" as const, updatedAt: nowIso };
    const {
      sourceOrderId: _sourceOrderId,
      sourceOrderVersion: _sourceOrderVersion,
      sourceSnapshot: _sourceSnapshot,
      calendarManagedRelease: _calendarManagedRelease,
      notBefore: _notBefore,
      ...withoutLegacySource
    } = job;
    return {
      ...withoutLegacySource,
      orderNo,
      bin: normalizedBin,
      remarks: normalizedRemarks,
      bagCount,
      quantityMt,
      ...(members.every(member => member.calendarManagedRelease === true) ? { calendarManagedRelease: true } : {}),
      ...combinedReleaseFloor(members),
      sourceAllocations: allocations.map(allocation => ({ ...allocation, sourceSnapshot: { ...allocation.sourceSnapshot } })),
      updatedAt: nowIso,
    };
  });
  jobs = resequence(jobs, survivor.lineId, survivor.date);
  return finalizeMutation(state, jobs, event(
    "job.combined",
    `Combined ${members.length} source-order cards into ${orderNo}.`,
    survivor.id,
    nowIso,
    getJobHistoryChanges(survivor, jobFrom(jobs, survivor.id)),
  ));
}

/** Pure conservation check and atomic pending-card replacement; ledger guard runs in the store. */
export function splitPendingJob(state: AppState, jobId: string, groups: SplitPendingGroup[], nowIso = new Date().toISOString()): AppState {
  assertIsoDateTime(nowIso,'Split time');
  const source = requireJob(state,jobId);
  requirePending(source,'split');
  if (source.actualStart || source.actualEnd || source.actualQuantityMt != null || source.lockedSegments?.length || source.pauseIntervals?.length) throw new Error('Only an unstarted, unlocked card without actual output can be split.');
  if (!Array.isArray(groups) || groups.length < 2 || groups.length > 500) throw new Error('Choose between 2 and 500 split cards.');
  if (state.jobs.length + groups.length > 10_000) throw new Error('Splitting would exceed the workspace limit of 10000 production records.');
  const allocations = getJobSourceAllocations(source), byId = new Map(allocations.map(a=>[a.sourceOrderId,a]));
  const unit = source.mode === 'bags' ? 'Bags' : 'MT';
  const scale = (q:number) => quantityToScaled(unit,q,'Split quantity');
  const originalTotal = scale(source.mode === 'bags' ? source.bagCount! : source.quantityMt);
  const assignedTotal = allocations.reduce((n,a)=>n+scale(a.plannedQuantity),0);
  const extraTotal = originalTotal-assignedTotal;
  if (extraTotal<0) throw new Error('Order allocations exceed the card total.');
  const splitTotals = new Map<string,number>();
  let extraUsed=0;
  const normalized = groups.map(group=>{
    assertDate(group.date,'Split date'); assertLineId(group.lineId);
    if (typeof group.bin !== 'string' || group.bin.length>200) throw new Error('Split bin is too long.');
    const remarks = optionalNote(group.remarks,'Split remarks') ?? '';
    const seen=new Set<string>();
    const rows = group.allocations.map(row=>{
      const saved=byId.get(row.sourceOrderId);
      if (!saved || seen.has(row.sourceOrderId)) throw new Error('A split card contains an unknown or repeated source order.');
      seen.add(row.sourceOrderId);
      const quantity=scale(row.plannedQuantity);
      if(quantity<=0)throw new Error('Order portions must be greater than zero.');
      splitTotals.set(row.sourceOrderId,(splitTotals.get(row.sourceOrderId)??0)+quantity);
      return {...saved,sourceSnapshot:{...saved.sourceSnapshot},plannedQuantity:scaledToQuantity(unit,quantity)};
    });
    const extra=scale(group.unallocatedQuantity); extraUsed+=extra;
    const total=extra+rows.reduce((n,a)=>n+scale(a.plannedQuantity),0);
    if(total<=0)throw new Error('Each split card needs a positive quantity.');
    return {group,rows,remarks,total};
  });
  for(const allocation of allocations)if(splitTotals.get(allocation.sourceOrderId)!==scale(allocation.plannedQuantity))throw new Error(`Split quantities must preserve order ${allocation.sourceSnapshot.doNo}.`);
  if(extraUsed!==extraTotal)throw new Error('Split quantities must preserve the unallocated stock quantity.');
  if(normalized.reduce((n,g)=>n+g.total,0)!==originalTotal)throw new Error('Split quantities must preserve the production total.');
  const {sourceOrderId:_id,sourceOrderVersion:_version,sourceSnapshot:_snapshot,sourceAllocations:_allocations,issue:_issue,lockedSegments:_segments,pauseIntervals:_pauses,actualQuantityMt:_actual,completionNote:_note,...base}=source;
  const bagWeight = source.bagWeightKgSnapshot ?? (source.bagCount ? source.quantityMt*1000/source.bagCount : state.settings.bagWeightKg);
  let jobs=state.jobs.map(job=>job.id===source.id?{...job,status:'cancelled' as const,updatedAt:nowIso}:job);
  for(const {group,rows,remarks,total} of normalized){
    const quantity=scaledToQuantity(unit,total);
    const sequence=Math.max(0,...jobs.filter(j=>j.date===group.date&&j.lineId===group.lineId).map(j=>j.sequence))+1;
    jobs.push({...base,id:makeId('job'),derivedFromJobId:source.id,date:group.date,lineId:group.lineId,sequence,
      bin:group.bin.trim(),remarks,binNeedsReview:source.binNeedsReview || (group.lineId!==source.lineId && Boolean(group.bin.trim())),
      orderNo:rows.length ? rows[0].sourceSnapshot.doNo+(rows.length>1?` +${rows.length-1}`:'') : source.orderNo,
      bagCount:unit==='Bags'?quantity:null,quantityMt:unit==='Bags'?Number((quantity*bagWeight/1000).toFixed(9)):quantity,
      ...(unit==='Bags'?{bagWeightKgSnapshot:bagWeight}:{}),...(rows.length?{sourceAllocations:rows}:{}),
      status:'pending',actualStart:null,actualEnd:null,createdAt:nowIso,updatedAt:nowIso});
  }
  for(const key of new Set([`${source.date}|${source.lineId}`,...groups.map(g=>`${g.date}|${g.lineId}`)])) {
    const [date,lineId]=key.split('|'); jobs=resequence(jobs,lineId as LineId,date);
  }
  return finalizeMutation(state,jobs,event('job.split',`Split ${source.orderNo} into ${groups.length} cards; quantities retained.`,source.id,nowIso));
}

/** Move one whole persisted source-order allocation while preserving physical totals and snapshots. */
export function transferOrderAllocation(
  state: AppState,
  jobId: string,
  sourceOrderId: string,
  toLineId: LineId,
  targetJobId?: string,
  nowIso = new Date().toISOString(),
): AppState {
  assertIsoDateTime(nowIso, "Order transfer time");
  assertLineId(toLineId);
  const source = requireJob(state, jobId);
  requireTransferableOrderBatch(source, "source");
  const sourceAllocations = getJobSourceAllocations(source);
  const moved = sourceAllocations.find(allocation => allocation.sourceOrderId === sourceOrderId);
  if (!moved) throw new Error("The selected order is no longer allocated to this production batch.");

  const unit = source.mode === "bags" ? "Bags" : "MT";
  const scale = (quantity: number) => quantityToScaled(unit, quantity, "Order transfer quantity");
  const originalTotal = scale(source.mode === "bags" ? source.bagCount! : source.quantityMt);
  const allocatedTotal = sourceAllocations.reduce((total, allocation) => total + scale(allocation.plannedQuantity), 0);
  if (allocatedTotal > originalTotal) throw new Error("Order allocations exceed the source batch total.");
  const movedTotal = scale(moved.plannedQuantity);
  const remainingTotal = originalTotal - movedTotal;
  if (remainingTotal < 0) throw new Error("The selected order allocation exceeds the source batch total.");
  const remainingAllocations = sourceAllocations
    .filter(allocation => allocation.sourceOrderId !== sourceOrderId)
    .map(cloneSourceAllocation);
  const bagWeight = source.bagWeightKgSnapshot
    ?? (source.bagCount ? source.quantityMt * 1_000 / source.bagCount : state.settings.bagWeightKg);
  let destinationId: string;
  let jobs = state.jobs.map(job => {
    if (job.id !== source.id) return job;
    if (remainingTotal === 0) {
      const { issue: _issue, continuationPlan: _continuationPlan, ...withoutIssue } = job;
      return { ...withoutIssue, status: "cancelled" as const, updatedAt: nowIso };
    }
    const {
      sourceOrderId: _legacyId,
      sourceOrderVersion: _legacyVersion,
      sourceSnapshot: _legacySnapshot,
      sourceAllocations: _allocations,
      ...withoutSources
    } = job;
    const remainingQuantity = scaledToQuantity(unit, remainingTotal);
    return {
      ...withoutSources,
      orderNo: remainingAllocations.length ? allocationOrderNo(remainingAllocations) : job.orderNo,
      bagCount: source.mode === "bags" ? remainingQuantity : null,
      quantityMt: source.mode === "bags" ? Number((remainingQuantity * bagWeight / 1_000).toFixed(9)) : remainingQuantity,
      ...(remainingAllocations.length ? { sourceAllocations: remainingAllocations } : {}),
      updatedAt: nowIso,
    };
  });

  if (targetJobId) {
    if (targetJobId === source.id) throw new Error("The source batch cannot also be the destination batch.");
    const target = requireJob(state, targetJobId);
    requireTransferableOrderBatch(target, "destination");
    if (target.lineId !== toLineId) throw new Error("The destination batch is not on the selected PM.");
    if (getOrderTransferBatchIdentity(target) !== getOrderTransferBatchIdentity(source)) {
      throw new Error("Destination batch must share the same date, product, packaging, bag weight and inventory variant.");
    }
    const mergedAllocations = mergeSourceAllocations([...getJobSourceAllocations(target), cloneSourceAllocation(moved)]);
    const targetTotal = scale(target.mode === "bags" ? target.bagCount! : target.quantityMt);
    const combinedTotal = targetTotal + movedTotal;
    const combinedQuantity = scaledToQuantity(unit, combinedTotal);
    const targetBagWeight = target.bagWeightKgSnapshot
      ?? (target.bagCount ? target.quantityMt * 1_000 / target.bagCount : state.settings.bagWeightKg);
    jobs = jobs.map(job => {
      if (job.id !== target.id) return job;
      const {
        sourceOrderId: _legacyId,
        sourceOrderVersion: _legacyVersion,
        sourceSnapshot: _legacySnapshot,
        sourceAllocations: _allocations,
        calendarManagedRelease: _calendarManagedRelease,
        notBefore: _notBefore,
        ...withoutSources
      } = job;
      return {
        ...withoutSources,
        orderNo: allocationOrderNo(mergedAllocations),
        bagCount: target.mode === "bags" ? combinedQuantity : null,
        quantityMt: target.mode === "bags" ? Number((combinedQuantity * targetBagWeight / 1_000).toFixed(9)) : combinedQuantity,
        sourceAllocations: mergedAllocations,
        ...(source.calendarManagedRelease === true && target.calendarManagedRelease === true ? { calendarManagedRelease: true } : {}),
        ...combinedReleaseFloor([source, target]),
        binNeedsReview: target.binNeedsReview || source.lineId !== target.lineId,
        updatedAt: nowIso,
      };
    });
    destinationId = target.id;
  } else {
    if (state.jobs.length >= 10_000) throw new Error("Moving this order would exceed the workspace limit of 10000 jobs.");
    const {
      sourceOrderId: _legacyId,
      sourceOrderVersion: _legacyVersion,
      sourceSnapshot: _legacySnapshot,
      sourceAllocations: _allocations,
      issue: _issue,
      lockedSegments: _lockedSegments,
      continuationPlan: _continuationPlan,
      pauseIntervals: _pauseIntervals,
      actualQuantityMt: _actualQuantityMt,
      completionNote: _completionNote,
      derivedFromJobId: _derivedFromJobId,
      ...base
    } = source;
    destinationId = makeId("job");
    const movedQuantity = scaledToQuantity(unit, movedTotal);
    const sequence = Math.max(0, ...jobs.filter(job => job.date === source.date && job.lineId === toLineId).map(job => job.sequence)) + 1;
    jobs.push({
      ...base,
      id: destinationId,
      lineId: toLineId,
      sequence,
      orderNo: moved.sourceSnapshot.doNo,
      bagCount: source.mode === "bags" ? movedQuantity : null,
      quantityMt: source.mode === "bags" ? Number((movedQuantity * bagWeight / 1_000).toFixed(9)) : movedQuantity,
      status: "pending",
      actualStart: null,
      actualEnd: null,
      binNeedsReview: source.binNeedsReview || source.lineId !== toLineId,
      sourceAllocations: [cloneSourceAllocation(moved)],
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  const affectedLines = new Set([source.lineId, toLineId]);
  for (const lineId of affectedLines) jobs = resequence(jobs, lineId, source.date);
  jobs = compactCalendarManagedReleaseFloors(jobs, state.settings, source.date, affectedLines, nowIso);
  const destination = jobFrom(jobs, destinationId);
  return finalizeMutation(state, jobs, event(
    "job.order-transferred",
    `Transferred order ${moved.sourceSnapshot.doNo} from ${source.lineId} to ${destination.lineId}.`,
    destination.id,
    nowIso,
  ));
}

function requireTransferableOrderBatch(job: Job, role: "source" | "destination"): void {
  if (!isTransferableOrderBatch(job)) {
    throw new Error(`Only an unstarted, unlocked pending ${role} batch without actual output can transfer an order.`);
  }
}

function cloneSourceAllocation(allocation: ReturnType<typeof getJobSourceAllocations>[number]): ReturnType<typeof getJobSourceAllocations>[number] {
  return { ...allocation, sourceSnapshot: { ...allocation.sourceSnapshot } };
}

/** Preview and save use identical native-unit arithmetic, including any unallocated overrun. */
export function orderBatchImpact(state:AppState, ids:readonly string[], evidence:ReadonlySet<string>=new Set()) {
  const selected=new Set(ids);
  return state.jobs.flatMap(job=>{
    if(job.status==='cancelled'||job.status==='completed')return [];
    const rows=getJobSourceAllocations(job);
    const affected=rows.filter(row=>selected.has(row.sourceOrderId));
    if(!affected.length)return [];
    const remaining=rows.filter(row=>!selected.has(row.sourceOrderId));
    const unit=job.mode==='bags'?'Bags':'MT';
    const original=job.mode==='bags'?job.bagCount!:job.quantityMt;
    const scale=(amount:number)=>quantityToScaled(unit,amount,'Order quantity');
    const amount=affected.reduce((n,row)=>n+scale(row.plannedQuantity),0);
    const next=scaledToQuantity(unit,scale(original)-amount);
    if(next<0)throw new Error('Order quantities exceed the batch total.');
    const mt=original?Number((job.quantityMt*next/original).toFixed(9)):0;
    const minutes=(job.quantityMt-mt)*60/getRate(state.settings,job.lineId,job.productCode);
    const protectedCard=!isTransferableOrderBatch(job)||!!(job.positionLocked||job.issue||job.continuationPlan||evidence.has(job.id));
    return [{job,unit,original,next,mt,minutes,protectedCard,remaining,affected}];
  });
}

export function applyOrderBatchImpact(state:AppState, ids:string[], options:import('./dailyImport').ImpactOptions, nowIso:string, evidence:ReadonlySet<string>){
  const impacts=orderBatchImpact(state,ids,evidence);
  if(impacts.some(item=>item.protectedCard)&&!options.acknowledgeProtected)throw new Error('Confirm that protected and started production will remain unchanged.');
  if(!options.batchAction||options.batchAction==='review')return state;
  const remove=options.batchAction==='remove';
  const changes=new Map<string,Job>();
  const compact=new Map<string,Set<LineId>>();
  for(const {job,next,mt,remaining,protectedCard} of impacts){
    if(protectedCard)continue;
    if(remove){
      const lines=compact.get(job.date)??new Set<LineId>();
      lines.add(job.lineId);
      compact.set(job.date,lines);
    }
    if(remove&&!next){
      changes.set(job.id,{...job,status:'cancelled',updatedAt:nowIso});
      continue;
    }
    const {sourceOrderId:_id,sourceOrderVersion:_version,sourceSnapshot:_snapshot,sourceAllocations:_rows,...base}=job;
    if(!remaining.length&&!job.inventoryItemId)throw new Error('Stock conversion requires a linked inventory item. Review this card separately.');
    changes.set(job.id,{...base,
      ...(remaining.length?{sourceAllocations:remaining,orderNo:allocationOrderNo(remaining)}:{orderNo:'Stock replenishment',productionPurpose:'mts' as const}),
      ...(remove?{quantityMt:mt,bagCount:job.mode==='bags'?next:null}:{}),updatedAt:nowIso});
  }
  let jobs=state.jobs.map(job=>changes.get(job.id)??job);
  const fixed=new Set(state.jobs.filter(job=>job.positionLocked||job.issue||evidence.has(job.id)).map(job=>job.id));
  for(const [date,lines] of compact)jobs=compactCalendarManagedReleaseFloors(jobs,state.settings,date,lines,nowIso,fixed);
  return {...state,jobs};
}

function allocationOrderNo(allocations: ReturnType<typeof getJobSourceAllocations>): string {
  return allocations[0].sourceSnapshot.doNo + (allocations.length > 1 ? ` +${allocations.length - 1}` : "");
}

/**
 * Inventory drafts persist their chosen placement in notBefore and mark it as
 * calendar-managed. Once a move changes capacity, restore the true release
 * floor so the scheduler can compact the affected lines. Manual floors and
 * execution history remain fixed.
 */
function compactCalendarManagedReleaseFloors(
  jobs: Job[],
  settings: Settings,
  date: string,
  lineIds: ReadonlySet<LineId>,
  nowIso: string,
  protectedJobIds: ReadonlySet<string> = new Set(),
): Job[] {
  const now = new Date(nowIso).toISOString();
  const today = malaysiaDateAt(now);
  if (date < today) return jobs;
  return jobs.map(job => {
    if (protectedJobIds.has(job.id) || job.date !== date || !lineIds.has(job.lineId) || job.calendarManagedRelease !== true || !job.notBefore
      || job.continuationPlan || !isTransferableOrderBatch(job)) return job;
    const hours = getWorkingHoursForDate(settings, date, job.lineId);
    if (hours.availableHours <= 0) return job;
    const shiftStart = getShiftWindow(hours, date).start;
    const releaseFloor = date === today ? Math.max(shiftStart, Date.parse(now)) : shiftStart;
    const notBefore = new Date(releaseFloor).toISOString();
    return job.notBefore === notBefore ? job : { ...job, notBefore, updatedAt: now };
  });
}

function normalizeCatalogInput(input: CatalogCreateInput): CatalogCreateInput {
  const code = boundedCatalogText(input.code, "Catalog code", 80);
  const description = boundedCatalogText(input.description, "Catalog description", 200);
  if (input.defaultMode !== "bags" && input.defaultMode !== "bulk") {
    throw new Error("Catalog default mode must be bags or bulk.");
  }
  return { code, description, defaultMode: input.defaultMode };
}

function assertUniqueCatalogCode(catalog: CatalogProduct[], code: string, exceptId?: string): void {
  const key = code.toLowerCase();
  if (catalog.some((product) => product.id !== exceptId && product.code.trim().toLowerCase() === key)) {
    throw new Error(`Catalog code ${code} already exists.`);
  }
}

function requireCatalogProduct(state: AppState, productId: string): CatalogProduct {
  const normalizedId = boundedReference(productId, "Catalog product id");
  const product = state.catalog.find((candidate) => candidate.id === normalizedId);
  if (!product) throw new Error(`Catalog product ${normalizedId} was not found.`);
  return product;
}

function cloneCatalogProduct(product: CatalogProduct): CatalogProduct {
  return { ...product };
}

function boundedCatalogText(value: string, label: string, max: number): string {
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  if (trimmed.length > max) throw new Error(`${label} must be ${max} characters or fewer.`);
  return trimmed;
}

function boundedReference(value: string, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  if (trimmed.length > 120) throw new Error(`${label} must be 120 characters or fewer.`);
  return trimmed;
}

function assertFiniteNonnegative(value: number, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a finite number zero or greater.`);
  }
}

function scheduleState(state: AppState): ScheduleResult {
  const byLine: Record<LineId, ScheduledJob[]> = {
    PM1: [],
    PM2: [],
    PM3: [],
    PM4: [],
  };
  const byId = new Map<string, ScheduledJob>();

  for (const lineId of LINE_IDS) {
    const jobs = state.jobs
      .filter(
        (job) =>
          job.lineId === lineId &&
          job.status !== "cancelled" &&
          job.quantityMt > 0,
      )
      .sort(compareJobs);
    const fixed = jobs
      .flatMap((job) => [...(job.lockedSegments ?? []), ...(job.continuationPlan?.segments ?? [])])
      .filter((segment) => segment.lineId === lineId)
      .map((segment) => ({ start: segment.start, end: segment.end }))
      .sort(compareIntervals);
    let cursor: number | null = null;
    let previousJob: Job | null = null;

    for (const job of jobs) {
      const rate = getRate(state.settings, lineId, job.productCode);
      const durationMinutes = (job.quantityMt / rate) * 60;
      const needsChangeover = previousJob !== null && (
        previousJob.sourceOrderId || job.sourceOrderId || previousJob.inventoryItemId || job.inventoryItemId
          ? normalizedProduct(previousJob.productCode) !== normalizedProduct(job.productCode)
          : productFamily(previousJob.productCode) !== productFamily(job.productCode)
      ) || (previousJob !== null && ((previousJob.medication ?? '').trim().toLowerCase() !== (job.medication ?? '').trim().toLowerCase() || (previousJob.fmrOmed ?? '').trim().toLowerCase() !== (job.fmrOmed ?? '').trim().toLowerCase()));
      let segments: ScheduleSegment[] = [];
      let changeoverMinutes = needsChangeover
        ? state.settings.changeoverMinutes
        : 0;

      if (job.lockedSegments && job.lockedSegments.length > 0) {
        if (job.positionLocked) {
          const first = job.lockedSegments[0].start;
          const cleanup = minutesForKind(job.lockedSegments, 'changeover');
          if ((cursor !== null && cursor > first + .001) || cleanup + .0001 < changeoverMinutes)
            throw new Error(lineId+' · '+job.productCode+' is locked. Allow room for the previous batch and changeover, or unlock it first.');
        }
        segments = job.lockedSegments
          .filter((segment) => segment.lineId === lineId)
          .map((segment) => ({ ...segment, jobId: job.id }))
          .sort(compareSegments);
        changeoverMinutes = minutesForKind(segments, "changeover");
      } else {
        const calendar = getWorkingHoursForDate(state.settings, job.date, lineId);
        let phaseCursor = Math.max(
          cursor ?? Number.NEGATIVE_INFINITY,
          businessDayStart(job.date, calendar.dayStart),
          job.notBefore ? Date.parse(job.notBefore) : Number.NEGATIVE_INFINITY,
        );
        if (changeoverMinutes > 0) {
          const changeover = allocateWork(
            state.settings,
            lineId,
            job.id,
            "changeover",
            phaseCursor,
            changeoverMinutes,
            fixed,
            job.date,
          );
          if (changeover) {
            segments.push(...changeover);
            phaseCursor = changeover.at(-1)!.end;
          } else {
            changeoverMinutes = 0;
          }
        }
        const production = allocateWork(
          state.settings,
          lineId,
          job.id,
          "production",
          phaseCursor,
          durationMinutes,
          fixed,
          job.date,
        );
        if (production) segments.push(...production);
      }

      // Continuation capacity is mutable future work, never part of the historical lock.
      // Only the original timeline advances the original card sequence cursor.
      if (job.continuationPlan && !job.lockedSegments?.length) {
        const cutoff = Date.parse(job.continuationPlan.plannedAt);
        segments = segments.filter(segment => segment.start < cutoff)
          .map(segment => ({ ...segment, end: Math.min(segment.end, cutoff) }));
      }
      const originalEnd = maxOrNull(segments.map(segment => segment.end));
      if (originalEnd !== null) cursor = Math.max(cursor ?? originalEnd, originalEnd);
      if (job.continuationPlan) segments.push(...job.continuationPlan.segments.map(segment => ({ ...segment, jobId: job.id })));
      segments.sort(compareSegments);
      const plannedStart = minOrNull(segments.map((segment) => segment.start));
      const plannedEnd = maxOrNull(segments.map((segment) => segment.end));
      const jobCalendar = getWorkingHoursForDate(state.settings, job.date, lineId);
      const businessEnd = businessDayStart(job.date, jobCalendar.dayStart) + jobCalendar.availableHours * 60 * MINUTE_MS;
      const scheduledJob: ScheduledJob = {
        ...cloneJob(job),
        plannedStart,
        plannedEnd,
        durationMinutes,
        rate,
        changeoverMinutes,
        segments,
        overflow: plannedEnd !== null && plannedEnd > businessEnd,
      };
      byLine[lineId].push(scheduledJob);
      byId.set(job.id, scheduledJob);
      previousJob = job;
    }
    const lineSegments = byLine[lineId].flatMap(job => job.segments).sort(compareSegments);
    for (let index = 1; index < lineSegments.length; index += 1) {
      if (lineSegments[index].start < lineSegments[index - 1].end - 0.001) {
        throw new Error(`Schedule on ${lineId} contains overlapping production time.`);
      }
    }
  }

  return { byLine, byId };
}

function allocateWork(
  settings: Settings,
  lineId: LineId,
  jobId: string,
  kind: ScheduleSegment["kind"],
  earliest: number,
  minutes: number,
  fixed: Interval[],
  assignedDate: string,
): ScheduleSegment[] | null {
  if (minutes <= 0) return [];
  let remainingMs = minutes * MINUTE_MS;
  let cursor = earliest;
  let date = assignedDate;
  const segments: ScheduleSegment[] = [];

  for (let searched = 0; searched < MAX_SEARCH_DAYS; searched += 1) {
    const intervals = subtractIntervals(
      getAvailableIntervals(settings, lineId, date),
      fixed,
    );
    for (const interval of intervals) {
      const start = Math.max(cursor, interval.start);
      if (start >= interval.end) continue;
      const usedMs = Math.min(remainingMs, interval.end - start);
      segments.push({
        jobId,
        lineId,
        kind,
        start,
        end: start + usedMs,
      });
      remainingMs -= usedMs;
      cursor = start + usedMs;
      if (remainingMs <= 0.001) return segments;
    }
    date = addDays(date, 1);
    cursor = Math.max(cursor, getShiftWindow(getWorkingHoursForDate(settings, date, lineId), date).start);
  }
  return null;
}

/** Returns the business shift window for settings already selected for an assigned date. */
export function getShiftWindow(settings: Pick<Settings, "dayStart" | "availableHours">, date: string): TimeInterval {
  assertDate(date, "Shift date");
  timeToMinutes(settings.dayStart, "Day start");
  if (!Number.isFinite(settings.availableHours) || settings.availableHours < 0 || settings.availableHours > 24) {
    throw new Error("Available hours must be between 0 and 24.");
  }
  const start = businessDayStart(date, settings.dayStart);
  return { start, end: start + settings.availableHours * 60 * MINUTE_MS };
}

/** Applies dated downtime to a calendar already selected for the assigned job/date. */
export function getAvailableIntervals(
  settings: Settings,
  lineId: LineId,
  date: string,
): TimeInterval[] {
  const hours = getWorkingHoursForDate(settings, date, lineId);
  if (hours.availableHours <= 0) return [];
  const available: Interval[] = [getShiftWindow(hours, date)];
  const downtime = settings.downtime
    .filter(
      (item) => item.date === date && (item.lineId === "all" || item.lineId === lineId),
    )
    .map((item) => downtimeInterval(item, hours.dayStart));
  return subtractIntervals(available, downtime);
}

function downtimeInterval(item: Downtime, dayStart: string): Interval {
  const businessStart = businessDayStart(item.date, dayStart);
  const dayStartMinutes = timeToMinutes(dayStart, "Day start");
  const startClock = timeToMinutes(item.start, "Downtime start");
  const endClock = timeToMinutes(item.end, "Downtime end");
  let startOffset = startClock - dayStartMinutes;
  let endOffset = endClock - dayStartMinutes;
  if (startOffset < 0) startOffset += 24 * 60;
  if (endOffset < 0) endOffset += 24 * 60;
  if (endOffset <= startOffset) endOffset += 24 * 60;
  return {
    start: businessStart + startOffset * MINUTE_MS,
    end: businessStart + endOffset * MINUTE_MS,
  };
}

function subtractIntervals(source: Interval[], blocks: Interval[]): Interval[] {
  let result = source.map((interval) => ({ ...interval }));
  for (const block of blocks.filter(validInterval).sort(compareIntervals)) {
    result = result.flatMap((interval) => {
      if (block.end <= interval.start || block.start >= interval.end) return [interval];
      const pieces: Interval[] = [];
      if (block.start > interval.start) {
        pieces.push({ start: interval.start, end: Math.min(block.start, interval.end) });
      }
      if (block.end < interval.end) {
        pieces.push({ start: Math.max(block.end, interval.start), end: interval.end });
      }
      return pieces.filter(validInterval);
    });
  }
  return result.sort(compareIntervals);
}

function finalizeMutation(
  state: AppState,
  jobs: Job[],
  historyEvent: HistoryEvent,
): AppState {
  const next = withEvent(state, jobs, historyEvent);
  validateFutureDayCollisions(next);
  return next;
}

function validateFutureDayCollisions(state: AppState): void {
  validatePositionLocks(state);
  const scheduled = scheduleState(state);
  for (const lineId of LINE_IDS) {
    const segments = scheduled.byLine[lineId].flatMap(job => job.segments).sort(compareSegments);
    for (let index = 1; index < segments.length; index += 1) {
      if (segments[index].start < segments[index - 1].end - 0.001) {
        throw new Error(`Schedule on ${lineId} contains overlapping production time.`);
      }
    }
  }
}

export function getCalendarForDate(settings: Settings, assignedDate: string): Settings {
  if (settings.calendarHistory?.length) {
    let selected = settings.calendarHistory[0];
    for (let index = 1; index < settings.calendarHistory.length; index += 1) {
      const period = settings.calendarHistory[index];
      if (period.effectiveFrom === null || period.effectiveFrom > assignedDate) break;
      selected = period;
    }
    return { ...settings, dayStart: selected.dayStart, availableHours: selected.availableHours };
  }
  const cutover = settings.calendarCutover;
  if (!cutover || assignedDate >= cutover.effectiveFrom) return settings;
  return { ...settings, dayStart: cutover.priorDayStart, availableHours: cutover.priorAvailableHours };
}

export function getWorkingHoursForDate(settings: Settings, assignedDate: string, lineId: LineId): {
  dayStart: string;
  availableHours: number;
  source: "calendar" | "override";
} {
  assertDate(assignedDate, "Working-hours date");
  assertLineId(lineId);
  const override = settings.workingHoursOverrides?.find(row => row.date === assignedDate && row.lineId === lineId);
  if (override) return { dayStart: override.dayStart, availableHours: override.availableHours, source: "override" };
  const calendar = getCalendarForDate(settings, assignedDate);
  return { dayStart: calendar.dayStart, availableHours: calendar.availableHours, source: "calendar" };
}

function normalizedProduct(value: string): string {
  return value.trim().toLocaleUpperCase("en-US");
}

function normalizeInput(input: JobInput, settings: Settings): JobInput {
  assertDate(input.date, "Job date");
  assertLineId(input.lineId);
  const orderNo = requiredText(input.orderNo, "Order number");
  const productCode = requiredText(input.productCode, "Product code");
  const description = input.description.trim();
  const bin = input.bin.trim();
  const remarks = optionalNote(input.remarks, "Remarks") ?? "";
  if (input.mode !== "bags" && input.mode !== "bulk") {
    throw new Error("Quantity mode must be bags or bulk.");
  }
  if (input.bagCount !== null && (!Number.isFinite(input.bagCount) || input.bagCount < 0)) {
    throw new Error("Bag count must be zero or greater.");
  }
  if (!Number.isFinite(input.quantityMt) || input.quantityMt < 0) {
    throw new Error("Quantity must be zero or greater.");
  }
  if (input.mode === "bags" && input.bagCount === null) {
    throw new Error("Bag count is required for bag quantities.");
  }
  return {
    ...(input.inventoryItemId ? { inventoryItemId: input.inventoryItemId } : {}),
    ...(input.productionPurpose ? { productionPurpose: input.productionPurpose } : {}),
    ...(input.medication !== undefined ? { medication: input.medication.trim() } : {}),
    ...(input.fmrOmed !== undefined ? { fmrOmed: input.fmrOmed.trim() } : {}),
    ...(input.bagWeightKgSnapshot ? { bagWeightKgSnapshot: input.bagWeightKgSnapshot } : {}),
    ...(input.notBefore ? { notBefore: input.notBefore } : {}),
    date: input.date,
    lineId: input.lineId,
    orderNo,
    productCode,
    description,
    bin,
    mode: input.mode,
    bagCount: input.mode === "bags" ? input.bagCount : null,
    quantityMt:
      input.mode === "bags"
        ? quantityFromBags(input.bagCount ?? 0, input.bagWeightKgSnapshot ?? settings.bagWeightKg)
        : input.quantityMt,
    remarks,
  };
}

function validateSettings(settings: Settings, allowCalendarProjectionChange = false): void {
  if (settings.linePreferences) validateLinePreferences(settings.linePreferences);
  requiredText(settings.siteName, "Site name");
  requiredText(settings.timeZone, "Time zone");
  timeToMinutes(settings.dayStart, "Day start");
  if (!Number.isFinite(settings.availableHours) || settings.availableHours < 0 || settings.availableHours > 24) {
    throw new Error("Available hours must be between 0 and 24.");
  }
  if (!Number.isFinite(settings.changeoverMinutes) || settings.changeoverMinutes < 0) {
    throw new Error("Changeover minutes must be zero or greater.");
  }
  if (!Number.isFinite(settings.bagWeightKg) || settings.bagWeightKg <= 0) {
    throw new Error("Bag weight must be greater than zero.");
  }
  for (const lineId of LINE_IDS) {
    if (!Number.isFinite(settings.rates[lineId]) || settings.rates[lineId] <= 0) {
      throw new Error(`Rate for ${lineId} must be greater than zero.`);
    }
  }
  if (!Number.isFinite(settings.slowRatePM2) || settings.slowRatePM2 <= 0) {
    throw new Error("PM2 slow rate must be greater than zero.");
  }
  for (const downtime of settings.downtime) {
    requiredText(downtime.id, "Downtime id");
    assertDate(downtime.date, "Downtime date");
    if (downtime.lineId !== "all") assertLineId(downtime.lineId);
    timeToMinutes(downtime.start, "Downtime start");
    timeToMinutes(downtime.end, "Downtime end");
  }
  if (settings.workingHoursOverrides) {
    if (settings.workingHoursOverrides.length > MAX_WORKING_HOURS_OVERRIDES) throw new Error(`Working-hours overrides cannot contain more than ${MAX_WORKING_HOURS_OVERRIDES} rows.`);
    const identities = new Set<string>();
    for (const row of settings.workingHoursOverrides) {
      assertDate(row.date, "Working-hours override date");
      assertLineId(row.lineId);
      timeToMinutes(row.dayStart, "Working-hours override start");
      if (!Number.isFinite(row.availableHours) || row.availableHours < 0 || row.availableHours > 24) throw new Error("Working-hours override available hours must be between 0 and 24.");
      requiredText(row.reason, "Working-hours override reason");
      if (row.reason.length > MAX_NOTE_LENGTH) throw new Error(`Working-hours override reason cannot exceed ${MAX_NOTE_LENGTH} characters.`);
      assertIsoDateTime(row.activatedAt, "Working-hours override activation time");
      const identity = `${row.date}:${row.lineId}`;
      if (identities.has(identity)) throw new Error(`Working-hours overrides cannot duplicate ${row.lineId} on ${row.date}.`);
      identities.add(identity);
    }
    validateWorkingHoursDoNotOverlap(settings);
  }
  if (settings.calendarCutover) {
    assertDate(settings.calendarCutover.effectiveFrom, "Calendar cutover date");
    timeToMinutes(settings.calendarCutover.priorDayStart, "Prior day start");
    if (!Number.isFinite(settings.calendarCutover.priorAvailableHours) || settings.calendarCutover.priorAvailableHours < 0 || settings.calendarCutover.priorAvailableHours > 24) {
      throw new Error("Prior available hours must be between 0 and 24.");
    }
    assertIsoDateTime(settings.calendarCutover.activatedAt, "Calendar activation time");
  }
  if (settings.calendarHistory) {
    if (settings.calendarCutover) throw new Error("Production settings cannot contain both calendar history and a legacy calendar cutover.");
    if (!settings.calendarHistory.length) throw new Error("Calendar history must contain a baseline period.");
    if (settings.calendarHistory.length > MAX_CALENDAR_PERIODS) throw new Error(`Calendar history cannot contain more than ${MAX_CALENDAR_PERIODS} periods.`);
    for (let index = 0; index < settings.calendarHistory.length; index += 1) {
      const period = settings.calendarHistory[index];
      if (index === 0) {
        if (period.effectiveFrom !== null || period.activatedAt !== null) {
          throw new Error("Calendar history must start with an unactivated baseline period.");
        }
      } else {
        if (period.effectiveFrom === null) throw new Error("Only the calendar baseline may have no effective date.");
        if (period.activatedAt === null) throw new Error("Dated calendar periods require an activation time.");
        assertDate(period.effectiveFrom, "Calendar period date");
        const prior = settings.calendarHistory[index - 1].effectiveFrom;
        if (prior !== null && period.effectiveFrom <= prior) throw new Error("Calendar period dates must be strictly increasing.");
      }
      timeToMinutes(period.dayStart, "Calendar day start");
      if (!Number.isFinite(period.availableHours) || period.availableHours < 0 || period.availableHours > 24) {
        throw new Error("Calendar available hours must be between 0 and 24.");
      }
      if (period.activatedAt !== null) assertIsoDateTime(period.activatedAt, "Calendar activation time");
    }
    const latest = settings.calendarHistory.at(-1)!;
    if (!allowCalendarProjectionChange && (settings.dayStart !== latest.dayStart || settings.availableHours !== latest.availableHours)) {
      throw new Error("Production hours must match the latest calendar period.");
    }
  }
}

function withEvent(
  state: AppState,
  jobs: Job[],
  historyEvent: HistoryEvent,
): AppState {
  return {
    ...state,
    jobs,
    settings: cloneSettings(state.settings),
    events: [...state.events, historyEvent],
  };
}

function event(
  type: string,
  message: string,
  jobId?: string,
  at = new Date().toISOString(),
  changes: HistoryChange[] = [],
): HistoryEvent {
  return {
    id: makeId("event"),
    at,
    type,
    ...(jobId ? { jobId } : {}),
    message,
    ...(changes.length ? { changes } : {}),
  };
}

function resequence(jobs: Job[], lineId: LineId, date: string): Job[] {
  const orderedIds = jobs
    .filter((job) => job.lineId === lineId && job.date === date)
    .sort(compareJobs)
    .map((job) => job.id);
  const sequenceById = new Map(orderedIds.map((id, index) => [id, index + 1]));
  return jobs.map((job) =>
    sequenceById.has(job.id)
      ? { ...job, sequence: sequenceById.get(job.id)! }
      : job,
  );
}

function requireJob(state: AppState, id: string): Job {
  const job = state.jobs.find((candidate) => candidate.id === id);
  if (!job) throw new Error(`Job ${id} was not found.`);
  return job;
}

function jobFrom(jobs: Job[], id: string): Job {
  const job = jobs.find((candidate) => candidate.id === id);
  if (!job) throw new Error(`Job ${id} was not found after mutation.`);
  return job;
}

function withoutPositionFlag(job:Job) {
  const {positionLocked:_pin,...rest}=job;
  return rest;
}

export function setPositionLock(state:AppState,id:string,lock:boolean,nowIso:string):AppState {
  const job=requireJob(state,id);
  if(job.status!=='pending'||job.actualStart||job.continuationPlan||job.actualQuantityMt!=null||!!job.positionLocked===lock)
    throw new Error('Only unstarted production without receipts can change position lock.');
  const scheduled=scheduleState(state).byId.get(id);
  if(!scheduled?.segments.some(s=>s.kind==='production'))throw new Error('Schedule this card before locking it.');
  const changed:Job={...withoutPositionFlag(job),updatedAt:nowIso};
  if(lock){changed.positionLocked=true;changed.lockedSegments=scheduled.segments.map(s=>({...s}));}
  else delete changed.lockedSegments;
  return finalizeMutation(state,state.jobs.map(j=>j.id===id?changed:j),event(
    lock?'job.positionLocked':'job.positionUnlocked',
    (lock?'Locked ':'Unlocked ')+job.productCode+' on '+job.lineId+' · '+job.date,id,nowIso));
}

// Check each saved interval against its actual dated PM window, including overnight shifts.
export function validatePositionLocks(state:AppState) {
  for(const job of state.jobs){
    if(!job.positionLocked)continue;
    const segments=job.lockedSegments??[];
    const message=job.lineId+' · '+job.productCode+' has a locked position. Check working hours, downtime and rate, or unlock it first.';
    if(job.status!=='pending'||job.actualStart||job.continuationPlan||job.actualQuantityMt!=null||!segments.length||
      Math.abs(minutesForKind(segments,'production')-job.quantityMt/getRate(state.settings,job.lineId,job.productCode)*60)>.001)
      throw new Error(message);
    let last=Math.max(businessDayStart(job.date,getWorkingHoursForDate(state.settings,job.date,job.lineId).dayStart),Date.parse(job.notBefore??'1970-01-01'));
    for(const s of segments){
      const date=malaysiaDateAt(new Date(s.start).toISOString());
      if(s.start<last-.001||s.lineId!==job.lineId||s.jobId!==job.id||
        ![date,addDays(date,-1)].some(day=>day>=job.date&&getAvailableIntervals(state.settings,job.lineId,day)
          .some(i=>s.start>=i.start-.001&&s.end<=i.end+.001)))throw new Error(message);
      last=s.end;
    }
  }
}

function requirePending(job: Job, action: string): void {
  if (job.positionLocked && action !== 'start') throw new Error('Unlock the production position before changing this batch.');
  if (job.status !== "pending") {
    const wording: Record<string, string> = {
      edit: "edited",
      move: "moved",
      start: "started",
      cancel: "cancelled",
      combine: "combined",
    };
    throw new Error(`Only a pending job can be ${wording[action] ?? action}.`);
  }
}

function toInput(job: Job): JobInput {
  return {
    ...(job.inventoryItemId ? { inventoryItemId: job.inventoryItemId } : {}),
    ...(job.productionPurpose ? { productionPurpose: job.productionPurpose } : {}),
    ...(job.medication !== undefined ? { medication: job.medication } : {}),
    ...(job.fmrOmed !== undefined ? { fmrOmed: job.fmrOmed } : {}),
    ...(job.bagWeightKgSnapshot ? { bagWeightKgSnapshot: job.bagWeightKgSnapshot } : {}),
    ...(job.notBefore ? { notBefore: job.notBefore } : {}),
    date: job.date,
    lineId: job.lineId,
    orderNo: job.orderNo,
    productCode: job.productCode,
    description: job.description,
    bin: job.bin,
    mode: job.mode,
    bagCount: job.bagCount,
    quantityMt: job.quantityMt,
    remarks: job.remarks,
  };
}

function cloneJob(job: Job): Job {
  return {
    ...job,
    lockedSegments: job.lockedSegments?.map((segment) => ({ ...segment })),
    ...(job.continuationPlan ? { continuationPlan: { ...job.continuationPlan, segments: job.continuationPlan.segments.map(segment => ({ ...segment })) } } : {}),
    ...(job.issue ? { issue: { ...job.issue } } : {}),
    ...(job.pauseIntervals ? { pauseIntervals: job.pauseIntervals.map((pause) => ({ ...pause })) } : {}),
    ...(job.sourceSnapshot ? { sourceSnapshot: { ...job.sourceSnapshot } } : {}),
    ...(job.sourceAllocations ? { sourceAllocations: job.sourceAllocations.map(allocation => ({ ...allocation, sourceSnapshot: { ...allocation.sourceSnapshot } })) } : {}),
  };
}

function cloneSettings(settings: Settings): Settings {
  return {
    ...settings,
    rates: { ...settings.rates },
    ...(settings.linePreferences ? { linePreferences: { ...settings.linePreferences, defaultPreferredLines: [...settings.linePreferences.defaultPreferredLines], rules: settings.linePreferences.rules.map(rule => ({ ...rule, preferredLines: [...rule.preferredLines] })) } } : {}),
    slowProductPrefixes: [...settings.slowProductPrefixes],
    downtime: settings.downtime.map((item) => ({ ...item })),
    ...(settings.workingHoursOverrides ? { workingHoursOverrides: settings.workingHoursOverrides.map(row => ({ ...row })) } : {}),
    ...(settings.calendarHistory ? { calendarHistory: settings.calendarHistory.map(period => ({ ...period })) } : {}),
    ...(settings.calendarCutover ? { calendarCutover: { ...settings.calendarCutover } } : {}),
  };
}

function compactAuditRows(rows: DateLineWorkingHoursOverride[]): string {
  return JSON.stringify(rows.map(({ lineId, dayStart, availableHours, reason }) => ({ lineId, dayStart, availableHours, reason })));
}

function validateWorkingHoursDoNotOverlap(settings: Settings): void {
  const dates = new Set<string>();
  for (const row of settings.workingHoursOverrides ?? []) {
    dates.add(row.date);
    dates.add(addDays(row.date, -1));
    dates.add(addDays(row.date, 1));
  }
  const ordered = [...dates].sort();
  for (const lineId of LINE_IDS) {
    for (let index = 1; index < ordered.length; index += 1) {
      if (addDays(ordered[index - 1], 1) !== ordered[index]) continue;
      const prior = getShiftWindow(getWorkingHoursForDate(settings, ordered[index - 1], lineId), ordered[index - 1]);
      const current = getShiftWindow(getWorkingHoursForDate(settings, ordered[index], lineId), ordered[index]);
      if (prior.end > current.start) throw new Error(`Working hours for ${lineId} overlap between ${ordered[index - 1]} and ${ordered[index]}.`);
    }
  }
}

function materializeCalendarHistory(settings: Settings): CalendarPeriod[] {
  if (settings.calendarHistory?.length) return settings.calendarHistory.map(period => ({ ...period }));
  if (settings.calendarCutover) {
    return [
      {
        effectiveFrom: null,
        dayStart: settings.calendarCutover.priorDayStart,
        availableHours: settings.calendarCutover.priorAvailableHours,
        activatedAt: null,
      },
      {
        effectiveFrom: settings.calendarCutover.effectiveFrom,
        dayStart: settings.dayStart,
        availableHours: settings.availableHours,
        activatedAt: settings.calendarCutover.activatedAt,
      },
    ];
  }
  return [{ effectiveFrom: null, dayStart: settings.dayStart, availableHours: settings.availableHours, activatedAt: null }];
}

function combinedReleaseFloor(jobs: Job[]): Pick<Job, "notBefore"> {
  const floors = jobs.map(job => job.notBefore).filter((value): value is string => value !== undefined);
  return floors.length ? { notBefore: floors.reduce((latest, value) => Date.parse(value) > Date.parse(latest) ? value : latest) } : {};
}

function productFamily(productCode: string): string {
  return productCode.trim().slice(0, 4);
}

function quantityFromBags(bags: number, bagWeightKg: number): number {
  return (bags * bagWeightKg) / 1_000;
}

function businessDayStart(date: string, dayStart: string): number {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = dayStart.split(":").map(Number);
  return (
    Date.UTC(year, month - 1, day, hour, minute, 0, 0) -
    MALAYSIA_OFFSET_MINUTES * MINUTE_MS
  );
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + days, 12, 0, 0, 0));
  return formatUtcDate(result);
}

function formatUtcDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function malaysiaDateAt(nowIso: string): string {
  return formatUtcDate(new Date(Date.parse(nowIso) + MALAYSIA_OFFSET_MINUTES * MINUTE_MS));
}

function timeToMinutes(value: string, label: string): number {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error(`${label} must use HH:mm in 24-hour time.`);
  }
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function assertDate(value: string, label: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} must use YYYY-MM-DD.`);
  }
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day, 12, 0, 0, 0));
  if (formatUtcDate(parsed) !== value) {
    throw new Error(`${label} is not a valid calendar date.`);
  }
}

function assertLineId(value: string): asserts value is LineId {
  if (!LINE_IDS.includes(value as LineId)) {
    throw new Error(`Unknown production line: ${value}.`);
  }
}

function assertIsoDateTime(value: string, label: string): void {
  if (!value || !Number.isFinite(new Date(value).getTime())) {
    throw new Error(`${label} must be a valid date and time.`);
  }
}

function requiredText(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} is required.`);
  return trimmed;
}

function optionalNote(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > MAX_NOTE_LENGTH) {
    throw new Error(`${label} must be ${MAX_NOTE_LENGTH} characters or fewer.`);
  }
  return trimmed || undefined;
}

function assertActualQuantity(value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("Actual quantity must be a finite number zero or greater.");
  }
}

function formatMt(value: number): string {
  const rounded = Math.round(value * 1_000) / 1_000;
  return `${Object.is(rounded, -0) ? 0 : rounded} MT`;
}

function formatSignedMt(value: number): string {
  const rounded = Math.round(value * 1_000) / 1_000;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return `${normalized > 0 ? "+" : ""}${normalized} MT`;
}

function makeId(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${random}`;
}

function compareJobs(a: Job, b: Job): number {
  return (
    a.date.localeCompare(b.date) ||
    a.sequence - b.sequence ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.id.localeCompare(b.id)
  );
}

function compareIntervals(a: Interval, b: Interval): number {
  return a.start - b.start || a.end - b.end;
}

function compareSegments(a: ScheduleSegment, b: ScheduleSegment): number {
  return a.start - b.start || a.end - b.end;
}

function sameScheduleSegments(left: ScheduleSegment[], right: ScheduleSegment[]): boolean {
  const normalize = (segments: ScheduleSegment[]) => segments.map(({ lineId, kind, start, end }) => ({ lineId, kind, start, end }))
    .sort((a, b) => a.start - b.start || a.end - b.end || a.lineId.localeCompare(b.lineId) || a.kind.localeCompare(b.kind));
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

function validInterval(interval: Interval): boolean {
  return Number.isFinite(interval.start) && Number.isFinite(interval.end) && interval.end > interval.start;
}

function minutesForKind(
  segments: ScheduleSegment[],
  kind: ScheduleSegment["kind"],
): number {
  return segments
    .filter((segment) => segment.kind === kind)
    .reduce((sum, segment) => sum + (segment.end - segment.start) / MINUTE_MS, 0);
}

function overlapMinutes(
  startA: number,
  endA: number,
  startB: number,
  endB: number,
): number {
  return Math.max(0, Math.min(endA, endB) - Math.max(startA, startB)) / MINUTE_MS;
}

function minOrNull(values: number[]): number | null {
  return values.length > 0 ? Math.min(...values) : null;
}

function maxOrNull(values: number[]): number | null {
  return values.length > 0 ? Math.max(...values) : null;
}
