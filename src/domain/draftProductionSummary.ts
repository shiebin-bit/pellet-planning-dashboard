import type { InventoryDraftJob, InventoryDraftPreview } from './inventoryTypes';
import type { ScheduledJob } from './types';

export function summarizeDraftProduction(preview: InventoryDraftPreview, jobs: readonly InventoryDraftJob[], byId: ReadonlyMap<string, ScheduledJob>) {
  let orderMt = 0, stockMt = 0, unplannedOrderMt = 0;
  let lastOrderEnd: number | null = null;
  const allocated = new Map<string, number>();
  for (const job of jobs) {
    const mtPerUnit = job.unit === 'Bags' ? (job.bagWeightKg ?? 0) / 1000 : 1;
    const allocations = job.sourceAllocations ?? (job.sourceOrderId ? [{ sourceOrderId: job.sourceOrderId, plannedQuantity: job.quantity }] : []);
    for (const row of allocations) allocated.set(row.sourceOrderId, (allocated.get(row.sourceOrderId) ?? 0) + row.plannedQuantity);
    const assigned = Math.max(0, Math.min(job.quantity, allocations.reduce((sum, row) => sum + row.plannedQuantity, 0)));
    orderMt += assigned * mtPerUnit;
    stockMt += Math.max(0, job.quantity - assigned) * mtPerUnit;
    const end = byId.get(job.draftId)?.plannedEnd;
    if (assigned > 0 && end != null) lastOrderEnd = Math.max(lastOrderEnd ?? end, end);
  }
  for (const demand of preview.demand) {
    if (!demand.sourceOrderId) continue;
    const remaining = Math.max(0, (demand.sourceAllocationQuantity ?? demand.quantity) - (allocated.get(demand.sourceOrderId) ?? 0));
    unplannedOrderMt += remaining * (demand.unit === 'Bags' ? (demand.bagWeightKg ?? 0) / 1000 : 1);
  }
  return { orderMt, stockMt, unplannedOrderMt, lastOrderEnd };
}
