import type { InventoryOrderProgress } from './inventoryTypes';

/** A review block stays visible even though the order cannot be selected for auto-planning. */
export function isDraftReviewOrder(order: InventoryOrderProgress): boolean {
  return order.historicalStatus === 'pending' && order.netToPlan > 0
    && order.planningControl !== 'hold' && order.planningControl !== 'cancel'
    && (order.needsReview || order.planningControl === 'review');
}

export function draftReviewOrders(orders: readonly InventoryOrderProgress[], issueDates: readonly string[]) {
  const dates = new Set(issueDates);
  return orders.filter(order => dates.has(order.dueDate) && isDraftReviewOrder(order));
}
