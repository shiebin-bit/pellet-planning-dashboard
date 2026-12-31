export const LINE_IDS = ["PM1", "PM2", "PM3", "PM4"] as const;

export type LineId = (typeof LINE_IDS)[number];
export type JobStatus = "pending" | "running" | "completed" | "cancelled";
export type QuantityMode = "bags" | "bulk";

export interface CatalogProduct {
  id: string;
  code: string;
  description: string;
  defaultMode: QuantityMode;
  active: boolean;
}

export interface ScheduleSegment {
  jobId: string;
  lineId: LineId;
  kind: "production" | "changeover";
  start: number;
  end: number;
}

export interface ProductionPause {
  pausedAt: string;
  resumedAt: string | null;
  reason: string;
}

export interface SourceOrderSnapshot {
  actualBags?: number;
  actualMt?: number; // Sales-confirmed demand when the batch was planned
  doNo: string;
  materialCode: string;
  description: string;
  quantity: number;
  unit: "MT" | "Bags";
  deliveryDate?: string;
  soldToParty?: string;
  shipToParty?: string;
}

/** A source-order share of one physical production run. Quantity uses sourceSnapshot.unit. */
export interface JobSourceAllocation {
  sourceOrderId: string;
  sourceOrderVersion: number;
  sourceSnapshot: SourceOrderSnapshot;
  plannedQuantity: number;
}

export interface Job {
  /** Immediate parent retained as a cancelled record when a pending card is split. */
  derivedFromJobId?: string;
  inventoryItemId?: string;
  medication?: string;
  fmrOmed?: string;
  productionPurpose?: "mto" | "mts";
  notBefore?: string;
  /** Server-owned provenance for inventory drafts whose release floor may follow calendar edits. */
  calendarManagedRelease?: boolean;
  id: string;
  date: string;
  lineId: LineId;
  sequence: number;
  orderNo: string;
  productCode: string;
  description: string;
  bin: string;
  mode: QuantityMode;
  bagCount: number | null;
  quantityMt: number;
  status: JobStatus;
  remarks: string;
  actualStart: string | null;
  actualEnd: string | null;
  actualQuantityMt?: number | null;
  completionNote?: string;
  binNeedsReview: boolean;
  createdAt: string;
  updatedAt: string;
  /** An operator pinned this pending batch. Start converts it to the normal execution lock. */
  positionLocked?: true;
  lockedSegments?: ScheduleSegment[];
  /** Server projection of separately persisted future continuation capacity. */
  continuationPlan?: {
    remainingQuantityMt: number;
    plannedAt: string;
    segments: ScheduleSegment[];
  };
  issue?: {
    reason: string;
    reportedAt: string;
  };
  pauseIntervals?: ProductionPause[];
  sourceOrderId?: string;
  sourceOrderVersion?: number;
  sourceSnapshot?: SourceOrderSnapshot;
  sourceAllocations?: JobSourceAllocation[];
  bagWeightKgSnapshot?: number;
}

export interface JobInput {
  inventoryItemId?: string;
  medication?: string;
  fmrOmed?: string;
  productionPurpose?: "mto" | "mts";
  bagWeightKgSnapshot?: number;
  notBefore?: string;
  date: string;
  lineId: LineId;
  orderNo: string;
  productCode: string;
  description: string;
  bin: string;
  mode: QuantityMode;
  bagCount: number | null;
  quantityMt: number;
  remarks: string;
}

export interface Downtime {
  id: string;
  date: string;
  lineId: LineId | "all";
  start: string;
  end: string;
  reason: string;
}

export interface CalendarPeriod {
  /** Null is the baseline calendar used before the first dated change. */
  effectiveFrom: string | null;
  dayStart: string;
  availableHours: number;
  /** Null is reserved for the baseline retained from legacy settings. */
  activatedAt: string | null;
}

/** One line's working window for one planning date. Omitted lines inherit the dated global calendar. */
export interface DateLineWorkingHoursOverride {
  date: string;
  lineId: LineId;
  dayStart: string;
  availableHours: number;
  reason: string;
  /** Trusted server time for audit/recovery; clients cannot supply this through the replace command. */
  activatedAt: string;
}

export interface Settings {
  linePreferences?: import('./linePreferences').LinePreferences;
  siteName: string;
  timeZone: string;
  dayStart: string;
  availableHours: number;
  changeoverMinutes: number;
  bagWeightKg: number;
  rates: Record<LineId, number>;
  slowProductPrefixes: string[];
  slowRatePM2: number;
  downtime: Downtime[];
  workingHoursOverrides?: DateLineWorkingHoursOverride[];
  calendarHistory?: CalendarPeriod[];
  /** Legacy read compatibility. New calendar edits materialize calendarHistory instead. */
  calendarCutover?: {
    effectiveFrom: string;
    priorDayStart: string;
    priorAvailableHours: number;
    activatedAt: string;
  };
}

export interface HistoryEvent {
  id: string;
  at: string;
  type: string;
  jobId?: string;
  message: string;
  changes?: HistoryChange[];
}

export type HistoryChangeValue = string | number | boolean | null;

export interface HistoryChange {
  field: string;
  before: HistoryChangeValue;
  after: HistoryChangeValue;
}

export interface AppState {
  schemaVersion: 2;
  catalog: CatalogProduct[];
  jobs: Job[];
  settings: Settings;
  events: HistoryEvent[];
}

export interface ScheduledJob extends Job {
  plannedStart: number | null;
  plannedEnd: number | null;
  durationMinutes: number;
  rate: number;
  changeoverMinutes: number;
  segments: ScheduleSegment[];
  overflow: boolean;
}

export interface LineSchedule {
  lineId: LineId;
  jobs: ScheduledJob[];
  segments: ScheduleSegment[];
  workingWindow: { start: number; end: number; source: "calendar" | "override" };
  availableMinutes: number;
  productionMinutes: number;
  changeoverMinutes: number;
  utilisation: number | null;
  plannedMt: number;
  totalProductionMinutes: number;
  overflowMinutes: number;
  finishAt: number | null;
}

export interface Board {
  date: string;
  start: number;
  end: number;
  lines: LineSchedule[];
  backlog: Job[];
}
