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
  const [amount, setAmount] = useState(String(order.orderContext?.actualMt ?? ''));
  const [confirmed, setConfirmed] = useState(false);
  const [impact, setImpact] = useState('');
  const [locked, setLocked] = useState(true);
  const [failure, setFailure] = useState('');
  const bulk = order.unit === 'MT' && (order.orderContext?.origin ?? 'SAP') === 'SAP';
  const actualMt = amount === '' ? null : Number(amount);
  const invalid = amount !== '' && (!/^\d+(\.\d{1,3})?$/.test(amount) || !actualMt);
  const above = actualMt !== null && actualMt > order.quantity;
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
  const changed =
    actualMt !== (order.orderContext?.actualMt ?? null) ||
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
                actualMt,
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
          {bulk && (
            <div className="order-confirmation">
              <label className="field">
                Actual Quantity (MT)
                <input
                  inputMode="decimal"
                  placeholder="Pending Confirmation"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              </label>
              <div>
                SAP maximum <strong>{order.quantity} MT</strong>
                <br />
                Effective planning{' '}
                <strong>
                  {invalid || above
                    ? 'Unchanged'
                    : actualMt === null
                      ? 'Pending Confirmation'
                      : actualMt + ' MT'}
                </strong>
              </div>
              <small>
                Enter demand confirmed by Sales via WhatsApp. This does not record output or collection.
              </small>
              {invalid ? (
                <p role="alert">Enter a positive amount with up to 3 decimals.</p>
              ) : (
                above && (
                  <p role="alert">
                    Above SAP maximum. Only the proposal will go to the review queue. No edits will be
                    applied.
                  </p>
                )
              )}
            </div>
          )}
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
          <button className="button primary" disabled={!confirmed || !reason.trim() || invalid || !changed}>
            {above ? 'Send for review' : 'Save order'}
          </button>
        </fieldset>
      </form>
    </DetailDialog>
  );
}
