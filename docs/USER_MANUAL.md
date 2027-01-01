# Millplan User Manual

**Pellet production planning dashboard · English edition**  
**Updated for Millplan 0.5.43**

This manual is for planners, production supervisors and staff who maintain orders, finished-goods stock and production records. It covers the PostgreSQL dashboard used for daily operations. Installation and database maintenance are covered in the [operations guide](OPERATIONS.md).

Button names in **bold** match the English interface. All examples are fictional. A field's displayed unit always takes precedence over the examples in this manual.

## Shift desk checks

Open **User manual** in the sidebar. Search by task or button name in English or Chinese. Choose a task and use **Next**, **Back**, the arrow keys or a swipe. Click the picture to enlarge it. Reopen the manual to resume your step while the dashboard stays open. Viewers see only read-only tasks.

On your first visit to **Overview**, choose **Start tour** for a seven-stop introduction or **Skip** to continue working. Replay it from **User manual → Guided tour**. The tour never submits changes. The guide and its pictures work without an internet connection.

Start with the [two-page Quick Start](Millplan_Quick_Start_EN.pdf) or its [text edition](QUICK_START.md). Use the checks below when the order list differs from the export.

| What you see | What to verify before releasing production |
|---|---|
| A material cell contains a date, Boolean, error, negative number or damaged identifier | Return to SAP for the original complete value. Export it as text where necessary. Changing the cell format cannot recover digits already rounded by Excel. Preview again and match the full material, packaging and unit. |
| A saved DO has 100 Bags for Friday. Today's eligible SAP export shows 120 Bags for Saturday. | Check **SAP follow-up** for when SAP last showed the order. Then compare **Current** and **Imported candidate** in the review queue. The saved demand stays at 100 for Friday until an authorised change is applied. Last seen confirms observation only. |
| No row in today's Bulk file | Check the export's coverage and filters. A Bags-only comparison cannot establish a missing Bulk order. Confirm with dispatch before cancelling or releasing a reservation. |
| Quick edit closed or a save timed out | Reopen with the same account on the same device. Check the saved DO first. Restore the local draft if offered. Resolve each changed field before saving. If the field has become locked, use the latest value. |
| A receipt or collection was interrupted | Check the card's recorded total, the order journal and stock movements. Re-enter only a confirmed missing quantity. Escalate an unexplained mismatch with the DO, PM, time and error message. |

**Three different recovery tools.** A local draft holds unfinished edits. Planning versions show changes for a selected planning date. A workspace backup replaces operational data across dates. Download a current backup before any replacement and check the restore preview with the responsible Admin.

## Contents

1. [Quick start and daily routine](#1-quick-start-and-daily-routine)
2. [Navigation and common controls](#2-navigation-and-common-controls)
3. [Overview](#3-overview)
4. [Import Excel files](#4-import-excel-files)
5. [Orders and customer collection](#5-orders-and-customer-collection)
6. [Stock and Daily stock](#6-stock-and-daily-stock)
7. [Create a production plan](#7-create-a-production-plan)
8. [Move, combine, split and copy cards](#8-move-combine-split-and-copy-cards)
9. [Record actual production](#9-record-actual-production) · [Plant display](#plant-display) · [Shift handover](#shift-handover)
10. [History and reports](#10-history-and-reports)
11. [Settings](#11-settings)
12. [Backup and recovery](#12-backup-and-recovery)
13. [Troubleshooting](#13-troubleshooting)
14. [Worked example and glossary](#14-worked-example-and-glossary)

## 1. Quick start and daily routine

### Open the dashboard

1. Install the Windows desktop application once using **Millplan Setup**.
2. Open **Millplan** from the desktop shortcut or Start menu. Wait while PostgreSQL and the workspace start. To install or update, download the **Millplan Setup .exe** from the GitHub Release's **Assets**, open it, choose the installation folder and optional desktop shortcut, then finish setup. Downloading alone does not install it.
3. Sign in with the account provided by your Admin. On a new installation, create the first Admin from the host desktop window. If assigned a temporary password, change it and sign in again.
4. Confirm **PostgreSQL workspace** in the sidebar. A new installation starts empty; an Admin imports stock before generating production plans.

By default, closing the window keeps Millplan in the Windows system tray. Open it again from the tray or shortcut; choose **Quit** to stop the application and database. Saved data remains under `%LOCALAPPDATA%\FFM\MillPlan`, separately from the installed program. Updates and normal uninstall/reinstall preserve this directory.

Starting with 0.5.0, the desktop can check GitHub Releases for updates. Use **Settings → Desktop → Check for updates** and review the version offered. Downloading and installing are separate choices; choose a suitable time to restart. Sign in as a Millplan Admin before installing. The app waits for backup work and shuts down the API and PostgreSQL before handing over to the installer. If checking or downloading fails, continue using the current version and retry later. Older versions need one manual upgrade to 0.5.0 or later before in-app updates are available.

The local browser address remains **http://127.0.0.1:8080** while Millplan is running. A configured remote address also needs the host computer, Millplan tray process and tunnel to remain running. Browser-saved drafts stay in the browser/profile that created them; opening the desktop window does not transfer drafts from another browser. Confirmed PostgreSQL records are shared.

In version 0.5.1 and later, **Settings → Desktop** replaces the desktop File/Help menu. It shows the installed version, update availability, download progress and release notes. Choose **Download update**, then **Install and restart** when ready. Installation asks for confirmation before closing services. Under **Closing the window**, **Keep running in the system tray** saves immediately on this computer; switching it off means closing the window also stops the database and remote access. **Local tools** contains **Back up database**, **Open backup folder**, **Open logs folder** and **Quit Millplan**. These controls are available in the desktop application to an Admin; browser-only sessions do not show a Desktop tab. The tray menu remains available when the window is hidden.

From 0.5.2, **Local tools → Create desktop shortcut** creates or repairs the desktop Millplan shortcut using the running program’s location. Use this if an older update left a shortcut missing or broken. Updates retain the current installation folder and preserve existing shortcut choices; they do not create extra version-numbered icons. To confirm the installed version, read **Installed version** in **Settings → Desktop**. In-app downloads are kept in the updater cache, so a separate Setup file does not appear in Downloads.

From 0.5.4, **Settings → Desktop** also shows Application, Backend API and PostgreSQL status, with a check timestamp. Choose **Refresh service status** to check again without checking for updates. **Last checked** in the update section is the latest update-check attempt in this session. Admin can choose **Local tools → Download diagnostic report** and save a JSON file for IT. It contains application version, platform, service states, update state and timestamps; it excludes logs, paths, accounts, passwords, database connections and business records. It is not a database backup. If Millplan cannot open at all, use the existing startup log troubleshooting instructions instead.

For company installation, copy the installer. Do not copy another computer's private application directory or credentials. Use an explicit backup/restore to transfer approved business records.

### Recommended daily routine

**Your role:** Admin can perform the routine below. Viewer can inspect operational pages, handover history and plant display and download Excel/PDF reports, but cannot change records, drag cards, generate plans, import files, record production/collection or open Settings. Hidden editing controls are intentional. Ask an Admin for corrections.

### Accounts, passwords and sign-out

- **Admin:** open **Settings → Users & access → Add user**. Enter a unique username, role and temporary password of 8–128 characters. Accounts use the username only; no display name is required. Share the password privately. There is no self-registration.
- **First sign-in:** enter the temporary password, then set your own password on **Choose your password**. Sign in again with the new password.
- **My account:** change your password or **Sign out**. Password changes end all existing sessions, including your current session. A session lasts up to 12 hours.
- **Manage access:** Admin can **Edit access** to change a role or disable/re-enable an account, and **Reset password** to assign a new temporary password. These actions sign out existing sessions. The last active Admin cannot be disabled or changed to Viewer.
- Signing out removes browser-saved planning drafts and private workspace caches from that browser. Save or finish work first. A login screen replaces the workspace when the session is revoked or expires.
- A Viewer may export reports, but database backup download, recovery and the desktop tray's backup actions require an Admin. Workspace JSON recovery leaves user accounts and passwords unchanged.

If every Admin is locked out, contact the host computer's maintainer; the local recovery procedure is in [Operations](OPERATIONS.md#accounts-and-access). Do not delete the database or reinstall to reset a password.

### Daily routine

| Step | Action | Check before continuing |
| --- | --- | --- |
| 1 | Import the latest stock report when available, or record actual stock movements | The stock date and balances reflect the information you intend to use |
| 2 | Import SAP orders | Goods Issue Dates are from tomorrow onward in Malaysia |
| 3 | Review Orders and Stock | Check held/cancelled orders, import differences, reservations and shortages |
| 4 | Generate or manually create a plan | Review unfinished work, quantities, PM assignments, changeovers and completion dates |
| 5 | Confirm the plan | Wait for the save confirmation; a preview alone creates no cards |
| 6 | Start production and record output | Enter incremental receipts as production occurs; enter the final total when completing |
| 7 | Record customer collection | Deduct only the quantity actually collected |
| 8 | Review results and export reports | Check the report's dates and production line; maintain a backup copy |

On a new workspace, **establish stock first, then import future-dated SAP orders**. Generate planning requires a stock baseline. A stock-ready order is not a newly completed production job, and a completed production job is not a customer collection.

## 2. Navigation and common controls

| Page | Use it to |
| --- | --- |
| **Overview** | Review daily quantities, capacity, production status and items needing attention |
| **Planning board** | Arrange work across PM1–PM4 and open production cards |
| **Orders** | Import Excel, search orders, review changes, plan shortages and record collections |
| **Stock** | Check balances, reservations, policies, movements and daily stock |
| **History** | Review production records and activity, and prepare reports |
| **Shift handover** | Record instructions and review open or handled items across shifts |
| **Settings** | Maintain working hours, production rules, products, stock policies and backups |

- The date selector on **Overview** and **Planning board** controls the planning day. Use **Today** to return to the current day.
- **Orders** has its own delivery-date filters. **Daily stock** has its own stock date. **History** filters planning dates or activity dates, depending on the selected tab.
- Open an order or **Manage stock** to view a dialog without scrolling back to the top of the page. Close the dialog to return to the list.
- On smaller screens, open the navigation menu to switch pages. Planning defaults to **List**; **Timeline** is still available.
- Wait while **Saving…** is displayed. **All changes saved** confirms that the current save has finished. An unsaved Settings form or browser-only draft still requires its own save action.

### Table display preferences

Open **My account → Dashboard density** and choose **Compact** for closer spacing in tables, the live lines and desktop dialogs. Choose **Comfortable** to return to the original spacing. This sets all four tables on the device together and preserves hidden columns. Individual tables can still use their own density. The preference is shared by people using the same browser profile.

Open **Display** above Orders, Stock, Daily stock or production History to choose **Comfortable** (larger text and spacing) or **Compact** (more rows). Each table remembers its own choice on this device, including after sign-out. These layout preferences contain no order or stock data.

Uncheck optional columns to simplify the table. Identity, key dates, quantities and action columns remain available; Stock also keeps Medication / FMR variants visible. The Display summary shows how many columns are hidden. Use **Reset display** to restore Comfortable and every column. Press **Escape** inside Display to close it and return focus to its heading.

Display settings do not change filters, totals, stock calculations, permissions or Excel/PDF columns. If browser storage is unavailable, a message explains that preferences apply only for the current session. Detailed date rules and the daily Closing formula are available under their expandable explanations.

### Product identity and quantities

The large product label is read from the description: for example, `FS 5220 BROILER ...` displays as **5220**. Suffixes such as **5220M**, **5220MER** and **5220CCB** remain distinct. Expand the product details to inspect the complete SAP material code.

The short label is for readability. Order matching and inventory use the **complete material identity**, packaging, saved bag weight and applicable Medication / FMR / OMED variant. Two cards showing 5220 are not necessarily compatible.

- **Bags:** whole bags; check the product's 25 kg or 50 kg weight.
- **Bulk:** MT, with inventory quantities recorded to 0.001 MT.
- **Conversion:** `Bags × bag weight in kg ÷ 1,000 = MT`.

## 3. Overview

**Live lines** shows PM1–PM4 first. Current production follows the actual Start, including an unfinished run from an earlier day. **Next batch** uses the date at the top of the page. Select **Today** for the current queue. A planned time alone cannot start a run.

### Check the attention bell

Select the bell beside your account to open **Needs attention**. It covers the live workspace in Malaysia time, even if you are viewing another planning date.

- Select a production alert to open the batch. A card can show a reported issue, minutes past its planned finish while still running, or a destination bin to confirm. Multiple warnings for one batch appear together.
- Select an order due today or earlier to check its remaining requirement. Use **Next** for additional pages. Select the SAP review alert to inspect the pending imports.
- Select a low-stock product to inspect its standard stock balance and safety target. A separate reminder appears three days after the last recorded count or baseline. Check the physical stock before recording a count.

Alerts refresh after saved changes and every minute while the app is visible. They clear when the underlying issue is resolved. If a refresh fails, select **Refresh** before relying on the count.

### Quick entry

During the selected shift, Quick entry checks the next scheduled batch on each idle PM. **Start overdue** turns amber after one full minute and red at 30 minutes. A scheduled stop shows its reason instead. The reminder does not start production automatically.

An Admin can select **Start overdue** on an eligible batch and choose one of three actions.

- **Start now** uses the current time.
- **Already started** records the actual start in Malaysian time. Enter a reason for the correction.
- **Record downtime** records the beginning and end of a past stop and its reason. Check the PM and times before saving. This recalculates pending work, leaves the batch unstarted and adds no stock.

Viewers can see the reminder. If the next batch has an issue, open it for review first.

Quick entry compares the estimated finish with the planned finish. **On track** means within five minutes. A forecast needs at least three reliable output samples spanning 15 active minutes, with a recent record within 20 minutes. **Insufficient data** means there is no reliable estimate yet. Paused runs show their state separately.

For a late finish, check how many following batches and distinct order lines may start late on the displayed PM queue. The estimate absorbs gaps between batches and includes planned changeovers. It assumes subsequent work takes its planned duration. It does not move cards or predict customer collection times.

Choose **Quick entry** to keep the four lines on screen. Choose **Full overview** to return to the order reminders and daily totals. Select a product code to open its card. Viewers can focus on the lines and inspect details. Only an Admin can record production.

1. On an idle PM, check the product and quantity, then select **Start**. A batch from another planning day asks for confirmation before recording the current time. **Review batch** opens a flagged batch for inspection.
2. For an inventory-linked run, choose **Record quantity**. Enter the amount made since the last receipt, in whole Bags or MT. Check the production date and save. The progress bar shows the total received for the card. A manual card without a stock link records its output at completion.
3. Use **Pause** to record a reason, then **Resume** when the PM restarts. If more than one card is running on a PM, check the planning board before entering more output.
4. Choose **Done**, check the final **cumulative** quantity and confirm. If 40 Bags were already recorded and 100 Bags were made in total, enter 100. Only 60 more enter stock. Collection remains separate.

**Orders & stock priorities** follows the lines and uses today's date independently of the selected planning day. The daily metrics and plan follow, with **Needs attention** above the schedule.

| Metric | Meaning |
| --- | --- |
| **Daily planned quantity** | Whole batch quantities assigned to the selected planning date, including work continuing into later shifts; cancelled tasks are excluded |
| **Within-shift plan** | Estimated planned quantity inside the available working hours, including work carried from earlier days |
| **Received into stock** | Net production quantities posted into stock on the selected calendar date, including partial receipts and corrections |
| **Planned utilisation** | Scheduled production time within the planning window divided by available line time |

These figures answer different questions and do not have to match. Planned utilisation is a scheduling measure, not measured machine utilisation or OEE. Received into stock follows the posting date and is not a direct physical shift-output measurement.

In **Daily line schedule**, select a coloured product segment to open its production details. Use **Week capacity** to check the week's load, or **Open planning board** to edit the plan. Review the order/stock priorities, warnings, line capacity details, recorded stops and next-task list as needed.

## 4. Import Excel files

Open **Orders → Import Excel**. Choose the source before selecting the file. Importing reads workbook data and saved formula results; it does not run Excel macros or recalculate the workbook. If formulas have changed, recalculate and save the file in Excel before importing.

### 4.1 Choose the correct import type

| | Baseline import | SAP orders |
| --- | --- | --- |
| Source | Dated company worksheet, such as 26th or 27th | Direct SAP exports (including `Sheet1`), or `bag order` and `bulk order` worksheets |
| Purpose | Import stock reports and reconcile balances | Add eligible new customer orders |
| Included | Upper stock table and daily stock movements | Orders whose Goods Issue Date is later than Malaysia today |
| Excluded | Lower order table, order Remark, Medication and FMR / OMED fields | Today, earlier dates and invalid/missing dates |
| Existing data | Stock differences require review; ledger entries are retained | Existing DO + complete material identities are retained without automatic overwrite |

### 4.2 Baseline import: stock only

1. Select **Baseline import** and choose the workbook or workbooks.
2. Review the detected report dates and stock rows. Multiple reports are reviewed in date order.
3. Select **Review baseline import**.
4. Expand **Ledger / Closing differences** if differences are reported. Compare each affected product and quantity against the workbook and existing movements.
5. If the reported Closing values are correct and should be applied, select **Reconcile the reported Closing and record the displayed differences as stock adjustments** and enter a clear reconciliation reason.
6. Select the acknowledgement confirming that you checked the report dates and differences, then select **Confirm baseline import** when enabled.
7. Check the imported stock in **Stock** and **Daily stock**.

For an empty ledger, the initial report establishes the stock position while retaining its available daily breakdown. When a ledger already exists, importing another report does not replay its production and issues as new transactions. Confirmed reconciliation creates adjustment entries; it does not erase earlier movements. Re-importing an identical report does not add the stock twice.

**A Closing difference is a request to investigate, not proof that the workbook is correct.** Check the report date, bag weight, compatibility variant, physical count and any production or collection already recorded. Do not approve an adjustment only to enable the button.

Baseline does not create orders or interpret DONE, OUT, HOLD or CANCEL in the lower table. It does not set order status or import manual order Medication / FMR / OMED fields.

**Combined-day stock reports:** Baseline import also accepts worksheet names such as `05.06th`. It reads the saved report date in **R14** and imports one report for that date; it does not create separate daily figures. For example, if R14 is 6 December, the report is dated 6 December. If its Closing differs from the current stock ledger, review the differences, select reconciliation and enter a reason before confirming. Re-importing the same report does not post its movements again.

### 4.3 SAP orders: future orders only

**If Millplan flags a Material cell**, check the full code against SAP. Dates, TRUE or FALSE, negative numbers and Excel errors such as `#N/A` can block the import. Format the cell as Text, enter the original code again and repeat the preview. This preserves leading zeros and all digits. If you selected two files, correct the flagged workbook and select both files again. A rejected batch saves no orders.

1. Select **SAP orders** and choose the SAP-export workbook. Direct SAP files named `export.xlsx` or similar can keep their original `Sheet1` name; the application recognises the SAP column headings. For separate bag and bulk exports, select both files together or drop them on the file area. The preview shows file counts and a combined breakdown by packaging. Identical orders with the same DO and full material code across files count once. Conflicting values block the pair and identify the rows to check. Import a single file if you need manual column mapping.
2. Check the read-only earliest Issue Date. For example, importing on **27 November** accepts **28 November and all later** Goods Issue Dates.
3. Review the matching Bags/Bulk counts and the counts excluded for today, earlier or invalid dates. Packaging is read from **Sales Unit**; all eligible later dates are included.
4. If the standard sheets are not recognised, check the worksheet, header, date interpretation and column mapping. Manual mapping follows the same future-date restriction.
5. Select **Review import**. Check new records, retained duplicates, skipped differences and invalid rows.
6. Select the review acknowledgement and **Confirm import**.
7. Verify the new orders in **Orders**.

The server rechecks the date when saving. If midnight changes the eligible day after preview, keep the file selected and preview it again. No matching future orders means there is no batch to save.

**Choose whether new orders use existing stock.** The SAP import includes **Use existing stock to fulfil new orders**, checked by default. Leave it checked to reserve compatible available stock and plan only the shortage. Uncheck it when these orders must be produced separately: general stock stays in the ledger, but does not reduce their production requirement. Production allocated to those orders is still reserved for later collection. The choice is saved per new order and shown under **Stock choice** in its details. Re-importing an existing order does not change its saved choice. Changing the checkbox after preview requires a new preview.

### 4.4 Duplicate orders and changed SAP values

#### Check which orders disappeared from SAP

1. In the SAP import preview, compare the new, unchanged and changed rows. Expand **Missing from latest files** and check possible matches to manual or WhatsApp orders before confirming the import.
2. After import, open **Orders → SAP follow-up**. Search by DO, customer or product. Select **Missing 2+ times** to focus on repeated absences. Check **Last seen** against the date of the latest comparison.
3. Confirm with dispatch or the customer that each selected DO is still required. An Admin can select several confirmed orders, enter a reason and choose **Verify selected**. Use **Include verified** to see them again. If a customer has cancelled, use the separate cancellation workflow to review the impact on planning.

Millplan tracks a DO and its full material code from the first accepted SAP file that contains it after upgrading. Bags and Bulk are compared separately. Only active orders whose last SAP Issue Date falls between the earliest and latest eligible dates in the corresponding new export can be flagged. An export filtered to one customer or product can still omit valid orders within those dates.

Repeating the same comparison on the same day does not add a miss. Seeing the order again resets the count. A later comparable absence can require a new check. A missing row never cancels the order or removes a production card.

#### Review a changed order

An order is identified by **DO number + complete Material code**. Re-importing an existing identity does not overwrite its quantity, date, status, manual fields, production or collection records. A missing row in a later workbook does not delete the order or mark it OUT.

Differences can enter **Import review queue**:

1. Open the review and compare **Current** against **Imported candidate**.
2. Select only the allowed fields you have verified, enter a reason and use **Apply selected fields**.
3. If the candidate should not be used, enter a reason and **Dismiss review**.

Protected fields cannot be overwritten. Existing reservations, planning, output or collection may prevent quantity changes. Review the business records instead of repeatedly importing the file to force a correction.

## 5. Orders and customer collection

Use the views **All orders**, **Needs production**, **Ready for pickup** and **Needs review**, together with search and the available date, packaging, status and import filters. Applied search and advanced filters appear as removable chips even when Advanced filters is collapsed. Select a chip to remove only that condition; this returns to page 1. Use **Clear filters** to reset the search, advanced conditions and order view if an expected order is not visible.

### Edit order and confirm Bulk demand

1. In Orders, open the DO and select Edit order as an Admin. Verify the DO and full material code. These identifiers and the original SAP record stay fixed.
2. Check Sold-to Party, Ship-to Party, Goods Issue Date and internal remark. For new SAP Bulk orders, enter the MT confirmed by Sales via WhatsApp in Actual Quantity. With a 25 MT SAP maximum and 18.6 MT confirmed, effective demand is 18.6 MT. Subtract compatible reservations and existing work when checking the remaining requirement.
3. For SAP Bags, enter a positive whole number in **Actual Quantity**. The SAP quantity stays visible for reference. For Manual and WhatsApp orders, edit **Quantity** directly. Bulk quantities must be positive, with up to three decimals. For SAP Bulk, Pending Confirmation blocks planning. Above-limit proposals go to the review queue only. Verify with Sales, dismiss the exception with a reason and enter the corrected value. A changed SAP maximum requires separate review. The queue cannot increase a protected maximum. A reassessment by the responsible planner is required before proceeding.
4. Check linked cards and stock reservations. Remove unstarted allocations before changing quantity. Review revised dates on the board. Execution and collection lock edits. Give a reason, acknowledge impact and save once. Check Order edit history and the order journal. If the workspace changed, reopen the DO before retrying.
5. Leave production receipts and collection amounts separate. After saving, check the revised reservation and remaining demand. Regenerate any open draft before confirming production. Legacy quantities have no inferred Sales confirmation. Existing reservations and execution history stay in place. Confirm demand before making a new allocation for legacy SAP Bulk.

### Paste multiple orders from Excel

1. Select **Orders → Paste orders**. Choose WhatsApp or Manual for the batch and decide whether to reserve compatible stock.
2. Copy one Excel row per order. Put **Customer, Product, Quantity, Unit, Issue Date** in the first five columns. The next four columns are optional, in order, **DO, Notes, Medication, FMR / OMED**. Leave unused middle cells empty.
3. Paste into the text area. Use whole Bags or up to three decimals for MT. Dates may be DD/MM/YYYY or YYYY-MM-DD. A date such as 23 Dec uses the current year in Malaysia. Check the preview, especially around New Year.
4. Edit the table directly. Double-click a cell to select its value. **Tab** moves across the row and **Enter** moves down a column. Use **+ Add row** for another customer or **Remove** to discard one row before saving. Turn on **Optional fields** to edit Notes, Medication and FMR / OMED.
5. To paste a second block, click its first destination cell and press **Ctrl+V**. This replaces the covered cells in the draft. For example, paste a column of revised quantities into the first Quantity cell. To set one date for the whole batch, choose **Issue Date** above the table and select **Apply to all rows**. This includes hidden rows.
6. Turn on **Errors only** to find rows to correct. Type a product code to see suggestions. If several products share a short code, select the full material code and check the unit. A blank DO gets an automatic reference. Similar orders without a DO require a distinct reference. Clear the filter before pasting a block or reviewing the complete list.
7. Select **Confirm orders**. The whole group saves together, up to 200 rows per paste. An invalid order leaves the entire group unsaved. Existing orders remain unchanged. Use **Import Excel** for SAP exports.

### Add a WhatsApp or manual request

1. As an Admin, open **Orders > Add order**. Select **WhatsApp** or **Manual**. This records a request by hand. No messages are read from WhatsApp.
2. Enter the customer and select a stock product. Recent shortcuts show up to three customers and products from your last 24 manual or WhatsApp entries. Changing product clears the quantity. Verify the new request before saving. Check the full material code, packaging and bag weight. Import a stock baseline first if there are no products.
3. Enter whole Bags or MT (up to three decimals) and choose today or a later Goods Issue Date. Add any medication, FMR / OMED and order notes.
4. Enter the DO if known. A blank DO gets a temporary reference. Leave **Reserve compatible existing stock** on only if available stock can fulfil this request.
5. Select **Save order**. Review the order before generating a plan. Saving does not create a production card.

When SAP catches up, an identical DO and material reuse the existing order. For a different DO, the preview suggests unlinked requests with the same material and unit if the customer matches or the quantity and Issue Date both match. Check the buyer and quantities carefully. Choose **Link** to retain the original order, allocations and notes, or **Separate request** for different demand. If names, dates and quantities all differ, check Orders manually before importing. Resolve conflicting values in **Import review queue**. A reviewed order may also need **Release for planning**.

### Verify an order

Open an order and select **Verify order**. Record the confirmation reason. If the customer requested a different Issue Date, enter it here. Use **Review affected planning** to check scheduled cards. Use **Change planning status** for holds, cancellations and releases. The latest action, account, time and reason appear in the details. Verification alone does not release a hold or mark production complete.

### Select orders across pages

With a stock baseline in place, an Admin can work on several active orders at once.

1. In **Orders**, filter by customer, product or Goods Issue Date. Tick an order beside its DO. The heading checkbox selects eligible rows on this page.
2. Choose **Select all matching active** to include active, uncollected orders on every matching page, up to 2,000. Check the total in the bottom bar. Changing pages keeps the selection. Changing filters or receiving a new workspace revision clears it.
3. Review **selected** and **to plan**. Orders covered by stock or existing schedules may still need verification. Only eligible shortages count towards the Bags and bulk MT shown. Estimated machine time uses the average PM rate for each product and excludes stops and changeovers. Several PMs may work at once.
4. Choose one action below, or use **Clear selection**.

| Action | What to check before saving |
| --- | --- |
| **Generate selected** | The draft opens with only the eligible selected DOs and their Issue Dates. Stock replenishment starts off. Review any unfinished work separately. Check capacity in the draft before confirming. |
| **Verify** | Expand **Review selected orders**, confirm the same reason applies to every DO and choose **Confirm verification**. Each order keeps its Issue Date and receives the same verification note, user and time. |
| **Hold** | Review affected batches, choose how to handle their quantities and enter a shared reason. **Confirm hold** applies the whole group together. |

If a previous draft save is unresolved, finish checking that save first and select the new orders again. If a selection is too large, narrow the filters. The draft accepts up to 366 distinct Issue Dates.

### Quick edit

1. Filter **Orders** and open **Quick edit**. The editor shows the current page only, up to 50 orders. On narrow screens, each order has its own block.
2. Use **Tab** to move between fields or **Enter** to move down the same column. Changed cells are highlighted. **Remark** updates internal order notes and leaves the original SAP status intact.
3. When changing a **Goods Issue Date**, give a reason for the group of changes. This records verification of the new dates. Medication and FMR / OMED are locked for orders with linked production, stock movements or pending review. Cancelled or delivered orders allow notes only.
4. Compare each edited field with its original value. Use **Ctrl+Z** to undo or **Ctrl+Y** to redo an edit. Select **Save changes** to submit all edits together.

![Quick edit with highlighted unsaved internal notes on fictional orders](assets/quick-edit-0540.png)

The highlighted Remark cells show unsaved edits. Compare the changed count with the intended DOs before selecting **Save changes**.

#### Resume a Quick edit draft

- **Keep draft & close** leaves changes on this computer. After closing or reloading, return to **Orders → Quick edit** with the same account and select **Restore draft**. The editor checks the latest values before you save.
- If someone else saved changes, select **Check latest values**. Your edits to other fields stay in place. For each field marked **Changed elsewhere**, compare both values and choose **Keep mine** or **Use latest**. A field that has become locked requires **Use latest**.
- Save after resolving all conflicts. To remove an unwanted draft, choose **Discard draft** at recovery or **Cancel** in the editor and confirm. Saving also removes the local draft.

The draft is stored in the current browser or desktop profile. It is separate from database backups. Clearing local application data can remove it. If local storage is unavailable, save your changes before closing the editor.

### Review affected planning

Changing a Goods Issue Date leaves the production schedule in place. Open **Review affected planning** in **Orders** or **Planning**. This warning covers all planning dates. Compare the old and new dates for each DO with the planned finish in Malaysia time. A red warning flags production finishing after the Issue Date.

- Choose **Keep current schedule** to acknowledge the date without moving the batch.
- To move an eligible unstarted batch, select a planning date and PM. Check the expected finish, earliest Issue Date and destination bin, then select **Confirm move**. The batch must fit the shift without pushing other work back. Later pending work on the original PM may move forward.
- Review one whole batch at a time. To move just one order, split it on the board first. Running batches and batches with recorded production stay in place.

### Saved order filters

Use **Saved filters → Save / manage filters** to save up to 20 named combinations of the current search, order view and advanced filters. Enter a name, choose the date behaviour and select **Save as new & apply**. Select a saved name to apply it and return to page 1. **Update selected & apply** replaces the selected combination and can rename it; **Delete selected** removes it without clearing the current order filters. Duplicate names are rejected without replacing another filter.

If you change the current conditions, **Modified · not saved** appears. Update the selected scheme to keep those changes, or choose **Reapply saved filter** to restore its saved conditions.

**Fixed dates** preserves the current exact Issue Dates. **Relative (MYT)** recalculates the inclusive date range using Malaysia's current date: offsets `1` to `1` mean tomorrow; `1` to `3` mean the next three days; `-1` to `0` mean yesterday through today. An active relative range updates when the day changes. Manually editing either date switches back to fixed dates; other filters remain editable. Saved filters belong to this account on this browser/computer, survive sign-out and do not sync across computers or enter workspace backups. Applying a filter changes the list. Use the checkboxes and **Generate selected** to send specific orders to a draft.

Open the DO number to inspect the customer, full material, order quantity, inventory progress, associated production, import history and daily production/collection journal. Maintain Medication and FMR / OMED manually after checking the required variant.

### Order notes

Use the order details' **Manual notes** field for instructions or comments specific to that DO, then choose **Save notes**. Admin can edit, save or clear up to 2,000 characters; Viewer can read the saved note. Saved notes also appear beside that order in production details and when choosing orders for a draft. In a production card, select a DO in **Orders in this production** to open its order details. **Back to production**, the close button or Escape returns to the original production card and restores its scroll position. Unsaved manual notes prompt before leaving; declining keeps the details open. Check that changes have saved before leaving.

These notes are separate from **Remark (Excel)**, which retains the imported source/status information. Re-importing a SAP order does not replace a manually saved note. Portable backups include notes; restoring a backup created before notes were supported leaves the restored notes blank.

### Read order progress correctly

| Field or status | Meaning |
| --- | --- |
| Reserved | Compatible on-hand stock set aside for this order |
| Produced | Recorded output allocated to the order; inspect the journal for dates and quantities |
| Collected | Quantity already recorded as taken by the customer |
| To plan | Remaining shortage after stock reservations and already scheduled, unreceived output |
| **Stock ready** | Existing stock covers the outstanding requirement; this does not claim new production occurred |
| **Planned / Running / Completed** | Production progress associated with the order |
| **Historically complete** | An earlier completion status is retained; it does not create a new production receipt |
| **Delivered / OUT** | Collection is complete |

Read the two bars in the **Production** column together. **Ready** counts units already collected plus the stock currently reserved for the remaining order, capped at the ordered quantity. **Collected** counts customer pickups only. Select the **to plan** quantity to see reserved stock, recorded production, collections and scheduled output still to be received. Production receipts already included in reserved stock must be counted only once.

For example, a customer ordered 100 Bags, collected 30 and has 70 reserved. **Ready** shows 100% and **Collected** shows 30%. The remaining 70 Bags are ready for pickup. No extra production is needed. **Scheduled** means capacity is booked. **Partially ready** means part of the order is covered. **Partially collected** can appear alongside either status.

**Production overdue** applies to active orders past the Issue Date with uncovered units. **Pickup overdue** applies only after the Issue Date when the entire remaining balance is available and the customer has not taken all of it. The number is days past the Issue Date, even if goods became ready later. Held, cancelled and delivered orders are excluded.

Before a stock baseline exists, **Ready for pickup** also lists historical DONE records for checking. Confirm stock availability before dispatch. Orders awaiting status review do not trigger a pickup overdue warning.

Order details retain **Outstanding day (Excel)**. The Issue Date is day 1 and the next day is day 2. On day 1 the order is due today. On day 2 a ready, uncollected order is one day overdue. The original imported pickup count is shown separately.

### Hold, cancel or correct a historical status

Open the DO, select **Change planning status**, choose the action and enter a reason.

- **Hold** blocks new automatic planning while keeping stock reserved.
- **Cancel** blocks new planning and releases reservations; earlier production records remain.
- **Release** allows planning again after the status has been checked.
- Historical **DONE** records that production was already ready without inventing output or timestamps.
- Historical **OUT** is for a correction where the stock was already deducted. Use **Record collection** for a new physical collection.

When an order has open production cards, review **Planning impact** before confirming. Check each PM, product, date and affected DO. The estimated time saving covers production only.

| Choice | Result on an editable card |
| --- | --- |
| **Remove from planning** | Subtract the selected order shares. Other DOs and any pre-existing extra quantity remain. A card with no quantity left is cancelled. Later flexible work can move forward within scheduling constraints. |
| **Convert to stock** | Keep the same physical quantity and remove the selected DO links. Unallocated output enters stock when it is recorded. A fully converted card becomes stock replenishment. |
| **Review later** | Leave the card as planned. The board flags the affected DO. Start stays blocked while a held or cancelled DO remains linked. |

For example, a 5220 batch has three orders for 300, 200 and 500 Bags. Cancelling the middle DO and choosing **Remove from planning** leaves 800 Bags for the other two orders. **Convert to stock** keeps 1,000 Bags with 200 intended for stock.

Started, locked, flagged or previously recorded cards require acknowledgement and stay unchanged. Review them with the line operator. Completed production, receipts and actual times are preserved. To resolve a deferred card, open the flagged DO on the board, select **Change planning status**, choose the same hold or cancellation and handle the pending quantity. Use **Release for planning** only if the order is valid again. Releasing an order does not recreate a removed card.

### Collect several orders in one visit

1. Open **Orders → Collection**. An Admin can search by customer, DO or product and select one customer and delivery destination. Check the destination even if two customer names look alike.
2. Enter the amount leaving the plant for each DO. Leave the other rows blank. **Collect all available** fills the reserved quantities for the group. Reduce any partial pickups before continuing.
3. Check the collection date and enter the vehicle number and remarks if available. Select **Review collection**. Check the DOs, quantities and separate Bags and MT totals, then choose **Confirm collection**.
4. If one amount exceeds the latest reservation, the entire group remains unposted. Check the latest ready quantities and enter the correct amounts before trying again.

For example, if two DOs have 300 and 500 Bags ready and the truck takes 300 and 200, enter those two amounts. Stock decreases by 500 Bags. The second DO still has 300 Bags ready.

Open **Collection records** to find single and grouped pickups by dispatch date, customer, DO or vehicle. The list reflects corrections made to date. Choose **Excel** or **Print / PDF** to export the filtered list. Viewers can inspect and export these records.

### Record a customer collection

1. Open the order and find its stock/progress section.
2. Enter the **Collection date** and **Collected quantity** in the displayed unit.
3. Select **Record collection** and wait for confirmation.
4. Repeat for later collections. Enter only the additional quantity taken on each occasion.

Each collection deducts stock once. The system rejects excess collection or insufficient compatible stock. For an incorrect entry, use the supported reversal action in stock movements with a reason; do not enter another collection to compensate.

## 6. Stock and Daily stock

### Stock balances and policies

Click a positive **Reserved** amount in the stock table or stock details. **Reserved stock** lists the DOs, customers, Goods Issue Dates and quantities holding that exact product and variant. Select a DO to inspect the order, then **Back to reservations** to return. Viewing reservations does not release stock.

Open **Stock** and use search plus the packaging (**All packaging / Bags / Bulk**), strategy, variant and low-stock filters.

| Quantity | Meaning |
| --- | --- |
| On hand | Stock recorded in the ledger |
| Reserved | Part of on-hand stock allocated to orders |
| Available | On hand minus reserved |
| Safety stock | Configured target remaining after order requirements |
| Short | Replenishment shortage against the applicable safety-stock target |

Bags and bulk do not offset each other. Different bag weights or Medication / FMR / OMED variants do not automatically offset each other either. Do not assume that a large total balance is available for every variant.

- **Make for order (MTO):** produce for customer demand; workbook policy `PER ADVICE`.
- **Make for stock (MTS):** meet demand and replenish a numeric safety-stock target.
- **Unconfirmed policy:** a blank workbook policy needs checking; no automatic safety-stock replenishment is assumed.

Select **Manage stock** on a stock row to open its Medication / FMR variant. **On hand**, **Reserved** and **Available** appear first, with the snapshot date. Receiving, return, rework and adjustment fields start with the selected variant; changing those fields to another variant displays a warning. The balances above continue to describe the variant originally opened.

**Selected variant only** filters the loaded product movements; clear it to view all loaded variants. The list displays up to 100 entries from the latest 500 product movements. The complete ledger remains in database backups. Expand **Production policy** for product-wide settings and use **Save stock policy** for edits. Admin can also edit policies directly in Settings.

When scrolling Orders, Stock or Daily stock horizontally, the DO / product identity stays visible. On narrow screens, action columns scroll with the other data to leave room beside the pinned identity.

### Forecast stock and plan replenishment

1. Open **Stock → Forecast** after importing a baseline. Choose **7**, **14** or **30 days**. Use **At risk only** or search for a product and select the correct packaging, Medication and FMR / OMED.
2. Compare the first day below target with the lowest projected closing balance. Each day starts with the previous closing balance. Today's opening includes reserved stock still at the plant.
3. Check the assumptions below before choosing **Plan replenishment**. The form proposes the first risk date, a preferred PM and the quantity needed to cover the largest gap. Adjust the date, PM or quantity and check capacity before choosing **Add to planning**. Review the resulting finish time on the board.

**Planned** counts the unposted balance of pending and running cards on their planned finish date. Past-due cards without a current finish, paused cards and cards with an issue require review. **Expected pickup** uses the Goods Issue Date. Outstanding quantities from earlier dates are assumed to leave today. A forecast changes neither stock nor order status. Only recorded movements change the ledger.

For example, a standard MTS product has 500 Bags on hand and a safety target of 150 Bags.

| Day | Opening | Planned | Expected pickup | Projected closing | Gap to target |
| --- | ---: | ---: | ---: | ---: | ---: |
| 24 Dec | 500 | 300 | 400 | 400 | 0 |
| 25 Dec | 400 | 200 | 500 | 100 | 50 |
| 26 Dec | 100 | 0 | 300 | −200 | 350 |

The first risk is 25 Dec. Producing 350 additional Bags in time would cover the 200-Bag shortage and leave 150 Bags. A negative projection is a warning. Actual stock is unchanged. The standard MTS target applies once to the unmedicated product without an FMR / OMED variant. Other variants are checked against zero.

### Daily stock and physical counts

1. Open **Daily stock** and select the stock date.
2. Filter the product/packaging as needed.
3. Review **Opening, Production, Received, Return, Rework, Issue, Adjustment and Closing**.
4. For a verified physical-count difference, select **Enter physical count**.
5. Check the product and variant, enter the actual counted quantity and a reason, inspect the calculated adjustment, then confirm.

Physical count is the total counted balance, whereas a manual adjustment is the signed change (+ or −). Use the field label to distinguish them. A count correction preserves the original ledger and adds the difference with its reason.

**Manage stock** also supports receiving from other sources, sales returns and rework deductions. Enter the date, movement type, quantity, correct variant and reason. Record normal card output through the production card so its order allocations stay connected.

The baseline/latest count date is a reference point, not an automatic live stock feed. Record subsequent production, collection and other movements, or reconcile to a newer verified count before relying on the balances.

## 7. Create a production plan

![Four PMs after saving a fictional draft on the v0.5.40 Planning board](assets/board-0540.png)

The boxes show saved production. Open a card to inspect its order allocations. The striped intervals are changeovers.

*Illustration: a four-line planning board. The screenshot contains fictional records; the live workspace may use different settings.*

### 7.1 Generate a stock-aware draft

Millplan remembers your last generated planning strategy, same-product grouping and stock replenishment choices for your account on this device. Check these options before generating the next plan. A new draft starts with fresh dates and Issue Date filters. Resuming a saved draft keeps its own choices.

1. Open **Generate planning** from Orders or Planning board. The dialog has three steps: **Choose orders / Adjust draft / Confirm planning**.
2. Choose **Plan from** and **Plan through** for the production dates. Separately, open **Goods Issue Date** and tick the order dates you want to include. Dates do not have to be consecutive: for example, on 2 December you can produce orders with Issue Dates of 3 and 5 December.
3. Review the matching orders and their notes. Adding another Issue Date includes its eligible orders and keeps your earlier exclusions. Removing and reselecting a date in this dialog also remembers individual exclusions. Choose **All matching** to reset the selection. No selected Issue Dates means no new order demand. In-progress work and carryovers are listed separately and are still considered.
4. **Orders first** is the default for new drafts: finish orders earlier, keep batches whole unless splitting finishes on an earlier calendar date or saves at least 30 minutes, and favour a preferred PM within 30 minutes of the fastest whole-card finish. Alternatively, choose **Preference first** to favour the saved PM rules, or **Balance capacity** to favour the earliest same-day finish across available PMs, using preferences to break ties. Choose whether to replenish MTS safety stock, and whether to combine compatible same-product orders with the same Issue Date. Generate the preview.
   Select **Compare plans** to see Orders first, Preference first and Balance capacity side by side. All use the same selected orders, stock options, release time and available PMs. Utilisation includes confirmed production across all selected days. Changeovers and last finish refer to the proposed work. Partially or fully unplanned orders count once under **Unplanned orders**. **Late orders** counts fully scheduled order lines finishing after the Goods Issue Date. Stock replenishment is excluded from these order counts. Check batch counts as an earlier finish may require more splits.

   Choose **Use** under a strategy to adjust that exact draft, or **Back to orders** to change criteria. No production cards are saved during comparison. Compare again if the workspace changed or a proposed start passed.

5. Review **Continue / Carry over / New**, quantities, dates, PMs, order allocations, extra stock, utilisation, estimated completion, late risks and **Unscheduled demand**.
6. Adjust editable quantities, dates or lines. Check that changes still meet the demand and available capacity. Select **Edit order / Edit N orders** on a batch to edit its allocations in a separate view within the same dialog. Each order shows its Goods Issue Date and planned quantity; **Extra for stock** is separate and the batch total updates immediately. **Back to draft** restores your filters, selection and scroll position. These edits stay in the draft until final confirmation.
7. Select **Review planning** to open the final summary. Check the production dates, Issue Dates, proposal counts, line capacity and remaining warnings, then select **Confirm** before the displayed **Confirm before** time. Wait for the save confirmation.

Use **Back to orders**, **Back to adjustments** or the step navigation to review earlier work. Navigation retains the current draft. Changing the selection or planning criteria invalidates that preview and requires generating again. **Resume saved draft** opens the adjustment step; an uncertain save opens the confirmation/retry step.

The four totals above the draft show **Order allocations**, **Stock & extra**, **Order demand unplanned** and **Last new-order finish**. They use all edited new cards, regardless of table filters. Stock includes deliberate extra output. Carryovers and review-blocked orders are shown separately.

Dates containing only orders needing review remain selectable. Expand **Show excluded orders and reasons** to inspect their DOs and quantities. **Open Orders to review** saves an existing draft in this browser before opening Orders; check the flagged order there. This action does not release or schedule it automatically.

MTS receives capacity after eligible order demand, but can run concurrently on otherwise unused PMs. Turn off **Include stock replenishment** for an order-only draft. Existing confirmed cards are not rearranged.

The planning order is **work in progress → unfinished earlier accepted batches → new accepted batches → MTS replenishment**. Orders within a batch keep their original acceptance order. Held, cancelled or review-blocked demand is excluded. Legacy orders without acceptance records do not automatically enter the new-demand queue.

The calculation considers compatible stock reservations and already planned, unreceived quantities. It uses line rates, working hours, changeovers, unavailable periods and line preferences. All four PMs can produce all products; preferences guide assignment rather than prohibit alternatives.

Balanced planning can give an idle PM work usually assigned to another line. It creates no extra order demand and does not move confirmed cards. MTS replenishment is controlled separately and uses the existing stock targets. A selected order that changed or became ineligible requires refreshing the selection before generating again.

Old browser drafts remain available for review, including an uncertain save's original retry. Before regenerating an older draft, choose Issue Dates explicitly; the former date cutoff cannot represent a list of selected dates.

An overdue unstarted/unreceived card can be proposed for rescheduling with its original identity. Started or partially received work continues on its original PM with remaining capacity only. Actual records and historical locked times remain. Confirmation applies the proposed batch; midnight alone does not move cards or duplicate demand.

Some demand may not fit the selected range. Review **Unscheduled demand** and extend the range or adjust a permitted setting rather than assuming everything was scheduled. Unrelated confirmed future cards remain in place.

Each new draft card has an expandable assignment explanation: **Preferred PM**, **Capacity diversion**, **Balanced across available PMs**, **Orders first**, **Soft preference**, or **Earliest available capacity** with preferences off. It describes the capacity available when that card was generated, including required changeover. Changing its date, PM, quantity or start constraint shows **Manual adjustment** rather than presenting the original decision as the current assignment. **Unscheduled demand** shows the recorded blocker and suggested next action, such as extending the date range, checking capacity or correcting bag weight. These explanations do not change scheduling rules; regenerate to obtain reasons for current conditions. Earlier saved drafts remain readable without the new explanation details.

The **Line capacity** matrix groups planning dates into rows and PM1-PM4 into columns. Each cell compares the existing plan with the full proposed draft and shows production hours plus unallocated hours after changeovers. These are full-shift totals and can include elapsed time; draft validation checks the remaining usable time. Confirmed work and unfinished-work proposals are included; card search/PM/date filters do not restrict these totals. **Unavailable** means no working hours, and **Continues beyond shift** highlights carry-over. The same matrix appears at confirmation. On narrow screens, scroll sideways to compare all PMs.

#### Filter and adjust several new draft cards

1. In **New production cards**, search by product, Material code or DO, or filter by PM and draft date. Filters search all new cards before the 50-row pages are shown.
2. Select individual cards or select the current page. The selection count and total MT include cards selected on other pages. Changing a search or filter clears the selection; changing pages keeps it.
3. Open the bulk adjustment controls and choose a target PM, one target date, or both. Leave a field unchanged when you only want to change the other field.
4. Preview the selected cards' original and proposed dates, PMs and completion times. Also review affected cards, utilisation, delivery warnings and any blocking reasons.
5. Apply the adjustment to the draft only when the whole group fits. If any card or affected schedule cannot fit, the whole group stays unchanged; revise the target or selection and preview again.
6. Review the complete draft and use the final **Confirm** action to save production planning to PostgreSQL.

Bulk adjustments apply only to this draft's **new cards**. Carryovers, continuations and already confirmed cards retain their existing workflow. Quantities and order allocations are edited individually. Applying an adjustment does not create production records or stock movements. Search and selection are temporary and are cleared when a draft is regenerated, resumed or discarded.

### 7.2 Draft deadlines, local saves and conflicts

Current-day proposals leave approximately 5–10 minutes for review before their earliest new start. If that start passes, **regenerate** using the remaining capacity. A draft is also invalidated by relevant workspace changes; do not force an old preview into a changed plan.

- **Save draft to this browser** saves a draft only in the current browser and address. It creates no production cards and is not included in database backups.
- **Resume saved draft** reloads that browser's saved draft. Another computer or address has a separate draft.
- **Confirm** saves production cards to PostgreSQL.
- For an uncertain network result, use **Retry connection** or **Check previous save** with the original request. Do not create a second batch while the first result is unresolved.
- A definite rejection preserves the draft and shows its reason/code. Review the latest workspace or regenerate as instructed.

### 7.3 Plan selected orders manually

Use **More → Plan from Orders** on Planning board, or **Plan production** in an eligible order's details. Search/select an order, then set the planning date, PM, quantity, bin and other required details. Use **Add same-product order** to include compatible orders in one batch, review their individual quantities and save.

This is useful when the supervisor wants to choose which due orders to run together. Matching product labels alone are not enough; complete product, packaging and variant compatibility still apply.

### 7.4 Add production without selecting an imported order

Select **Add production** or the **+ / Add** control beside a PM. Choose the date and line, select or type a product, and complete the quantity, packaging, bin, reference and notes required by the form. If the code matches an inventory product, check **Production purpose**, Medication and FMR / OMED. To associate an actual SAP order, use **Choose from order data**, which opens the order-planning workflow; typing a DO reference alone does not create that allocation.

Product search can fill the description from the catalog. Default packaging is applied only to a new entry before quantities are entered; it does not silently replace an existing card's packaging. Manual product entry remains available.

Before saving, check the calculated duration and any carry-over warning. Stock-linked output must retain the correct inventory product and variant; a free-text manual card is not a substitute for a verified stock item.

## 8. Move, combine, split and copy cards

### Zoom and pan the Timeline

Use **4h** or **8h** under the Planning board heading for a closer look at part of a long shift. The **−** and **+** buttons change the zoom percentage. Drag empty space horizontally or swipe on a touch screen. The PM labels stay in place. Dragging a production card still moves the card.

- **Now** centres the current time when it falls within the displayed plan. It is disabled for other periods.
- **Fit shift** returns to the selected shift at 100%. **Full plan** appears when work continues beyond the shift.
- Millplan remembers the zoom level on this device. These controls only change the view. Production hours, quantities and assignments stay unchanged.

### Lock a batch before rearranging the shift

Open a scheduled, unstarted batch and choose **Orders → Lock position** in its details. The PM and planned intervals stay fixed, including changeover. Individual orders cannot be pulled from that batch. Dragging, editing, splitting, combining, cancellation and clearing the day respect the lock. Start still records the actual time and converts the position lock to the normal production record.

Select **Unlock position** to let the scheduler recalculate the batch. A conflicting change to working hours, maintenance or production rates may require unlocking first. A position lock never starts a PM automatically.

### Fill a gap on one PM

Use **Planning board → Timeline** when you want to add one order without moving the rest of the shift.

1. Find the open time on the required PM. Select **Fill gap** or the small **+** inside a narrower opening. The **+** beside the PM name opens the regular production form.
2. Check the PM, date and available time. Search by customer, DO or product. The list shows the remaining quantity after collection, stock reservations and existing plans. Earlier Issue Dates come first. For equal dates, preferred PM matches and shorter changeovers take priority.
3. Check the proposed finish time and changeover. Select one order, enter a bin if known and choose **Add to gap**. Millplan checks the opening and the order again before saving. No other batch may change its scheduled time.
4. If the opening has changed, close the dialog and select a current gap. If no order fits, use **Plan from Data** to plan a partial quantity. Fill gap only offers the full remaining requirement for an eligible order. It does not split orders or suggest stock replenishment.

### Compare and restore planning versions

An Admin can open **Planning board → More → Planning versions** for the selected date. Millplan keeps up to 30 versions per date on the local server, starting with the plan before the first change after this upgrade. Each entry identifies the action, time, account and number of active cards.

1. Select two saved versions to inspect differences without changing anything. To prepare a restore, select **Current plan** on the left and the required version on the right.
2. Check the **After restore** column under the current production rules. **Add** brings an eligible card back. **Cancel** removes a newer unstarted card from the active plan. **Change** can affect its PM, timing, quantity or details.
3. Confirm the listed changes and select **Restore version**. A successful restore becomes another saved version. If the restore is blocked, review the affected orders, locks or other planning dates before trying again.

Started, completed, locked and flagged cards and cards with inventory postings remain protected. Restoring a date leaves orders, receipts, stock balances and collections intact. It cannot retrieve an entire workspace. Clearing business data, resetting the demo or restoring a workspace backup starts a new planning history. Portable backups contain the saved plan but exclude the version list.

### Re-optimise existing production

Choose the planning date, then **Planning board → More → Re-optimise**. Review the before and after times, PM changes, utilisation, late orders, changeovers and work beyond the shift. Late orders count distinct linked orders with a known Issue Date finishing beyond that date in Malaysia.

Read **Difference** as the suggested value minus the current value. For example, **−24 min** means the shift is expected to finish 24 minutes earlier. Utilisation differences use percentage points (pp). Check **Reason / impact** for individual batches, including any that would finish later. Select **Compare timeline** to see each changed batch with current times in grey and proposed times in blue on the same scale. **Show table** returns to the list.

The search tries alternative PMs and positions for eligible unstarted batches on the selected date. It considers remaining time, downtime, changeovers, rates and preferred PMs. Running, completed, locked, restricted and production-recorded batches stay fixed. The search has a work limit and can return a partial improvement or no improvement. It does not create batches for new demand. Use **Generate planning** for that.

**Apply changes** saves the proposal as a group. Review destination bins after PM changes. A preview expires after ten minutes or a workspace change. Refresh the proposal to recalculate. Closing the preview leaves the schedule unchanged.

### Find a batch across dates

Press **Ctrl+K** from the dashboard with other dialogs closed, or select the magnifying glass on the Planning board. Search by DO, customer, product or full material code. Cancelled batches are excluded. Select a result to jump to its planning date. Matching cards and linked order tiles stand out while other batches stay in place. Use the arrows to step through results and **Clear production search** to return to the normal view.

On the Timeline, hover over a batch or focus it with the keyboard for order quantities, customer names and Issue Dates where available. Press **Esc** to dismiss the preview. **Today** and **Tomorrow** are relative to Malaysian time. Quantities such as 20.000 MT appear as 20 MT. This only changes the display.

In Timeline, short production runs show a compact product/quantity summary and an order-count button, instead of squeezed order tiles. Open the count to inspect every order and use **Move order** to choose a PM or compatible batch. Wider runs retain the directly draggable order tiles. The duration width and underlying scheduling calculations are unchanged. Planning dates use an explicit month name (for example, **3 Dec 2026**); a focused date field still uses the native date editor and calendar. Products in order selection use the same short product and packaging label as Orders, with the complete SAP code available by expanding the product details.

| Action | How to use it | Important checks |
| --- | --- | --- |
| **Move** | Drag an unstarted card to another PM/position, or open **Move to another line or position → Apply move** | Review the before/after plan, affected tasks and risks, then **Confirm move**. Verify the destination bin after changing PM |
| **Combine** | Use **More → Combine cards**, or **Combine with other cards** in card details | Select compatible unstarted cards on the same planning date and PM; review due dates, total quantity and individual order allocations |
| **Split** | Open an eligible card → **Split card / quantities** | Divide orders or partial quantities between cards, dates and PMs; every order and extra-stock balance must have zero remaining |
| **Copy** | **More → Copy planning** | Select source/target dates, filter by PM, select cards, adjust quantities and enter new order references |

### Move individual orders inside the Timeline

**Customer orders** identifies a customer batch. Check the linked order count and the earliest Goods Issue Date labelled **Issue**. **Stock replenishment** identifies a run for inventory. Short timeline segments use compact labels to preserve duration. Open the card or use List for full details. A manual card without a recorded purpose stays labelled **Manual production** in its details.

Select **Planning board → Timeline**. Each PM has a horizontal lane; each production box follows the time axis and contains individual DO cards with customer, due date and allocated quantity. The frame width changes with the recalculated production duration. The previous standalone Batches choice now opens this integrated Timeline.

- Drag an order card onto a **PM label** or empty lane space to pull that allocation into its own production run at the end of that PM's schedule.
- Drag it into another compatible production box to combine that allocation with the destination's orders. Both batches must have the same planning date, full product identity, packaging, bag weight, Medication, FMR / OMED and production purpose. Matching short labels alone are insufficient; the PM may differ.
- Use the arrow button beside an order to select the PM and destination batch without dragging. This also supports keyboard operation.
- Drag the batch header to move the entire run through the existing schedule review.
- Scroll the order strip horizontally when a short batch cannot fit every card. Select its **order count** button to view all orders in a dialog and use their move arrows without scrolling the timeline.

An order move transfers its **whole allocation on that card**, which may be only part of its full order quantity. Use **Split card / quantities** for a partial allocation. Extra stock remains in the source box; if no orders or extra quantity remain, that box leaves the board and remains cancelled in History. No stock is produced or collected by moving orders.

For today's and future plans, moving an order or an automatically planned batch also closes unused gaps between eligible unstarted batches on the affected PMs. Today's remaining work starts no earlier than the current time; future work follows the working-day start. Downtime, recorded work, continuation capacity and explicit start constraints remain in effect. Past planning days are not automatically reset.

Only unstarted, unlocked batches without recorded output are eligible. Orders on HOLD, CANCEL or pending review are blocked. Transfers save atomically and recalculate quantities and schedules; review the new finish times, delivery dates and destination bin after changing PM. Different due dates may be combined manually, so check every displayed due date. List remains available for a compact sequence view.

### Combine and split rules

A combined card retains an **Orders in this batch** breakdown with each DO, customer, due date and planned quantity. Production is posted once for the card, allocated in its order sequence; output beyond those allocations becomes compatible stock.

Combining is optional. You can run a near-due 5220 batch, then 5811, then a later 5220 batch. Automatic grouping combines compatible orders with the same due date rather than every order sharing the same short label.

Splitting preserves total quantities: move part of an order to another card without increasing its demand. The original card remains cancelled in History and new cards retain their source relationship. Split/combine does not itself receive stock. Started, output-recorded or locked work is not eligible for these operations. The **Combine cards** dialog requires the same date and PM; reposition whole cards first when needed. Individual order transfers in **Timeline** can cross PMs on the same date, subject to the compatibility checks above.

### Copy rules

Copy planning defaults to the previous day as source and the selected day as target. It copies **manual cards only**; linked Excel-order cards and cancelled cards are excluded to prevent duplicating order demand.

New order references are mandatory because copied references start blank. The copy retains product, packaging, bin, notes and relative line order, appending after existing target work. New cards are unstarted; actual results, pauses, problems, completion details and locked times are cleared. Review target utilisation and carry-over before saving. The original cards remain.

**Undo** is available for the most recent supported move; it is not a general undo for imports, production receipts or collections.

### Clear unstarted planning for one day

Administrators can select a planning date and choose **More → Delete day's planning**. Review the date and card count, tick the confirmation and select **Delete not-started planning**. Only eligible unstarted cards assigned to that date are removed from the board. A shift crossing midnight still belongs to the card's assigned planning date.

Started, completed and production-recorded cards remain. Orders, physical stock and other planning dates remain unchanged. Cleared cards stay as cancelled records in History, and their linked order demand becomes available to plan again. This action is not covered by Undo. If another planner changes the workspace, reload and review before confirming again.

In **Balance capacity** mode, PMs may finish at almost the same time because work is divided according to each line's production rate. This is not a fixed finish-time limit. **Preference first** instead favours the saved product/PM rules. Check the working-day duration and any next-day times before confirming a draft.

## 9. Record actual production

### Production detail tabs

The card header shows product, PM, status, batch quantity and planned time. **Orders** contains allocations, the full planned schedule, remarks and move/split controls. **Production** contains actual times, runtime/stops, production receipts and problem reporting. **Activity** lists the latest 50 loaded workspace events for this card, including any recorded before/after values; this is not a complete stock ledger. Full workspace activity remains in History.

Unstarted cards open on Orders; running and completed cards open on Production. Start production, Record quantity and Mark as done open Production automatically. Switching tabs keeps the mounted forms and remembers each tab's scroll position. While entering a final output, finish or cancel that entry before switching tabs. Arrow keys, Home and End navigate the tabs.

### Card colours

| Appearance | Meaning |
| --- | --- |
| Grey | Not started |
| Blue | Running |
| Yellow | Paused |
| Green | Completed |
| Red | Reported issue requiring attention |
| Hatched time block | Changeover/line clean-up or unavailable time; read its label |

An issue flag is separate from the underlying production status. Resolving an issue restores the existing state; it does not automatically complete the card.

### Start and record partial output

1. Open the production card and verify its product, quantity, PM, orders and bin.
2. Select **Start production** when production actually starts. The current server time is recorded automatically.
3. For an inventory-linked card, select **Record quantity** to focus the receipt input. Enter **New quantity** produced **in this entry** and its **Production date**, using the displayed Bags or MT unit.
4. Select **Record production quantity** and check **Production received into stock**. Repeat as additional output is produced.

Each saved receipt increases stock once and updates the related order progress. Do not post the same physical production again as a separate receiving adjustment.

### Pause, resume and report an issue

Use **Pause production**, enter a reason and **Confirm pause** when production stops. Use **Resume production** when it resumes. Recorded stops are retained; elapsed time includes stops, while elapsed minus recorded stops excludes only those entered pauses.

Use **Report a problem** to flag a card red and describe the issue. Select **Resolve issue** once addressed. A problem flag does not replace a pause record; record a pause separately if production stops.

### Complete production

1. Select **Mark as done**.
2. Enter the **final cumulative actual quantity**, including output already received for the card. Enter whole **Bags** for bagged feed or **MT** for bulk. Check the converted MT and the quantity that will be added to stock.
3. Check the planned-versus-actual difference and add a completion note if needed.
4. Select **Confirm done**. The current time becomes the actual end time; an open pause is closed at the same time.

### Review a production shortfall

If a completed order-linked batch produced less than planned, an Admin can review **Shortfall** in the production details. The top line compares this card's planned and actual output. Each DO below it shows the current balance for the **whole order**, including earlier shortages.

- Select **Review affected orders** to see customer names, Issue Dates and order totals. **Order details** opens the full record.
- Select **Plan remaining quantity** on an open DO to review the suggested quantity, date and PM before saving. The suggestion subtracts collections, stock already reserved for this DO and output still scheduled on other cards. If nothing remains to plan, no extra card is needed.
- Select **Handle later** to dismiss the prompt. Reopen the completed batch to check the latest balance. Dismissing the prompt does not change the order or stock.

For example, a batch planned for 120 Bags finishes with 100 Bags. The card is short by 20 Bags. If 5 additional Bags are reserved for this order and another batch will supply 10 Bags, only **5 Bags** remain to plan. Stock that is incompatible or reserved for other orders cannot cover this shortage.

**Who receives the output?** Each partial or final receipt first covers the associated order. A combined card follows its saved allocations. If an order needs 260 bags and its card produces 270, 260 are reserved for that order. The other 10 can immediately serve another compatible order, so available stock may stay at zero. After a pickup of 100 bags, 160 remain reserved. The same rule applies to bulk MT.

**Use existing stock** controls access to shared stock. Both settings protect the order's own receipts. On startup and backup restore, Millplan recalculates reservations from recorded movements. This does not create receipts or cancel previously saved cards. Review any duplicate cards saved before the update and regenerate old drafts.

For an inventory-linked card, only the unposted difference is added to stock. For example, after recording 40 Bags at 50 kg each, enter **100 Bags** for a final total of 5 MT. Only 60 Bags will be credited. The 40 Bags already received must not be entered again as a separate receipt.

For an incorrect recorded quantity, use **Correct output** in the applicable stock movement with a reason. For supported completed-card changes, use **Edit actual output** and review the effect before saving. Original records are retained; avoid compensating with unrelated movements. An unlinked manual card's actual-output record alone should not be treated as a stock receipt.

### Correct a late Start or Done time

Admin can open a running or completed card, select **Production → Correct actual times**, enter the true start and (for a completed card) end in Malaysia time, and provide a reason. Select **Save corrected times**. A running card has no editable end: complete it with its final output first if production has finished.

Future times, an end before the start, pauses outside the corrected interval and overlapping actual production on the same PM are rejected. The correction retains the card status, quantities, receipt/collection dates and existing schedule constraints. It does not add stock again. **Activity** retains the previous values, corrected values and reason. For an output mistake, use the quantity-correction workflow instead.

### Progress and estimated finish

Actual progress comes from recorded receipts, not from time passing. An **Estimated finish** appears only when there are enough recent, reliable production samples: at least three increasing live records covering at least 15 minutes of active time, with the latest within 20 minutes. Pauses, corrections or stale/insufficient samples can suppress the estimate.

This is not a machine-sensor feed. Faster or slower recorded output may change the estimate, but does not automatically rewrite confirmed cards. Review the remaining plan or regenerate a draft when necessary. Treat **last known** data as potentially stale and use **Retry progress** if offered.

### Plant display

From Overview or Planning board, select **Plant display**. On a phone, open the navigation menu and choose **Plant display**. The dedicated read-only view shows all four PMs, actual running production, the next two pending tasks, recorded output where available, issues and open handover notes. It follows today in Malaysia and refreshes every 15 seconds. A planned time does not automatically start production. Multiple running cards on one PM show a review warning.

Select **Full screen** for a shared screen, **Exit full screen** or Escape to leave browser full screen, and **Back to board** to return to planning. Use a Viewer account for a shared display. Authentication and session expiry still apply. Last connected is the most recent successful workspace check, not the last production edit. A connection warning means the displayed data may be old; retry the connection. Output follows staff entries, not a machine sensor feed.

### Shift handover

Open **Shift handover** from the sidebar. **All open items** includes unresolved records from earlier days. Use **By date** for a handover date and Open/Handled/All status; filter by PM or search notes and saved references. Results use 50-item pages. Overview and Plant display show a compact open-item summary; open the full page to read every note.

#### Submit and acknowledge a shift

1. The outgoing Admin selects **Hand over** for today or chooses **By date** first. Check the date and review the list of unfinished production and unresolved notes through that date. The list includes earlier open work, even if the note list is filtered.
2. Select **Confirm handover**. The submitted list and the sender's username and time are saved. Only one handover for that date can await receipt at a time.
3. The incoming Admin signs in with their own account, selects **Review & acknowledge**, reads the submitted items and selects **Acknowledge**. Earlier unacknowledged shifts remain visible. The record shows the recipient and time.
4. Use **View submitted items** to see what was handed over. Follow up on the live production cards and select **Mark handled** on resolved notes separately. Confirmation never marks production complete or changes inventory.

Viewers can read submissions. Use individual Admin accounts to identify both people. The system records the signed-in username and also permits one account to perform both steps.

#### Prepare a copy for the team

Select **Generate handover summary** for today, or choose **By date** first. Planned MT refers to the planning day. Actual MT covers net production posted to stock on the calendar date, including partial receipts and corrections. Overnight work can therefore appear on different dates. Completed non-stock batches are listed separately. The summary separates recorded pauses from planned downtime. Running PMs, order shortfalls and stock alerts use the current workspace, even when reviewing an older date.

Review the next day's orders and stock follow-ups. Long lists initially show six entries per section. Choose **Include all rows** for the full list. Add any temporary instructions and choose **Copy for WhatsApp** to copy text to the clipboard, or **Print / save as PDF** and choose the PDF printer. Check recipients before sharing. Millplan sends no messages. Closing the preview discards its extra notes.

An Admin selects **Add handover note**, records the handover date, category (Unfinished work, Machine issue or Reminder), optional PM and up to 2,000 characters. Under **Link a production card or order**, search and select optional references. Selecting a card sets its PM; an order linked alongside a card must belong to that card. Username and recording time come from the server. Saving a handover does not change production or stock.

After the instruction has been dealt with, select **Mark handled** and confirm. The note leaves All open items but remains under its original date with who handled it and when. Notes are retained rather than deleted or edited. Viewers can read notes and linked details but cannot add or handle them. Unsaved text is retained after a failed save; review the conflict/connection message before retrying.

V9 business backups include open and handled handover notes. Restoring V1–V8 clears current handover notes after an explicit missing-data warning and retains the previous recovery copy. Accounts/passwords remain separate.

## 10. History and reports

### History

In **Production records**, combine search, planning dates, PM and status filters. The four summary values cover **all matching records**, not just the displayed page:

- Matching records.
- Completed tasks.
- Planned output in MT, excluding cancelled tasks.
- Recorded actual output for completed tasks, with coverage showing how many completed tasks have an actual value.

**Activity log** shows its own search/date-filtered activity count and available change details. Both tabs display **50 entries per page** with range and previous/next controls. Changing a filter or tab returns to the first page. Applied filters also appear as removable chips; select one to clear only that condition.

### Performance

Select **History → Performance** and choose the last 7 days, last 30 days or a date range. These dates are independent of the records and activity filters.

- **Daily actual output** shows completed output in MT. Gaps in the line mean no actual was recorded. A recorded zero is shown at zero. **Planned vs actual** compares all four PMs.
- **Planned utilisation** divides scheduled production minutes by available minutes after downtime. It excludes changeovers. A dash means no production time was available. The trend and colour grid show the last 30 days of longer selections.
- **Downtime Pareto** ranks reasons by minutes lost, with a cumulative percentage line. For example, if one breakdown lasted 80 minutes and ten short stops totalled 20 minutes, the breakdown accounts for 80% of lost time.
- Select **Performance Excel** for PM totals, daily output and utilisation, stop reasons, product rates and order readiness. Select **Print / save performance PDF** and choose a PDF printer to share the charts and tables. Both reports follow the Performance date range. For ranges beyond 366 days, the daily table skips empty dates before the last 30 days.
- Production uses planning dates. Planned MT excludes cancelled work. Actual MT includes completed batches with recorded output. A dash means a measurement is unavailable.
- Rates use total recorded MT divided by net hours of timed runs. They exclude pauses and net runs under one minute. Those short batches still contribute to actual MT. Hover over a daily bar for its rate.
- Stop minutes combine elapsed unavailable periods with actual pauses. Overlapping minutes count once per PM. A stop affecting all four PMs counts for each line.
- Readiness uses past Goods Issue Dates. Production receipts allocated to that order, stock reservations and collections can establish coverage. Orders still short and production-only orders documented as late count against the rate. Unverified cases, including late collections with no earlier proof, are listed separately. This is a measure of documented readiness. It cannot reconstruct missing historical stock allocations.
- **Rate suggestions** always use the last 30 planning days, with at least three timed runs and three net hours on a PM. PM2 special-rate products are excluded. An Admin can review the figures and change rates in **Settings → Production rules**. The analysis never changes rates automatically.

### Export filtered History

In **Production records**, choose **Export filtered results**. The preview uses the current search, planning-date, PM and status filters and includes **all matching records across every page**, even when opened from page 2 or later. The report is a snapshot of the records when the dialog opens; reopen it after changing filters or data.

Choose **Download Excel** or **Print / PDF**. Both include the filter summary, planned quantities excluding cancelled tasks, completed-task actual output and recording coverage. Excel also includes a **Report filters** worksheet. Recorded zero actual output remains zero; missing output stays unrecorded. Capacity and utilisation are omitted because the filters may include only part of a line's schedule. Empty results cannot be exported. Activity logs do not use this production-record export.

### Daily and date-range Excel and PDF reports

Open **Export** on Overview, Planning board or History:

| Option | Scope |
| --- | --- |
| **Excel report** | Selected planning day, all four PMs |
| **Print / save as PDF** | Selected planning day, all four PMs; select the browser's PDF destination |
| **Date range report** | Choose **Selected day**, **This week** or **Custom dates**, plus all PMs or a single PM |

Date-range reports support up to **31 days**. **This week** is Monday–Sunday around the selected planning day. Use **Download Excel** or **Print / PDF** after checking the preview.

**These daily and date-range reports use their own scope.** History search/status filters and pagination do not restrict them. Select report dates and PM in the report dialog, or use **Export filtered results** for the current History conditions. Reports include all records in that scope, list carry-over once under its planning date, and retain cancelled rows while excluding their quantities from planned totals.

## 11. Settings

Coordinate shared setting changes with the person responsible for production planning. Settings can affect future durations, capacity and newly generated drafts.

| Tab | What to maintain |
| --- | --- |
| **Workspace** | Site name, planning-day start and daily available hours; default 07:00–19:00 MYT |
| **Production rules** | Line production rates, changeover rules and **Line preferences** |
| **Unavailable periods** | Downtime plus **Date-specific working hours** for overtime, changed shifts or closures |
| **Products** | Search, add, edit, deactivate or reactivate catalog products and default packaging |
| **Stock policies** | Inventory product parameters, MTO/MTS strategy, bag weights, safety stock and default extra output |
| **Backup & recovery** | Download/restore workspace backups and review automatic backup status |
| **Users & access** | Admin-managed accounts and roles |
| **Desktop** | Installed version, updates, system-tray preference and local tools; desktop application only |

Use **Save settings** for ordinary workspace/rule/downtime edits. Switching tabs keeps the form draft, but leaving the page may prompt about unsaved changes. Catalog and stock-policy forms have their own save controls.

### Rates and working hours

Higher MT/hr shortens planned production duration; more available hours increases daily capacity. For example, 10 MT/hr gives 80 MT over 8 production hours before changeover and other unavailable time are considered. Started/completed historical plan segments remain locked; regenerate unconfirmed drafts after changing rules.

For temporary changes, open **Date-specific working hours**, choose the date, set each PM to **Use normal calendar**, **Custom hours** or **Closed**, enter a reason and select **Apply date hours**. Save ordinary Settings edits first. A dated exception does not make the next day inherit that exception.

### Line preferences

Rules match the complete short product code and packaging. They are editable defaults, not permanent PM restrictions.

| Product | Packaging | Equally preferred PMs |
| --- | --- | --- |
| 5220, 5220M | Bags | PM1 |
| 5220 | Bulk | PM1, PM4 |
| 5811, 5211 | Bags | PM2 |
| 5210 | Bags | PM2, PM3 |
| 5210 | Bulk | PM2 |
| 5222 | Bags | PM2, PM4 |
| Other product/packaging combinations | As applicable | PM3 |

Search, add, edit or delete a rule, change the fallback PMs, or disable preferences. Save with **Save settings**. Demand priority comes first, then earliest available date, preferred PMs and same-day alternatives. Capacity can divert work to another PM rather than waiting an extra day. Rules do not move existing confirmed cards automatically.

### Catalog and stock-policy cautions

Catalog codes are unique without regard to letter case. Deactivation prevents normal future selection; it does not rewrite old cards. Editing catalog descriptions/default packaging affects subsequent input, not existing snapshots.

Configure extra output as a fixed quantity or percentage where needed; no setting means zero. Extra stock is calculated once before splitting demand, so splitting should not add the extra repeatedly. Standard safety-stock replenishment does not pool separate Medication / FMR / OMED variants.

## 12. Backup and recovery

### Download a backup

Open **Settings → Backup & recovery → Download backup**. Save the JSON in an approved location with its date. Workspaces with manual order sources or verification use **V11**. Other database backups remain **V10**. Both formats include production, orders, inventory movements, collections, catalog, settings, reviews, accepted batches, continuation plans and shift handover history. Backups include SAP comparison history when available. Planning and Quick edit drafts stay in the local application profile.

Automatic backup status shows recent success, the next attempt and failures. The desktop application creates a copy every **24 hours** and retains **14** managed successful snapshots; the maintainer can change these settings. The host must be running. Keep a protected copy outside the host disk as well.

### Restore a workspace

Restoration is a maintenance operation: it **replaces**, rather than merges with, the current workspace.

1. Coordinate with other users and download a fresh backup first.
2. Select **Restore JSON backup**, choose the file and inspect its site, counts, dates and warnings.
3. Only when the replacement is intended, select **Replace workspace with this backup**.
4. Check Orders, Stock, Planning and Settings afterward. **Download previous workspace** provides the retained pre-replacement copy when available.

Older versions can omit inventory, reviews or accepted-batch/continuation records. Read the warnings; old orders without admission information do not silently become new auto-planning demand. Full PostgreSQL disaster recovery is handled by the maintainer using the [operations guide](OPERATIONS.md).

Do not use **Reset demo** in a working company workspace. It is for intentionally replacing data with fictional demonstration content. Backups/reports may contain customer and company data; store them in the approved location and do not upload them to the public source repository. Admin manages account access; Viewer can export reports but cannot download or restore database backups.

### Delete business data while keeping configuration

Admin can use **Settings → Backup & recovery → Delete existing data** to start a genuinely empty workspace without loading demo records. Download a separate backup first and coordinate with other users. Review the deleted/kept lists, enter a reason, type **DELETE**, check the acknowledgement and select **Delete business data**.

This deletes planning and actual records, orders/imports, stock balances/movements, reservations, collections, daily stock history and handover notes for the shared workspace. It keeps the product catalog, stock product definitions, safety-stock/extra-output policies, production settings, working calendar and user accounts. The pre-deletion business graph is retained under **Download previous workspace**; it can be restored through the normal backup flow. Another replacement can supersede this recovery copy, so download it when needed. A redundant clear of an already empty workspace is rejected.

After deleting, import a new stock baseline and then SAP orders before generating a fresh plan. This device's saved planning draft is cleared; drafts on other devices become stale and must be regenerated. Routine daily imports do not require deletion.

## 13. Troubleshooting

| Symptom | What to check or do |
| --- | --- |
| Dashboard will not open | Open Millplan from the desktop/Start menu and wait for startup; confirm the correct address. Remote access also needs the host and tunnel running |
| Connection/storage warning | Keep the open form and use **Retry connection** after service is restored; do not switch to the offline workspace as a retry |
| Another planner changed the workspace | Reload/review the latest data using the offered control. Check your retained entries before saving; regenerate a stale planning draft |
| Save outcome is unknown | Use the original retry/check action. Do not submit a second batch or duplicate receipt |
| Draft rejected or confirmation time passed | Read the displayed reason/code, retain the draft, review current stock/plan/settings, then regenerate. A rejection does not mean cards were saved |
| Generate produces no new cards | Check stock coverage, existing schedules, held/cancelled/review-blocked orders, eligible accepted batches, planning range and capacity; no new cards can be correct |
| SAP import finds no orders | Check the read-only earliest accepted date and actual **Goods Issue Date**, not just file name or delivery description. Review excluded dates and filters |
| Import preview crossed midnight | Preview the retained file again against the new server date |
| Existing SAP orders did not change | Expected: imports add new identities and retain duplicates. Use Import review queue for eligible, verified differences |
| Baseline confirmation is disabled | Review detected rows, dates, differences, reconciliation checkbox/reason and the final acknowledgement; resolve validation errors |
| Order says Stock ready immediately | Compatible existing stock covers it. Check reservations and latest count date; this is not new completed production |
| Card cannot move/combine/split | Check whether it started, has output or a locked plan; check complete product/packaging/variant compatibility and workspace conflicts |
| Order or product seems missing | Clear search and filters, check packaging, page/date range and full material identity; check whether the catalog entry is inactive |
| Output or collection is rejected | Check Bags/MT, saved bag weight, variant, already posted amounts and remaining stock/order quantity. Use correction/reversal for an incorrect earlier record |
| No estimated finish | There may be insufficient recent samples, a pause, correction or stale connection; this does not imply zero production |
| Report does not match History filters | Use **Export filtered results** for current production-record filters across all pages. **Date range report** uses its own dates/PM; quick reports use the selected planning day and all PMs |
| Saved draft is missing on another computer/address | Browser drafts are local to the browser and origin; only confirmed cards are shared through PostgreSQL |

When reporting an issue, include the page, action, planning/report date, relevant DO/card reference and exact error code. Use a redacted screenshot where possible. Do not post private workbooks, passwords, tunnel tokens or database backups in public GitHub issues.

## 14. Worked example and glossary

### Fictional MTO order

An order requires **100 Bags at 50 kg**. There are **30 compatible Bags** available and no existing schedule.

1. Stock reserves 30 Bags; the remaining production shortage is **70 Bags = 3.5 MT**.
2. Confirm a 70-Bag card and start it when the run actually begins.
3. Record 40 Bags of new output. Those bags enter stock and update progress.
4. When the final total produced on this card is 70 Bags, select **Mark as done** and enter **70 Bags**, including the 40 Bags already recorded. The form shows the equivalent **3.5 MT** for 50 kg bags. Only the remaining 30 Bags are received.
5. The 30 original Bags plus 70 produced Bags cover the order. Record actual collection separately, for example 60 Bags followed by 40 Bags. Only after full collection is the order Delivered/OUT.

If this product is MTS with a **20-Bag safety-stock target**, the combined requirement becomes **90 Bags = 4.5 MT** before any additional configured extra: 70 Bags for the shortage plus 20 Bags to retain after collection. Splitting that plan must not add another 20 Bags on each child card.

### Terms

| Term | Meaning in Millplan |
| --- | --- |
| PM | Pelleting production line, PM1–PM4 |
| DO | Delivery-order reference; used with complete Material code to identify an imported order |
| MT | Metric tonne; 1,000 kg |
| Baseline | A verified starting stock position with available historical daily breakdown |
| Ledger | Retained stock movements used to calculate balances |
| Reservation | Existing stock allocated to an order; it does not remove goods from on hand |
| Receipt | Production or other accepted goods added to stock |
| Collection / Issue | Goods taken by the customer and deducted from stock |
| Changeover | Planned time for changing product or cleaning a line |
| Carry over / Continue | Proposed rescheduling or remaining capacity for unfinished work, preserving original records |
| Draft | A proposal requiring confirmation; saving it to the browser does not create production cards |
| MTO / MTS | Make for order / Make for stock |

For technical support and deployment procedures, see [Operations](OPERATIONS.md). For detailed inventory rules, see [Inventory workflow](inventory-workflow.md).
