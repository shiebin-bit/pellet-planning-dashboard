import { authFetch } from './authFetch';
import type { InventorySnapshot, InventoryOrderProgressSnapshot, InventoryDailyStockRow, InventoryOrderJournalRow, InventoryDraftPreview, InventoryDraftRequest, InventoryLedgerEntry } from '../domain/inventoryTypes';
import type { DailyImportPreview, DailyReportInput } from '../domain/dailyImport';

export async function inventoryRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await authFetch(path, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'Inventory request failed.');
  return data as T;
}
export const readInventory = () => inventoryRequest<InventorySnapshot>('/api/inventory');
export const readProductionSummary = (date: string) => inventoryRequest<import('../domain/inventoryTypes').InventoryProductionSummary>(`/api/inventory/production-summary?date=${encodeURIComponent(date)}`);
export const readJobProduction = (jobId: string) => inventoryRequest<{total:number;unit:string;orderTotals?:Array<{sourceOrderId:string|null;total:number}>}>(`/api/inventory/jobs/${encodeURIComponent(jobId)}/production`);
export const readInventoryOrders = () => inventoryRequest<InventoryOrderProgressSnapshot>('/api/inventory/orders');
export const readDailyStock = (date: string) => inventoryRequest<InventoryDailyStockRow[]>(`/api/inventory/daily?date=${encodeURIComponent(date)}`);
export const readOrderJournal = (id: string) => inventoryRequest<InventoryOrderJournalRow[]>(`/api/inventory/orders/${encodeURIComponent(id)}/journal`);
export const readLedger = (itemId: string) => inventoryRequest<InventoryLedgerEntry[]>(`/api/inventory/ledger?itemId=${encodeURIComponent(itemId)}`);
export const previewInventoryDraft = (request: InventoryDraftRequest) => inventoryRequest<InventoryDraftPreview>('/api/inventory/draft', request);
export const previewDailyReports = (reports: DailyReportInput[]) => inventoryRequest<DailyImportPreview>('/api/inventory/daily-import/preview', { reports:reports.map(report=>({fileName:report.fileName,digest:report.digest,sheetName:report.sheetName,asOfDate:report.asOfDate,stockRows:report.stockRows})) });
