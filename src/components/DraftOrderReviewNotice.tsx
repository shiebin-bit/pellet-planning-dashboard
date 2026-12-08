import type { InventoryOrderProgress } from '../domain/inventoryTypes';
import { dateLabel, numberLabel } from '../lib/format';

export function DraftOrderReviewNotice({ orders, disabled, onReview }: {
  orders: readonly InventoryOrderProgress[]; disabled: boolean; onReview: () => void;
}) {
  if (!orders.length) return null;
  const bags = orders.filter(order => order.unit === 'Bags').reduce((sum, order) => sum + order.netToPlan, 0);
  const mt = orders.filter(order => order.unit === 'MT').reduce((sum, order) => sum + order.netToPlan, 0);
  const quantity = [bags ? `${numberLabel(bags, 0)} Bags` : '', mt ? `${numberLabel(mt, 3)} MT` : ''].filter(Boolean).join(' / ');
  return <section className="notice warning draft-order-review" aria-label="Orders needing review" role="status">
    <strong>{orders.length} selected-date {orders.length === 1 ? 'order needs' : 'orders need'} review · {quantity} not included</strong>
    <p>These orders are excluded from automatic planning. Check their product setup and order details before releasing them.</p>
    <details><summary>Show excluded orders and reasons</summary><ul>{orders.map(order => <li key={order.sourceOrderId}><strong>DO {order.doNo} · {order.description}</strong><span>Issue {dateLabel(order.dueDate, true)} · {numberLabel(order.netToPlan, order.unit === 'Bags' ? 0 : 3)} {order.unit}</span><span>{order.planningControlReason || 'Product or order configuration requires review.'}</span></li>)}</ul></details>
    <button type="button" className="text-link" disabled={disabled} onClick={onReview}>Open Orders to review</button>
  </section>;
}
