<p align="center">
  <img src="src/assets/ffm-logo.jpg" alt="FFM logo" width="100">
</p>

<h1 align="center">Millplan</h1>

<p align="center">
  Stock-aware pellet production planning for PM1–PM4.<br>
  Import Excel orders, review production capacity, record output and track customer collection in one workspace.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript 5.9">
  <img src="https://img.shields.io/badge/Node.js-24-5FA04E?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 24">
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL 16">
  <img src="https://img.shields.io/badge/Windows-Desktop-0078D4?style=for-the-badge&logo=electron&logoColor=white" alt="Windows desktop">
  <a href="https://github.com/shiebin-bit/pellet-planning-dashboard/actions/workflows/ci.yml"><img src="https://github.com/shiebin-bit/pellet-planning-dashboard/actions/workflows/ci.yml/badge.svg?branch=main" alt="Verify dashboard CI"></a>
</p>

<p align="center">
  <a href="#preview">Preview</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="docs/USER_MANUAL.md">User Manual</a> ·
  <a href="#documentation">Documentation</a>
</p>

**Millplan 0.5.43** adds an illustrated **User manual** with 24 tasks, 83 steps and a seven-stop **Guided tour**. Search in English or Chinese, enlarge screenshots and move between steps with the arrow keys or a swipe. Viewers see six read-only tasks.

**Millplan 0.5.42** lets Admins [edit order quantities](docs/USER_MANUAL.md#edit-order-and-confirm-bulk-demand) in Bags or MT. SAP orders retain the original quantity alongside the demand used for planning. Manual and WhatsApp orders can be updated directly. Regenerate open drafts after reviewing the new stock reservations.

**Millplan 0.5.41** adds [audited order editing and Bulk demand confirmation](docs/USER_MANUAL.md#edit-order-and-confirm-bulk-demand). Enter the quantity confirmed by Sales before scheduling new SAP Bulk orders. The original SAP maximum stays visible. Open **User manual** in the sidebar for searchable offline instructions in English and Chinese.

**Millplan 0.5.40** blocks invalid SAP material codes in direct and manually mapped Excel imports. See [SAP import instructions](docs/USER_MANUAL.md#43-sap-orders-future-orders-only) for how to correct a rejected cell.

**Millplan 0.5.39** adds a 7, 14 or 30-day [stock forecast](docs/USER_MANUAL.md#forecast-stock-and-plan-replenishment), [SAP follow-up](docs/USER_MANUAL.md#check-which-orders-disappeared-from-sap), [multi-order collections](docs/USER_MANUAL.md#collect-several-orders-in-one-visit) with Excel and PDF reports, and [Quick edit recovery](docs/USER_MANUAL.md#resume-a-quick-edit-draft) with field-level conflict review.

**Millplan 0.5.37** adds order selection across pages, a planning impact preview for holds and cancellations, and Timeline zoom with pinned PM labels. Orders now separate readiness from customer pickup. See the [English user manual](docs/USER_MANUAL.md#5-orders-and-customer-collection) for worked examples.

**Millplan 0.5.34** adds daily planning version comparison and guarded restore, a live attention bell, shift submission and acknowledgement, and performance charts with dedicated Excel and print-to-PDF reports. The [English user manual](docs/USER_MANUAL.md) covers all four workflows.

**Millplan 0.5.32** lets planners fill an open PM slot without moving existing batches, review outstanding demand after a short run, edit pasted Excel rows in place and compare proposed schedule changes on a timeline. See the [User Manual](docs/USER_MANUAL.md) for the daily workflow.

**Millplan 0.5.31** adds **Lock position** on unstarted batches and **Planning board → More → Re-optimise** for reviewing a revised shift before saving. Use **Orders → Paste orders** to enter up to 200 WhatsApp or manual requests from Excel. **History → Performance** compares PM output, rates, downtime and documented order readiness.

For cross-date production search, use the magnifying glass on the Planning board. Press **Ctrl+K** to find a DO, customer, product or material and jump to its batch. In **Quick entry**, review a late start or record downtime. In **Stock**, select a reserved quantity to see which orders hold it.

Millplan lets planners compare three draft strategies using the same orders and capacity. Quick entry shows the current production pace and the next batches at risk. Shift handover prepares an editable note for copying or printing. Use **My account → Dashboard density** to fit more information on screen. The smaller Add order dialog also offers recent customer and product shortcuts.

**Planning board → More → Delete day's planning** clears only eligible unstarted cards on the selected planning date. Existing production records, orders and stock are preserved.

## Orders received outside SAP

Admins can enter WhatsApp or manual requests in **Orders > Add order** and verify customer changes in the order details. When the SAP export arrives, review suggested links before adding new demand. A linked order keeps its production and stock history. Bagged production uses whole Bags at completion and shows the MT equivalent and remaining stock credit. See the [operator instructions](docs/USER_MANUAL.md#add-a-whatsapp-or-manual-request).

## About

Millplan connects the daily work that otherwise lives across SAP exports, stock spreadsheets and a manually maintained production schedule. Planners can see what is already available, what still needs production and how that work fits across four pelleting lines. Supervisors can record actual output and stops, while order progress continues through partial customer collection.

The Windows desktop application bundles the dashboard, its API and PostgreSQL 16. Install it once and open Millplan from the desktop or Start menu; no separate Node.js or database installation is needed. The same API remains independently runnable for future server deployment. A new installation starts empty; demonstration data is loaded only through an explicit action.

**Reviewed against the implementation: 8 December 2026.** For step-by-step operating instructions, see the **[English User Manual](docs/USER_MANUAL.md)**.

## Preview

![Four-line planning board with fictional demonstration records](docs/assets/planning-board.png)

The board offers Timeline and List views. Timeline shows each production run as a horizontal box containing individual order cards; its width follows planned duration. Grey, blue, yellow, green and red distinguish unstarted, running, paused, completed and issue states. On phones, planning defaults to a per-line list.

The image uses fictional demonstration records. This repository contains source code and test fixtures; company workbooks, customer records, backups and credentials are excluded.

## Features

| Page | Current capabilities |
| --- | --- |
| **Overview** | Live PM1–PM4 runs, output, next batches and quick entry, daily planned quantity, within-shift plan, received stock, planned utilisation, daily line timeline, weekly capacity, priorities and recorded stops |
| **Planning board** | PM1–PM4 Timeline/List, draggable order allocations inside time-scaled batches, manual production, stock-aware drafts, reviewed whole-batch moves, combine/split, copy planning and browser draft recovery |
| **Orders** | Separate stock/SAP import modes, future order acceptance, named personal filters with MYT-relative dates, per-order production/collection journals, planning controls and import difference reviews |
| **Stock** | Separate Bags/Bulk balances, reservations and available quantities, MTO/MTS policies, safety stock, extra output, variant filters, Daily stock and physical-count adjustments |
| **Shift handover** | Open items across days, date/PM/status/search filters, linked production/order references, server-recorded staff/time and retained handled history |
| **History** | Production records and activity logs, date/PM/status/search filters, statistics and Excel/PDF exports across all matching records, removable filter chips and 50-entry pagination |
| **Settings · Admin** | Working calendar, line rates and changeover, exact-product PM preferences, downtime and dated shift exceptions, product catalog, stock policies, backup/recovery, user accounts and desktop service diagnostics |

### Accounts and permissions

Millplan requires sign-in. **Admin** manages accounts and all business operations. **Viewer** can view Overview, Planning, Orders, Stock and History and export Excel/PDF reports; editing, importing, planning changes, stock movements, settings and backups are restricted to Admin. These restrictions are enforced by the API as well as the interface. There is no public registration.

On the first launch after installation or upgrade, create the first Admin from the **host desktop application**. Accounts use a username only. Choose your own password of 8–128 characters; no default account is shipped. Admin creates staff accounts under **Settings → Users & access** with temporary passwords. Staff must change the temporary password before opening business data. **My account** provides password change and sign-out. Sessions expire after 12 hours; account disable, role change or password reset ends existing sessions.

Existing PostgreSQL records remain in place when authentication is added. Portable workspace backups preserve business data separately from user accounts; restoring one does not replace accounts or passwords. See [account setup and recovery](docs/OPERATIONS.md#accounts-and-access) for deployment details.

### Planning cards and production records

- Plan an individual order or compatible same-product orders together, with a separate DO/customer/due-date/quantity breakdown inside the card.
- Optionally group same-product orders with the same due date during draft generation; later demand can remain in a separate batch.
- Move unstarted work after reviewing the affected schedule, utilisation, bin assignment and delivery risk.
- Moving an order or generated batch closes unused gaps on the affected PMs for today's and future plans. Working hours, downtime, recorded work and explicit start constraints still apply.
- Combine compatible unstarted cards on the same date and PM, or split orders/partial quantities across new cards while preserving every allocation and extra-stock total.
- In **Timeline**, drag an order into a compatible batch on any PM, or onto a PM label / empty line space to pull it out. Batch quantities, widths and schedules recalculate together; extra stock stays in the source batch. Narrow batches have a scrollable order strip and a **View orders** button. The arrow button offers the same move without dragging. Started, locked or output-recorded batches cannot transfer orders.
- Copy eligible manual cards to another date with new order references. Linked Excel-order cards are excluded to avoid duplicate demand.
- Start and finish at the current server time. Admin can correct actual start/end times with a reason when an action was recorded late, without posting output again. Record incremental production receipts, pauses, issues and auditable corrections.
- Show recorded output and an estimated finish when enough recent, reliable samples exist. Progress is based on entered output; it is not a machine-sensor feed or measured OEE.

### Plant display and shift handover

**Overview → Quick entry** puts live runs, pauses, issues and the selected day's next batches on one screen. Admins can start, record partial stock receipts, pause, resume and complete production here. **Full overview** restores the order reminders and statistics. On the planning board, batch labels distinguish customer work from stock replenishment and show the earliest linked Goods Issue Date when available. See the [quick entry instructions](docs/USER_MANUAL.md#quick-entry).

Open **Plant display** from Overview or Planning for a read-only four-PM screen with current production, next scheduled work, recorded output, connection freshness and open handover items. It follows Malaysia today and refreshes every 15 seconds; use **Full screen** for a shared screen and a Viewer account for viewing. Planned times never start a card automatically.

**Shift handover** retains unfinished-work, machine-issue and reminder notes with optional PM/production/order links. Admin records and marks items handled; Viewer reads. Unresolved notes remain visible across days, with date/line/status/search filters and handled history. Saving notes does not alter stock or production.

### Reports

Export the selected planning day to Excel or browser Print / Save as PDF. Date-range reports support up to 31 days and a selected PM or all four lines. **History → Export filtered results** instead uses the current search, planning-date, PM and status filters across all pages, with a filter summary in the Excel/PDF. Capacity and utilisation are omitted from this filtered report. The existing daily and date-range reports retain their separately selected scope.

## Daily Workflow

1. **Establish or reconcile stock.** Review the latest dated stock report, or maintain the ledger through actual movements. The last count date is visible so old balances are not mistaken for a current physical count.
2. **Import future SAP orders.** Choose whether new orders use compatible existing stock, then review eligible dates, packaging counts, exclusions and duplicates before confirming.
3. **Review demand.** Check reservations, shortages, held/cancelled orders and any import differences requiring attention.
4. **Prepare a plan.** Generate a reviewed draft or select orders manually. Continue unfinished work before new demand, then replenish applicable MTS targets.
5. **Record production.** Start the card, enter new receipts as output occurs and complete it with the final cumulative actual quantity.
6. **Record collection.** Deduct only what the customer actually takes, including partial collections. Review History or export the required report.

### Two Excel Import Modes

| | Baseline import | SAP orders |
| --- | --- | --- |
| Workbook source | Upper stock table on dated sheets such as 26th or 27th | Direct SAP exports (including `Sheet1`), or `bag order` and `bulk order` |
| Purpose | Establish stock, retain daily stock reports and reconcile Closing differences | Accept new customer orders for the next production demand queue |
| Date rule | Detected stock-report date, reviewed before confirmation | **Goods Issue Date > server Malaysia today** |
| Existing records | Existing ledger movements remain; approved differences become adjustments | DO + complete Material code identifies duplicates; existing values remain unchanged |
| Excluded data | Lower order table, order Remark, Medication and FMR / OMED fields | Today, older and invalid/missing Issue Dates |

SAP tables are recognised by their column headings, so direct exports do not need renamed worksheets or extra manual fields. In **SAP orders**, select or drop one workbook or a pair of bag and bulk exports. Check the combined preview before saving. Packaging comes from **Sales Unit**. Additional columns such as Storage Location do not require mapping.

Re-imports do not automatically overwrite order quantities, dates, statuses or manual fields. Changed candidates enter the **Import review queue** for permitted, reasoned corrections. A row missing from a later workbook does not delete an order or mark it collected. If a preview crosses midnight, the server requires a new preview against the new eligible day.

Excel import reads saved data and cached formula results. It does not execute macros or recalculate workbooks. Recalculate and save edited formulas in Excel before importing.

Combined-day stock sheets such as `05.06th` are imported once, using the date saved in **R14**. They are not split into invented daily reports. The saved date must fall within the named day range. Existing stock is reconciled against the reported Closing through the normal reviewed adjustment flow.

### Stock and Order Rules

| Rule | Behaviour |
| --- | --- |
| Product identity | Complete SAP Material code remains the matching identity; the readable short label comes from the FS description and retains suffixes such as 5220M or 5220CCB |
| Stock compatibility | Bags/Bulk, saved bag weight and Medication / FMR / OMED variants are kept separate |
| Precision | Whole Bags; bulk inventory and order allocations to 0.001 MT; saved bag weight supports MT conversion |
| Available stock | On hand minus reserved stock |
| MTO | Produce the remaining shortage after eligible stock and existing unreceived plans; imports can require own production instead of consuming general stock |
| MTS | Meet demand and replenish a numeric safety-stock target; PER ADVICE means MTO, and blank policies require confirmation |
| Production reservations | Each linked order gets first claim on its uncollected output up to the outstanding order quantity. Surplus becomes compatible shared stock. The import stock option controls whether an order can also use shared stock. |
| Extra output | Fixed or percentage extra is configured per stock product and applied once before splitting |
| Stock ready | Existing compatible stock covers the outstanding requirement; no new production is implied |
| Production complete | Production completion is recorded separately from customer collection |
| Collection | Each actual collection deducts stock once; full collection marks the order Delivered/OUT |
| Corrections | Original production, collection and adjustment records are retained with correction/reversal reasons |

**Example:** with 30 available Bags against a 100-Bag order, the production shortage is **70 Bags**. With a 20-Bag MTS target, the total suggestion is **90 Bags** before any additional configured extra.

Incremental production receipts use the card's native Bags/MT unit. **Mark as done** takes the final cumulative total in whole Bags for bagged feed or MT for bulk, including output already received; inventory-linked cards post only the difference. See the [manual's worked example](docs/USER_MANUAL.md#14-worked-example-and-glossary).

### Automatic Planning and PM Preferences

The default demand order is **work in progress → unfinished earlier accepted batches → new accepted batches → MTS replenishment**. Within a batch, the original acceptance order is retained. Stock-ready demand and quantities already covered by unfinished plans are not generated again. Held, cancelled and review-blocked orders are excluded.

Drafts distinguish **Continue**, **Carry over** and **New**. Overdue unstarted/unreceived work can be rescheduled using its original card. Started or partially received work stays on its original PM with only its remaining capacity reserved. Existing actual records remain; midnight alone does not move cards.

Default working hours are **07:00–19:00 MYT (Asia/Kuala_Lumpur)**. Available hours, rates, changeover, downtime and dated overtime/closure exceptions are configurable. The PM defaults below can be edited or disabled in **Settings → Production rules → Line preferences**.

| Exact product label | Packaging | Equally preferred lines |
| --- | --- | --- |
| 5220, 5220M | Bags | PM1 |
| 5220 | Bulk | PM1, PM4 |
| 5811, 5211 | Bags | PM2 |
| 5210 | Bags | PM2, PM3 |
| 5210 | Bulk | PM2 |
| 5222 | Bags | PM2, PM4 |
| Other combinations | As applicable | PM3 |

Demand priority and the earliest available date come before line preference. Same-day capacity can divert work to another PM. Preferences are exact matches, so 5220M, 5220MER and 5220CCB are not interchangeable. Changing rules affects regenerated drafts; it does not automatically move confirmed cards.

Draft generation separates production dates from **Goods Issue Date**. Select one or more Issue Dates, including nonconsecutive dates, then include all matching eligible orders or select individual DOs. In-progress work and carryovers remain visible separately. **Orders first** is the default for new drafts: it favours earlier order completion, keeps batches whole unless splitting finishes on an earlier calendar date or saves at least 30 minutes, and favours a preferred PM when it finishes within 30 minutes of the fastest whole-card option. **Preference first** keeps the usual PM allocation; **Balance capacity** favours the earliest same-day finish across PMs while accounting for rates, changeovers and unavailable time. MTS replenishment has its own option and receives capacity after selected eligible orders; it may run concurrently on spare PM capacity. Dates containing only review-blocked orders remain visible with excluded DOs, quantities and reasons. Draft totals show allocated order MT, stock/extra MT, unplanned order MT and last new-order finish, recalculated after edits. These modes do not move confirmed cards.

Use **Orders → Quick edit** to update Goods Issue Dates, internal remarks and eligible Medication or FMR / OMED fields on the current page. When a date changes, **Review affected planning** in Orders or Planning shows affected batches and possible late finishes. An admin can keep the schedule or move an eligible pending batch after checking its new finish time.

Admins can save independent **Order notes** on each DO. Viewers can read them, and the notes appear in order selection and production details. SAP imports preserve these notes and keep the original Excel Remark/status separately.

Current-day drafts leave a short review window and display **Confirm before**. Expired or stale drafts must be regenerated, with specific rejection reasons shown. **Save draft to this browser** is separate from confirming cards to PostgreSQL. For uncertain saves, retry/check the original request so it cannot create a second batch.

New draft cards can be searched by product/Material/DO and filtered by PM/date before pagination. Select individual cards or the current page, then preview a bulk PM/date change. Selection survives page changes and clears when filters change. The whole adjustment is blocked if any affected schedule cannot fit; applying changes updates the draft only. Quantities remain individually editable, and carryovers/continuations retain their existing workflow.

## Quick Start

### Windows Desktop

Download the latest **Millplan Setup .exe** from **Assets** on [GitHub Releases](https://github.com/shiebin-bit/pellet-planning-dashboard/releases/latest). Open the downloaded file to start the setup wizard: choose an installation folder, choose whether to create a desktop shortcut, then install. A Start menu shortcut is also created. Downloading the file alone does not install the app. The application starts its own local PostgreSQL database and opens the planning workspace in a desktop window. Daily operation uses the shortcut and tray menu; no launch/stop scripts are needed.

From 0.5.1, **Settings → Desktop → Check for updates** checks this repository's published releases. Download and restart/install are explicit choices; installation requires the current Millplan Admin session and a clean API/PostgreSQL shutdown. Updates preserve the private data directory. Versions before 0.5.0 require one manual upgrade to gain this feature.

Version 0.5.1 moves updates into **Settings → Desktop**, with inline release notes and download progress. This tab also controls whether closing the window keeps Millplan in the system tray and provides local backup, log-folder and quit actions. Desktop preferences save immediately on this computer, separately from shared planning settings. The File/Help menu bar is removed; the tray menu remains available.

Version 0.5.2 preserves the exact installation folder during in-app upgrades and keeps shortcut handling separate from the interactive install wizard. If a desktop shortcut is missing or points to an old folder, an Admin can use **Settings → Desktop → Create desktop shortcut** to create or repair it for the currently running installation. Automatic updates do not recreate shortcuts that the user deliberately removed.

Version 0.4.2 aligns the desktop runtime with NDA Tracker's Electron 45.3.4 and ordinary-file packaging, and starts the API in a supervised background process. PostgreSQL 16, existing accounts/data, HTTP 8080 and PostgreSQL 5434 are retained. Early startup diagnostics are available when the main window cannot open; see [Troubleshooting](docs/OPERATIONS.md#troubleshooting). Company-PC compatibility still needs verification on the target machine.

- Windows 10/11 x64; a normal user installation does not require administrator access.
- No separate Docker, Node.js, PostgreSQL or browser setup is required on the destination PC.
- Company orders and stock are **not** bundled in the installer. A fresh installation starts empty.
- Data and backups are stored separately under `%LOCALAPPDATA%\FFM\MillPlan`, surviving application updates and normal uninstall/reinstall.
- By default, closing the window keeps the application in the system tray. Use **Quit** to shut down the API and PostgreSQL safely.
- The local dashboard is also available at `http://127.0.0.1:8080` while the desktop app is running. PostgreSQL remains on `127.0.0.1:5434` for DataGrip.

For company rollout, copy the installer rather than this repository or your private data directory. To transfer a workspace, use an explicitly selected backup through Settings. For full database migration and recovery, see [Operations](docs/OPERATIONS.md).

### Build the Windows Installer

On a Windows development machine with **Node.js 24.x**, npm and the Visual Studio C++ x64 redistributable files (C++ Build Tools component):

```powershell
npm ci
npm run desktop:dist
```

The build downloads a pinned PostgreSQL Windows runtime and verifies its SHA-256 before packaging it. The installer contains the runtime, so the destination computer does not download PostgreSQL on first launch. Build outputs are ignored by Git. Local builds are unsigned unless signing credentials are supplied by the maintainer.

For desktop source development, use `npm ci` followed by `npm run desktop:dev`; this prepares the PostgreSQL runtime and application assets before opening Electron. See [Maintainer scripts](scripts/README.md) for the retained build and backup tools.

### Native Development

The web API remains available without Electron. Use an existing native PostgreSQL 16 database, copy [.env.example](.env.example) to a private `.env`, and set its connection URL:

```powershell
npm ci
npm run build
npm run server:dev
```

In a second terminal, run `npm run dev`. Use a dedicated development database; do not run mutation tests against the company workspace.

| Service | Address |
| --- | --- |
| Desktop / built dashboard and API | `http://127.0.0.1:8080` |
| Vite development UI | `http://127.0.0.1:5178`; `/api` proxies to port 8080 |
| Desktop PostgreSQL / DataGrip | `127.0.0.1:5434` |

Only one API may own port 8080. `npm run preview` previews frontend assets; `npm start` serves the built application and API. Desktop configuration is separate from the source checkout's `.env`.

## Architecture and Stack

```mermaid
flowchart LR
    Excel[Excel stock reports and SAP exports] --> UI[React dashboard]
    UI --> API[Node.js / Express API]
    API --> Rules[Planning and inventory rules]
    API --> DB[(PostgreSQL 16)]
    DB --> Snapshots[V10 / V11 workspace backups]
    DB --> Dumps[Full PostgreSQL dumps]
    UI --> Reports[Excel and print / PDF reports]
```

| Layer | Implementation |
| --- | --- |
| Interface | React 19, TypeScript 5.9, Vite, Lucide, dnd-kit |
| API and rules | Node.js 24, Express 5, shared TypeScript domain rules |
| Persistence | PostgreSQL 16, SQL migrations, transaction/version checks and command retry deduplication |
| Workbook processing | ExcelJS; browser printing for PDF |
| Verification | Vitest, Node test runner, Playwright Chromium and isolated PostgreSQL databases |
| Deployment | Electron Windows installer with bundled PostgreSQL; standalone API for server deployment; optional Cloudflare Tunnel |

```text
pellet-planning-dashboard/
├── .github/workflows/   # Verification workflow
├── src/
│   ├── components/     # Dialogs, cards, inventory and shared interface
│   ├── domain/         # Scheduling, quantities, commands and reports
│   ├── lib/            # API clients, browser drafts and workbook handling
│   └── pages/          # Overview, Planning, Orders, Stock, History, Settings
├── server/
│   └── migrations/     # Database schema migrations
├── scripts/            # Desktop build, runtime preparation, backup and demo-history tools
├── tests/              # API and browser integration tests
├── docs/               # User manual and technical documentation
└── desktop/            # Windows lifecycle, local PostgreSQL and installer configuration
```

### Configuration and Remote Access

Use [.env.example](.env.example) as the public reference; keep the real `.env` private.

| Configuration | Purpose |
| --- | --- |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Database configuration; changing `.env` alone does not rotate an existing database role password |
| `PORT` | Standalone API port; default 8080, bound to loopback |
| `DATABASE_URL`, `HOST` | Standalone API connection and bind address |
| `ALLOWED_ORIGINS` | Exact additional browser origins for development or a configured HTTPS proxy |
| `AUTOMATIC_BACKUP_INTERVAL_HOURS`, `AUTOMATIC_BACKUP_RETENTION_COUNT` | Snapshot interval and retained successful copies; defaults 24 and 14 |

The desktop app manages its private configuration under `%LOCALAPPDATA%\FFM\MillPlan`. Both the API and PostgreSQL listen only on loopback; the source `.env` is used only for standalone server/development commands.

A configured Cloudflare Tunnel can route an HTTPS hostname to the local app. The host, desktop application (including its tray process) and connector must stay running. Remote visitors must sign in with an Admin-created account. `ALLOWED_ORIGINS` validates browser requests; account roles authorize operations. See [Cloudflare Tunnel](docs/OPERATIONS.md#cloudflare-tunnel) for proxy settings. Cloudflare Access can provide an additional deployment boundary.

## Backup and Recovery

| Backup | Contents and use |
| --- | --- |
| **V10 / V11 workspace JSON** | Planning, catalog, settings, orders with stock-use choices and, in V11, entry sources, SAP links and the latest verification, inventory/collection history, reviews, progress, accepted batches, continuation plans and handover history; download/restore through Settings |
| **Automatic snapshots** | The desktop API writes versioned JSON under the private data directory every 24 hours by default, retaining 14 managed successful copies; Settings displays status and failures |
| **PostgreSQL dump** | Full database recovery, including metadata and command receipts; use the tray's **Back up database…** action; maintainers can also run `.\scripts\backup.ps1` |
| **Browser-local draft** | Proposal stored in one browser/origin; outside database and workspace backups |

Workspace restoration previews then **replaces** the active workspace, retaining the preceding recovery copy; it does not merge records. Versions 1–8 remain readable with warnings for omitted data. Restoring an older backup without handover data clears current handover notes, retaining them in the previous recovery copy. Old orders without accepted-batch metadata do not automatically enter the new-demand queue.

Keep protected copies outside the host disk and verify restores in a separate database. The PostgreSQL data directory is persistent storage, not a backup. Recovery procedures are in [Operations](docs/OPERATIONS.md#backups).

Opening `dist/index.html` directly with a `file:` URL does not open a workspace. Use the desktop shortcut or the running authenticated API; browser-only records cannot bypass sign-in. Legacy JSON files can still be restored by an Admin through the supported backup flow.

## Verification

Basic checks:

```powershell
npm test
npm run build
npm audit --omit=dev
```

Database/browser tests require a disposable database and an isolated loopback test server. Follow [Testing and verification](docs/TESTING.md) before running `npm run test:api` or `npm run test:browser`: these suites can truncate or replace their configured test workspace and must never target company data.

[GitHub Actions](.github/workflows/ci.yml) runs on pushes and pull requests using Node.js 24 and PostgreSQL 16. It installs the lockfile, runs domain/dependency/backup tests, builds, audits runtime dependencies, exercises the API and runs the complete browser suite configured in [package.json](package.json). The badge links to the current result; CI verifies source and does not deploy the application.

Coverage includes stock-only and future-date imports, duplicates and reviews, precise quantities, MTO/MTS, multi-order allocation, card splits, carryover, PM preferences, calendar exceptions, actual output/collection, stale drafts, conflicts, retry safety, restore and responsive interactions.

## Documentation

| Guide | Audience and purpose |
| --- | --- |
| **[Two-page Quick Start — English](docs/QUICK_START.md)** | Daily workflow with printable [Word](docs/Millplan_Quick_Start_EN.docx) and [PDF](docs/Millplan_Quick_Start_EN.pdf) |
| **[Maintainer handoff](docs/HANDOFF.md)** | Current deployment, backup-format boundaries and IT transfer checklist |
| **[User Manual — English](docs/USER_MANUAL.md)** | Daily operators: feature explanations, step-by-step workflows, troubleshooting and worked example |
| [Inventory workflow](docs/inventory-workflow.md) | Detailed stock, import, reservation and scheduling rules |
| [Operations and handoff](docs/OPERATIONS.md) | Startup, configuration, tunnel, updates, backup and recovery |
| [Architecture](docs/ARCHITECTURE.md) | System boundaries and persistence design |
| [Command API](docs/API.md) | Queries, commands, validation and data contracts |
| [Testing and verification](docs/TESTING.md) | Isolated database and browser test setup |
| [Chinese operation notes](docs/USER_GUIDE.zh-CN.md) | Existing Chinese-language reference |

## Current Boundaries

- SAP integration uses Excel exports; there is no direct SAP API synchronisation.
- Stock accuracy depends on verified imports and recorded movements. A new day does not refresh stock or infer production/collection.
- Utilisation is planned capacity; output estimates depend on manual receipts and sufficient recent samples.
- Local installation and optional tunnel access require the host services to remain running. Company-wide deployment needs agreed access, backup and operating responsibilities.
- Company workbooks, customer data, private reports, backups and credentials must stay outside the public repository.
- No open-source licence is granted by this repository.
