import { describe, expect, it } from 'vitest';
import { createEmptyState } from './defaults';
import { planInventoryDraft } from './inventoryPlanner';
import { projectInventoryDraft } from './draftBulkAdjustment';
import { summarizeDraftProduction } from './draftProductionSummary';
import { draftReviewOrders } from './draftOrderReview';
import type { InventoryOrderProgress, InventoryPlanningDemandRow } from './inventoryTypes';

const date = '2026-12-10', now = '2026-12-09T00:00:00Z';
const demand = (patch: Partial<InventoryPlanningDemandRow>): InventoryPlanningDemandRow => ({ key: 'bags', itemId: 'bags', materialCode: 'QA-DEMO', description: 'Fictional feed', unit: 'Bags', bagWeightKg: 25, strategy: 'mto', purpose: 'mto', sourceOrderId: 'order-bags', orderNo: 'QA-BAGS', dueDate: date, notBefore: `${date}T07:00:00+08:00`, sourceAllocationQuantity: 80, quantity: 100, medication: '', fmrOmed: '', ...patch });

describe('edited draft production summary', () => {
  it('separates order allocations, deliberate extra and stock; recalculates deficits and finish after edits', () => {
    const state = createEmptyState();
    const preview = planInventoryDraft(state, [demand({}), demand({ key: 'stock', itemId: 'stock', materialCode: 'QA-STOCK', unit: 'MT', bagWeightKg: null, sourceOrderId: null, sourceAllocationQuantity: undefined, purpose: 'mts', quantity: 60 })], { fromDate: date, toDate: date }, 1, now);
    const original = structuredClone(preview);
    const projection = projectInventoryDraft(state, preview, preview.jobs);
    const summary = summarizeDraftProduction(preview, preview.jobs, projection.byId);
    expect(summary).toMatchObject({ orderMt: 2, stockMt: 60.5, unplannedOrderMt: 0 });
    const order = preview.jobs.find(job => job.sourceOrderId === 'order-bags')!;
    expect(summary.lastOrderEnd).toBe(projection.byId.get(order.draftId)!.plannedEnd);
    const edited = preview.jobs.map(job => job.draftId === order.draftId ? { ...job, date: '2026-12-11', quantity: 50, sourceAllocations: job.sourceAllocations!.map(row => ({ ...row, plannedQuantity: 50 })), notBefore: '2026-12-11T07:00:00+08:00' } : job);
    const changed = projectInventoryDraft(state, preview, edited);
    const updated = summarizeDraftProduction(preview, edited, changed.byId);
    expect(updated).toMatchObject({ orderMt: 1.25, stockMt: 60, unplannedOrderMt: 0.75 });
    expect(updated.lastOrderEnd).toBeGreaterThan(summary.lastOrderEnd!);
    expect(preview).toEqual(original);
  });
});

it('keeps selected-date review blocks visible without treating held or covered orders as missing production', () => {
  const order: InventoryOrderProgress = { sourceOrderId: 'review', itemId: 'item', doNo: 'QA-REVIEW', materialCode: 'QA-DEMO', description: 'Fictional order', dueDate: date, unit: 'Bags', medication: '', fmrOmed: '', ordered: 100, produced: 0, delivered: 0, reserved: 0, orderNeed: 100, scheduledUnreceived: 0, netToPlan: 100, historicalStatus: 'pending', needsReview: true, planningControl: 'active', useExistingStock: true };
  expect(draftReviewOrders([order, { ...order, sourceOrderId: 'later', dueDate: '2026-12-11' }, { ...order, sourceOrderId: 'held', planningControl: 'hold' }, { ...order, sourceOrderId: 'covered', netToPlan: 0 }], [date])).toEqual([order]);
});
