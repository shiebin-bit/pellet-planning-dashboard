import type { LineId } from './types';

export const HANDOVER_CATEGORIES = ['unfinished', 'machine', 'reminder'] as const;
export type HandoverCategory = typeof HANDOVER_CATEGORIES[number];

export interface HandoverNote {
  id: string;
  shiftDate: string;
  category: HandoverCategory;
  note: string;
  lineId: LineId | null;
  jobId: string | null;
  sourceOrderId: string | null;
  jobLabelSnapshot: string | null;
  orderLabelSnapshot: string | null;
  createdAt: string;
  createdByUsername: string;
  resolvedAt: string | null;
  resolvedByUsername: string | null;
}

export interface ShiftItem {kind:'card'|'note';id:string;label:string}
export interface Transfer {
  id:string;date:string;submittedAt:string;submittedBy:string;items:ShiftItem[];
  acknowledgedAt:string|null;acknowledgedBy:string|null;
}
export interface PortableHandoverData { notes: HandoverNote[]; transfers?:Transfer[] }

export interface HandoverListResponse {
  revision: number;
  notes: HandoverNote[];
  total: number;
  page: number;
  pageSize: number;
}

export function validatePortableHandoverData(value: unknown): PortableHandoverData {
  const root = record(value, 'backup.handoverNotes');
  exact(root, 'transfers' in root?['notes','transfers']:['notes'], 'backup.handoverNotes');
  if (!Array.isArray(root.notes) || root.notes.length > 100_000) throw new Error('backup.handoverNotes.notes is invalid.');
  const ids = new Set<string>();
  const notes = root.notes.map((value, index) => {
    const path = `backup.handoverNotes.notes[${index}]`;
    const row = record(value, path);
    exact(row, ['id','shiftDate','category','note','lineId','jobId','sourceOrderId','jobLabelSnapshot','orderLabelSnapshot','createdAt','createdByUsername','resolvedAt','resolvedByUsername'], path);
    const id = requiredText(row.id, `${path}.id`, 200);
    if (ids.has(id)) throw new Error('backup.handoverNotes.notes contains duplicate ids.');
    ids.add(id);
    if (!HANDOVER_CATEGORIES.includes(row.category as HandoverCategory)) throw new Error(`${path}.category is invalid.`);
    const createdAt = timestamp(row.createdAt, `${path}.createdAt`);
    const resolvedAt = nullableTimestamp(row.resolvedAt, `${path}.resolvedAt`);
    const resolvedByUsername = nullableText(row.resolvedByUsername, `${path}.resolvedByUsername`, 200);
    if ((resolvedAt === null) !== (resolvedByUsername === null)) throw new Error(`${path} resolution fields must both be null or both be present.`);
    if (resolvedAt !== null && Date.parse(resolvedAt) < Date.parse(createdAt)) throw new Error(`${path}.resolvedAt cannot be before createdAt.`);
    return {
      id,
      shiftDate: date(row.shiftDate, `${path}.shiftDate`),
      category: row.category as HandoverCategory,
      note: requiredText(row.note, `${path}.note`, 2_000),
      lineId: nullableLine(row.lineId, `${path}.lineId`),
      jobId: nullableText(row.jobId, `${path}.jobId`, 200),
      sourceOrderId: nullableText(row.sourceOrderId, `${path}.sourceOrderId`, 200),
      jobLabelSnapshot: nullableText(row.jobLabelSnapshot, `${path}.jobLabelSnapshot`, 500),
      orderLabelSnapshot: nullableText(row.orderLabelSnapshot, `${path}.orderLabelSnapshot`, 500),
      createdAt,
      createdByUsername: requiredText(row.createdByUsername, `${path}.createdByUsername`, 200),
      resolvedAt,
      resolvedByUsername,
    };
  });
  if(!('transfers' in root))return {notes};
  if(!Array.isArray(root.transfers)||root.transfers.length>100000)throw new Error('Invalid shift history.');
  const transfers=root.transfers.map(value=>{
    const t=record(value,'transfer');
    exact(t,['id','date','submittedAt','submittedBy','items','acknowledgedAt','acknowledgedBy'],'transfer');
    const submittedAt=timestamp(t.submittedAt,'submittedAt'),acknowledgedAt=nullableTimestamp(t.acknowledgedAt,'acknowledgedAt');
    const acknowledgedBy=nullableText(t.acknowledgedBy,'acknowledgedBy',200);
    if((acknowledgedAt===null)!==(acknowledgedBy===null)||(acknowledgedAt&&acknowledgedAt<submittedAt))throw new Error('Invalid shift acknowledgement.');
    if(!Array.isArray(t.items)||t.items.length>100000)throw new Error('Invalid shift contents.');
    const items=t.items.map((v):ShiftItem=>{
      const r=record(v,'handover item');
      if(r.kind!=='card'&&r.kind!=='note')throw new Error('Invalid handover item.');
      return {kind:r.kind,id:requiredText(r.id,'handover item',200),label:requiredText(r.label,'handover description',3000)};
    });
    return {id:requiredText(t.id,'transfer.id',200),date:date(t.date,'transfer.date'),submittedAt,submittedBy:requiredText(t.submittedBy,'submittedBy',200),items,acknowledgedAt,acknowledgedBy};
  });
  return {notes,transfers};
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} must be an object.`);
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, keys: string[], path: string) {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) if (!expected.has(key)) throw new Error(`${path}.${key} is not supported.`);
  for (const key of keys) if (!(key in value)) throw new Error(`${path}.${key} is required.`);
}
function requiredText(value: unknown, path: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`${path} must be non-blank text of ${max} characters or fewer.`);
  return value;
}
function nullableText(value: unknown, path: string, max: number): string | null {
  if (value === null) return null;
  return requiredText(value, path, max);
}
function date(value: unknown, path: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${path} must use YYYY-MM-DD.`);
  const [year, month, day] = value.split('-').map(Number);
  if (new Date(Date.UTC(year, month - 1, day, 12)).toISOString().slice(0, 10) !== value) throw new Error(`${path} must be a valid date.`);
  return value;
}
function timestamp(value: unknown, path: string): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error(`${path} must be a valid timestamp.`);
  return new Date(value).toISOString();
}
function nullableTimestamp(value: unknown, path: string): string | null { return value === null ? null : timestamp(value, path); }
function nullableLine(value: unknown, path: string): LineId | null {
  if (value === null) return null;
  if (value !== 'PM1' && value !== 'PM2' && value !== 'PM3' && value !== 'PM4') throw new Error(`${path} is invalid.`);
  return value;
}
