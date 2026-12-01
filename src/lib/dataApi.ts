import { authFetch } from './authFetch';
import { ApiError } from './api';
import type { SourceImportInput, SourceImportPreviewContext, SourceImportPreview, SourceImportReview, SourceImportReviewPage, SourceImportReviewStatus, SourceOrderDetail, SourceOrderPage } from '../domain/sourceTypes';
import type { SourceOrderObservation } from '../domain/dailyImport';

export async function dataRequest<T>(path: string, body?: unknown): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await authFetch(path, {
      method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal: controller.signal,
      headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    if (!response.ok) throw new ApiError(data.error?.message || 'The request failed.', data.error?.code || 'REQUEST_FAILED', data.workspace);
    return data as T;
  } finally { clearTimeout(timeout); }
}
export const readSourceOrders = (query: URLSearchParams) => dataRequest<SourceOrderPage>('/api/data?' + query);
export const readSourceOrder = (id: string) => dataRequest<SourceOrderDetail>('/api/data/' + encodeURIComponent(id));
export const readSourceObservations = (id: string) => dataRequest<SourceOrderObservation[]>('/api/data/' + encodeURIComponent(id) + '/observations');
export const previewSourceImport = (input: SourceImportInput, context?: SourceImportPreviewContext) => dataRequest<SourceImportPreview>('/api/data/preview', context ? {input, context} : input);
/** targetIssueDate is the inclusive lower bound; all later dates are eligible too. */
export interface SapImportContext {asOfDate:string;targetIssueDate:string;timeZone:'Asia/Kuala_Lumpur';revision:number}
export const readSapImportContext=()=>dataRequest<SapImportContext>('/api/data/import-context');
export interface ImportBatchOption { id: string; fileName: string; asOfDate: string; importedAt: string; rowCount: number }
export const readImportBatches = () => dataRequest<ImportBatchOption[]>('/api/data/imports');
export const readSourceImportReviews = (status: SourceImportReviewStatus, page: number) =>
  dataRequest<SourceImportReviewPage>(`/api/data/reviews?status=${encodeURIComponent(status)}&page=${page}`);
export const readSourceImportReview = (id: string) => dataRequest<SourceImportReview>('/api/data/reviews/' + encodeURIComponent(id));
