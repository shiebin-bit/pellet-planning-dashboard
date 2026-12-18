# Millplan Quick Start

For planners and production supervisors. Reviewed for v0.5.14 on 4 December 2026.

## Daily workflow

1. **Open and sign in.** Start Millplan and confirm PostgreSQL is connected. Admins maintain data; Viewers can view and export only.
2. **Update stock.** Use **Import Excel → Baseline import** for the dated daily worksheet. Review the report date and Closing differences. Confirm any stock adjustment with a reason. This mode imports stock only.
3. **Import SAP orders.** In **SAP orders**, drop one workbook or both bag and bulk exports together. Check the totals by packaging before confirming. Only Goods Issue Dates from tomorrow onward are accepted, using Malaysia time. Duplicates retain saved data; changed values enter the review queue. Use **Orders → Quick edit** to update several orders. After a date change, open **Review affected planning** to check the scheduled finish against the new Goods Issue Date.
4. **Generate and review.** Select the planning range, Goods Issue Dates and orders. Choose PM preference or balanced mode. Review stock shortages, carryovers and the date-by-PM capacity matrix, then confirm the draft.
5. **Arrange the board.** Drag eligible unstarted cards or order tiles between PMs. Combine only compatible product, packaging and stock variants; split quantities when needed. Review changes before saving.
6. **Record production.** Open the card and select **Start production**; time is automatic. For inventory-linked cards, **Record quantity** records each new output in Bags or MT. **Mark as done** asks for the final total in **MT**, including output already recorded, and records the end time.
7. **Record collection.** Open the order and use **Record collection** for the quantity actually taken. Partial collections are supported. Production completion and customer collection are separate.

## Check before leaving

- Wait for **All changes saved** and review remaining orders, issues and stock.
- Use **Overview → Quick entry** for Start, Record quantity, Pause, Resume and Done. Record only the new amount for each receipt. Enter the cumulative total at Done. Check the selected planning date before starting the next batch.
- Review **Shift handover** and record instructions for the next shift. **Plant display** on Overview/Planning opens the read-only four-PM screen.
- **History → Export filtered results** includes every matching page. Quick Excel/PDF reports use the selected planning day and all four PMs.
- Closing the window normally keeps Millplan in the tray. **Quit**, Windows sign-out or shutdown stops access to this host.

**If a save fails:** keep the draft, refresh and review the message; regenerate a stale or expired plan. Correct quantities with a reason rather than posting the same output again. Admins can check service status and copy support details in **Settings → Desktop**.

Full instructions: [English User Manual](USER_MANUAL.md). Printable: [Word](Millplan_Quick_Start_EN.docx) and [PDF](Millplan_Quick_Start_EN.pdf).
