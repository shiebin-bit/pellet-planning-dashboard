# Millplan Quick Start

**Windows desktop and PostgreSQL · v0.5.43 · 1 January 2027**

Use your own account. Confirm **PostgreSQL workspace** and the planning date. An Admin can change records. A Viewer can read operational pages and export reports. Ask an Admin to create an account or resolve a discrepancy.

## Prepare the shift

New to Millplan? On **Overview**, choose **Start tour** or **Skip**. Open **User manual** in the sidebar to replay the tour or search the illustrated steps. Click any screenshot to enlarge it.

In **Orders**, open a DO and select **Edit order**. For SAP Bags, enter the required whole bags in **Actual Quantity**. The original SAP quantity stays visible. For manual and WhatsApp orders, edit **Quantity** directly. Regenerate open planning drafts after saving. New SAP Bulk orders await Sales confirmation. Enter the WhatsApp quantity in MT, review stock and cards, give a reason and confirm. A 25 MT maximum with 18.6 MT confirmed plans against 18.6 MT. Above-limit proposals go to review.

1. **Establish stock.** In **Import Excel → Baseline import**, select the dated daily sheet. Check its date, units, Opening, movements and Closing. The lower order table is ignored. With an existing ledger, investigate each difference and give a reason before reconciling. Do not replay the day's production or shipments.
2. **Import SAP.** Choose **SAP orders** and select both Bag and Bulk exports, or a workbook with the two order sheets. Check the preview by unit. Only valid Goods Issue Dates after today in Malaysia qualify. Preview again across midnight. Correct invalid material values in a fresh source export. Never guess a missing digit from a short product label.
3. **Check duplicates.** Match DO and full material code. New orders can reserve compatible stock if **Use existing stock to fulfil new orders** is checked. Existing orders keep their saved fields and stock choice. Compare **Current** with **Imported candidate** in the review queue. Open **SAP follow-up** for omissions. Check with dispatch before changing an order.
4. **Check demand.** Use **Stock → Forecast** for 7, 14 or 30 days. Inspect the first shortage by packaging, medication and FMR / OMED. A forecast assumes collections by Issue Date. It makes no stock entry. With 100 Bags ordered and 30 available, MTO needs 70. A standard MTS target of 20 brings total production to 90, assuming no other demand, plans or overrun.

## Plan and run

5. **Edit carefully.** Filter **Orders → Quick edit** to the intended rows. Undo with Ctrl+Z, redo with Ctrl+Y. Review changes before **Save changes**. To pause, select **Keep draft & close**. Return on this device under the same account and select **Restore draft**. Cancel and confirm discard only to abandon edits.
6. **Generate planning.** On **Planning board**, choose the planning window and Issue Dates. Check eligible orders and replenishment. Generate the draft, review PM1–PM4, downtime, carry-over and unscheduled balances. Adjust eligible new cards, review and confirm once. Check the saved board before starting.
7. **Receive production.** Select **Start production** on the correct PM. Record only each new quantity. At **Mark as done**, enter the final cumulative total in the displayed unit. For 40 Bags already recorded and 70 made in total, enter 70. Only 30 more enter stock. Check Bulk in MT. Use Pause and Resume for a stop.
8. **Record pickup.** Check the DO and destination. Record only what leaves now. Review every allocation on grouped pickups. Production completion and collection are separate. Check that only fully collected orders show OUT.

## Close the shift and recover safely

- **History and handover.** Compare planned and actual totals. Export the required dates and PM through **Export → Date range report**. In Shift handover, the outgoing Admin reviews open work and confirms **Hand over**. The incoming Admin selects **Review & acknowledge**. Mark individual notes handled only after action.
- **Save interrupted.** Keep the draft and check the latest saved record first. For Quick edit, use **Check latest values**, then choose **Use latest** or **Keep mine** for each conflict. Use the latest value for locked fields. Check receipts and collections before retrying. Never enter the same movement twice.
- **Versions and backups.** Review up to 30 snapshots per date under **Planning board → More → Planning versions**. Check the preview before a restore. Download a separate full backup in **Settings → Backup & recovery** before replacing a workspace. Accounts and local drafts are separate. Check the installed release in **Settings → Desktop**.

[Full user manual](USER_MANUAL.md) · [Chinese guide](USER_GUIDE.zh-CN.md) · [Word](Millplan_Quick_Start_EN.docx) · [PDF](Millplan_Quick_Start_EN.pdf)
