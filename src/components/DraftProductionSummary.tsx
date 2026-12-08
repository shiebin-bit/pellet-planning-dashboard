import type { summarizeDraftProduction } from '../domain/draftProductionSummary';
import { fullDateTime, numberLabel } from '../lib/format';

export function DraftProductionSummary({ summary }: { summary: ReturnType<typeof summarizeDraftProduction> }) {
  return <section className="draft-production-summary" aria-label="New production summary">
    <dl><div><dt>Order allocations</dt><dd>{numberLabel(summary.orderMt, 3)} <small>MT</small></dd></div><div><dt>Stock &amp; extra</dt><dd>{numberLabel(summary.stockMt, 3)} <small>MT</small></dd></div><div><dt>Order demand unplanned</dt><dd>{numberLabel(summary.unplannedOrderMt, 3)} <small>MT</small></dd></div><div><dt>Last new-order finish · MYT</dt><dd>{summary.lastOrderEnd === null ? 'No order production' : fullDateTime(summary.lastOrderEnd)}</dd></div></dl>
    <p>Recalculated from all edited new cards. Carryovers and orders needing review are listed separately; stock includes deliberate extra output.</p>
  </section>;
}
