import { useEffect, useState } from 'react';
import { getJobSourceAllocations } from '../domain/jobSources';
import type { SourceOrderDetail } from '../domain/sourceTypes';
import { readInventoryOrders } from '../lib/inventoryApi';
import { useWorkspace } from '../lib/workspace';
import { DetailDialog } from './DetailDialog';

export function EditOrder({
  order,
  close,
  saved,
}: {
  order: SourceOrderDetail;
  close: () => void;
  saved: () => void;
}) {
  const { state, revision, commit, mutationLocked, hasConflict } = useWorkspace();
  const [base] = useState(revision ?? -1);
  const [sold, setSold] = useState(order.soldToParty);
  const [ship, setShip] = useState(order.shipToParty);
  const [issueDate, setDate] = useState(order.deliveryDate);
  const [notes, setNotes] = useState(order.manualNotes);
  const [reason, setReason] = useState('');
  const sap = (order.orderContext?.origin ?? 'SAP') === 'SAP';
  const bags = order.unit === 'Bags';
  const bulk = sap && !bags;
  const original = bulk ? order.orderContext?.actualMt ?? null : order.orderContext?.actualBags ?? order.quantity;
  const [amount, setAmount] = useState(String(original ?? ''));
  const [confirmed, setConfirmed] = useState(false);
  const [impact, setImpact] = useState('');
  const [locked, setLocked] = useState(true);
  const [failure, setFailure] = useState('');
  const quantity = amount === '' ? null : Number(amount);
  const emptyAllowed = bulk && original === null;
  const invalid = quantity === null ? !emptyAllowed :
    !(bags ? /^\d+$/ : /^\d+(\.\d{1,3})?$/).test(amount) ||
    quantity <= 0 || !Number.isSafeInteger(Math.round(quantity * 1000));
  const above = bulk && !invalid && quantity !== null && quantity > order.quantity;
  const links = state.jobs.filter(
    (j) => j.status !== 'cancelled' && getJobSourceAllocations(j).some((a) => a.sourceOrderId === order.id),
  );
  useEffect(() => {
    let active = true;
    readInventoryOrders()
      .then((data) => {
        if (!active) return;
        const p = data.orders.find((r) => r.sourceOrderId === order.id);
        if (!p || data.revision !== base) {
          setImpact('Reopen the order to review current inventory.');
          return;
        }
        const blocked =
          p.produced > 0 ||
          p.delivered > 0 ||
          p.historicalStatus !== 'pending' ||
          p.planningControl === 'cancel' ||
          order.deliveryStatus === 'delivered' ||
          links.some((j) => j.status !== 'pending');
        setLocked(blocked);
        setImpact(
          blocked
            ? 'Locked by production, dispatch or closure. Check the order journal.'
            : p.reserved +
                ' ' +
                p.unit +
                ' reserved · ' +
                p.scheduledUnreceived +
                ' ' +
                p.unit +
                ' scheduled. Recalculating reservations may affect other orders for this product.',
        );
      })
      .catch(() => {
        if (active) setImpact('Could not check reservations. Reopen the order.');
      });
    return () => {
      active = false;
    };
  }, [order.id, base]);
  const stale = revision !== base || hasConflict;
  const scheduled = links.length > 0 && quantity !== original && !above;
  const changed =
    quantity !== original ||
    sold !== order.soldToParty ||
    ship !== order.shipToParty ||
    issueDate !== order.deliveryDate ||
    notes !== order.manualNotes;
  const closeSafe = () => {
    if (!changed || window.confirm('Discard unsaved order changes?')) close();
  };
  return (
    <DetailDialog
      title="Edit order"
      subtitle={order.doNo + ' · ' + order.materialCode + ' · v' + order.version}
      onClose={closeSafe}
      closeLabel="Close edit order"
    >
      <form
        className="order-correction"
        onSubmit={async (e) => {
          e.preventDefault();
          if (locked || stale || mutationLocked || scheduled || invalid || !changed || !confirmed || !reason.trim()) return;
          setFailure('');
          if (
            await commit(
              {
                type: 'data.editOrder',
                revision: base,
                version: order.version,
                sourceOrderId: order.id,
                sold,
                ship,
                issueDate,
                notes,
                actualMt: bulk ? quantity : null,
                ...(!bulk && quantity !== null && quantity !== original ? { quantity } : {}),
                reason,
                confirmed,
              },
              above ? 'Sent for review. No order changes applied.' : 'Order changes saved.',
            )
          )
            saved();
          else
            setFailure('Changes were not confirmed. Review the message and current order before retrying.');
        }}
      >
        <div className="notice">
          {impact || 'Checking reservations…'}
          {links.length > 0 && (
            <p>
              Linked cards: {links.map((j) => j.lineId + ' ' + j.date).join(', ')}. Saved snapshots will stay
              unchanged. Review date changes on the board. Remove unstarted allocations before changing
              demand.
            </p>
          )}
        </div>
        {stale && <p role="alert">Workspace changed. Reopen this order to compare the latest values.</p>}
        <fieldset
          disabled={locked || stale || mutationLocked}
          onChange={(e) => {
            if ((e.target as HTMLElement).getAttribute('type') !== 'checkbox') setConfirmed(false);
          }}
        >
          <div className="order-confirmation">
            <label className="field">
              {sap ? 'Actual Quantity' : 'Quantity'} ({order.unit})
              <input
                inputMode={bags ? 'numeric' : 'decimal'}
                placeholder={emptyAllowed ? 'Pending Confirmation' : undefined}
                required={!emptyAllowed}
                aria-invalid={invalid || scheduled}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <div>
              {sap && <>{bulk ? 'SAP maximum' : 'Original SAP quantity'} <strong>{order.quantity} {order.unit}</strong><br /></>}
              Effective planning{' '}
              <strong>
                {invalid || above || scheduled ? 'Unchanged' : quantity === null ? 'Pending Confirmation' : quantity + ' ' + order.unit}
              </strong>
            </div>
            <small>
              {bulk && 'Enter demand confirmed by Sales. '}Changing demand recalculates stock reservations. Regenerate any open planning draft before saving it.
            </small>
            {invalid ? (
              <p role="alert">{bags ? 'Enter a positive whole number of bags.' : 'Enter a positive amount with up to 3 decimals.'}</p>
            ) : scheduled ? (
              <p role="alert">Review and remove unstarted allocations before changing quantity. Saved cards will not be overwritten.</p>
            ) : above && (
              <p role="alert">Above SAP maximum. Only the proposal will go to the review queue. No edits will be applied.</p>
            )}
          </div>
          <div className="field-grid">
            <label className="field">
              Sold-to Party
              <input maxLength={1000} value={sold} onChange={(e) => setSold(e.target.value)} />
            </label>
            <label className="field">
              Ship-to Party
              <input maxLength={1000} value={ship} onChange={(e) => setShip(e.target.value)} />
            </label>
          </div>
          <label className="field">
            Goods Issue Date
            <input type="date" required value={issueDate} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="field">
            Internal remark
            <textarea rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          <label className="field">
            Reason for change
            <input required maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <label>
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I
            reviewed the changes, reservations and linked cards.
          </label>
          {failure && <p role="alert">{failure}</p>}
          <button className="button primary" disabled={!confirmed || !reason.trim() || scheduled || invalid || !changed}>
            {above ? 'Send for review' : 'Save order'}
          </button>
        </fieldset>
      </form>
    </DetailDialog>
  );
}
