# Architecture

Reviewed against Millplan v0.5.15 on 4 December 2026. Start with [maintainer handoff](HANDOFF.md) for the current deployment and recovery checklist. Migration numbers and explicitly labelled legacy formats below describe compatibility history.

## Request flow

```mermaid
flowchart LR
  UI[React dashboard] -->|same-origin commands + revision| API[Express API]
  API --> Rules[Shared TypeScript planning rules]
  API -->|transaction| DB[(PostgreSQL 16)]
  DB -->|confirmed workspace| UI
  UI --> Reports[Excel / print PDF / JSON]
```

Electron supervises a local PostgreSQL 16 cluster and the same Express API, then opens the existing dashboard in a sandboxed window. The API runs in a separate Node-mode Electron child process with an inherited IPC channel for readiness and shutdown. The desktop opens the interface only after the API has completed initialization. The API must exit before the desktop stops PostgreSQL; unexpected backend exit closes the desktop services rather than leaving a stale window.

The built dashboard and `/api` share loopback port 8080; PostgreSQL uses loopback 5434. Electron 45.3.4 uses ordinary application files (`asar: false`), matching NDA Tracker's deployment layout. Bundled application resources live under the installation directory; mutable data, credentials, logs and backups live under `%LOCALAPPDATA%\FFM\MillPlan`. A standalone API/Vite setup remains available for development and future server deployment. The backend process change does not alter API contracts, authentication or the database schema.

HTTP(S) always uses the authenticated API, even if browser records exist. Its in-memory loading state and a newly initialized database both start with default settings and no jobs or activity; initial connection failure shows a reconnect screen. There is no fallback to a sample plan. Direct `file:` entry is blocked by the authentication gate.

## Code map

| Location | Responsibility |
| --- | --- |
| `src/domain/engine.ts`, `defaults.ts` | Scheduling, quantities, conflicts, state transitions, frozen tasks and empty-workspace defaults |
| `src/domain/commands.ts` | Typed commands, strict API parsing and shared command execution |
| `src/domain/audit.ts`, `production-results.ts` | Normalized before/after snapshots and recorded pause-duration calculations |
| `src/domain/backup.ts`, `reports.ts` | Workspace validation and report selection |
| `src/lib/workspace.tsx`, `api.ts` | Frontend persistence provider, revisions, drafts and request retries |
| `src/pages/`, `src/components/` | Overview, board, Data, history, settings, dialogs and reports |
| `src/lib/export.ts` | Client-side Excel and JSON generation |
| `server/app.ts`, `index.ts` | HTTP boundary, static files, startup and shutdown |
| `server/store.ts` | Transactions, revision checks, command receipts and recovery |
| `server/auth.ts`, `src/lib/auth.tsx` | Password hashing, server sessions, role enforcement, bootstrap and the client sign-in gate |
| `server/migrate.ts`, `migrations/` | Numbered SQL migrations under an advisory lock |
| `desktop/`, `scripts/` | Windows packaging, local process lifecycle, runtime preparation and database backup |

## Data model

One workspace is supported. The planning `AppState` and offline planning export use `schemaVersion: 2` with a top-level `catalog` array; the database portable business graph uses V10. A planning-only file is not a full database backup. Strict version 1 imports are normalized to version 2 with an empty catalog; legacy recovery and Undo snapshots are normalized on read. Database migration versions are independent.

| Table | Stored information |
| --- | --- |
| `workspace` | Singleton revision, settings JSONB, catalog JSONB (migration 003), demo flag, previous workspace, Undo snapshot/revision and update time |
| `jobs` | Job ID, planning date, line, sequence, status, array order and complete job JSONB |
| `history_events` | Event ID, occurrence time, type, optional job ID, array order and complete event JSONB |
| `command_receipts` | Command ID, canonical content hash, applied revision and time |
| `schema_migrations` | Applied SQL migration versions |

Queryable columns have indexes and integrity checks against the corresponding JSON fields. A partial unique index allows only one running job per line. JSONB preserves compatibility with existing exports; some report fields still need JSON extraction rather than fully normalized SQL joins.

Do not edit tables directly: commands validate scheduling across lines/dates and keep projections, audit and revision synchronized.

## Write and retry guarantees

1. A mutation opens a transaction on one database client and locks the singleton workspace row.
2. An existing command receipt is checked before its expected revision. Identical content returns the current workspace without reapplying the action; conflicting content returns 409.
3. A new command must match the current revision. A stale action returns 409 plus the latest workspace and makes no change.
4. The server runs the shared planning rules and validates the complete resulting workspace. Start, completion, pause and resume use the server's clock.
5. Jobs, history, metadata and receipt are persisted atomically; the revision advances once. Failure rolls the transaction back.

Reads use a repeatable-read, read-only transaction so metadata, jobs and history belong to one snapshot. Changes are serialized at workspace level, deliberately favouring simple correctness over concurrent independent line writes. This follows node-postgres' requirement that a transaction use the [same client throughout](https://node-postgres.com/features/transactions).

The browser waits for confirmation before accepting state. Network ambiguity retains the original command ID; a reconnect retries that ID. It does not guess whether the save succeeded. The originating surface stays open until confirmation. Background refresh pauses while an editor, copy dialog, details drawer or Settings is open to avoid updating the revision underneath a draft. A rejected stale action retains its draft but disables submission until explicit review; an edit whose job was removed never becomes a create action.

Catalog commands replace only `AppState.catalog`, independently of an unsaved Settings form. Production cards store product snapshots rather than catalog foreign keys. Copy validates at most 500 source selections before creating any new cards, preserves per-line source order and appends them after existing target work. It clears execution fields and recomputes with current production rules, then persists the entire batch, one activity entry and its receipt in the same transaction. Browser previews run the shared command in memory without writing to the API.

History filtering and totals run against the full loaded collection. Pagination slices only the displayed rows; report selection reads the full workspace independently. Activity has its own search/date filters and count because events do not all identify a production line or status.

## Recorded pauses

A paused production remains a running job with one open optional `pauseIntervals` entry. This retains the unique running-per-line constraint and frozen plan; it does not insert planned downtime or shift the schedule. Issue flags remain independent. Pause/resume commands use a trusted transaction timestamp; completion closes any open interval at its actual end. Ordered/non-overlapping validation also applies to restores, previous backups and Undo snapshots. Legacy records keep their absent fields rather than being rewritten.

`getProductionResult(job, asOfMs)` computes wall elapsed time and recorded pause time with an explicit snapshot clock when required. Net elapsed is wall elapsed minus recorded stops, not observed productive time. Selected-day downtime scans all job intervals and clips them to the business-day window, regardless of assigned planning date or locked planned segments. Totals across mills are line-minutes. Daily Excel stop rows use the same clipping; range reports list full intervals for jobs selected by planning date.

New events store bounded scalar `changes` snapshots derived from old/new persisted jobs, settings or catalog products. UI labels never resolve old values from current job data. Undo derives the reverse job diff. Causal settings changes are recorded without listing all dependent quantity recalculations; large list values use count/fingerprint summaries. Old events remain message-only. JSONB carries both additions without a migration or schema-version bump.

## Recovery and audit

Restore and demo reset atomically retain the preceding workspace. Only one recovery snapshot is retained. Move Undo is held by the server and is valid only immediately after the most recent move; any other mutation invalidates it. Undo retains the move's activity and appends its own event.

The visible activity log is operational history and is replaced with the workspace on portable restore. A separate `security_audit` table retains account events and authenticated business-command actor metadata; successful command audit inserts share the business transaction and command retry receipt. It is outside portable restores. Full database dumps preserve account hashes, security audit, receipts, recovery metadata and migrations, but exclude live session rows.

## Authentication and role boundary

Migration 017 adds `auth_users`, `auth_sessions` and `security_audit`. Passwords use salted scrypt (N=32768, r=8, p=3); opaque 32-byte random session tokens are hashed before storage and expire after 12 hours. Password KDF work is bounded to four active operations and a 32-entry wait queue. Login also has per-IP, per-username and process-wide throttles. KDF results are rechecked against the locked current user before a session is created, preventing an old-password login racing an Admin reset.

Only health, static UI and the authentication endpoints are public. Every business GET requires a live, active session whose temporary password has been changed. Viewer reads support operational pages and client-generated Excel/PDF; the workspace envelope redacts its recovery copy and undo capability. Backups, user management, every business write and every planning/import preview require Admin on the server. Host, Origin, JSON and fetch-site checks remain in place. There is no registration endpoint.

The Electron host receives a random, one-use first-Admin ticket directly from `startServer()` when no accounts exist. Its 15-minute ticket is passed in the URL fragment, stripped immediately by the client and redacted from load errors. Public session responses expose only whether setup is required. Standalone setup/recovery uses the local maintainer CLI. The last active Admin is protected transactionally; disable, role change and password changes revoke sessions.

The client mounts the workspace only after authentication and mandatory password change. Logout/expiry unmounts dialogs, reports and workspace state, clears private Millplan browser state and signals other tabs. Account-scoped saved order-filter presets are retained by their explicit scope rule, and device-only table layout preferences under `millplan-ui.table-display.v1.*` contain no business data and survive sign-out. Different account owners do not inherit stored planning drafts. Direct `file:` entry is blocked. Auth tables are deliberately separate from portable V10 business backups/restores. The native tray checks the actual desktop cookie session before backup/folder actions; CLI maintenance remains a trusted host-OS operation.

## Current deployment limits

- Admin/Viewer authorization is enforced at the API; TLS terminates at a configured reverse proxy/tunnel. There is no tenant separation or MFA. Host/Origin checks complement session authorization. Automatic portable snapshots require a running process.
- The desktop database account owns its local database and runs migrations. Before a shared server deployment, separate a migration/owner role from a runtime role with only the required table privileges.
- Normal writes upsert job rows and synchronize allocation/history projections inside the transaction. Work is proportional to the total workspace, not only one card. This is for a small pilot; benchmark representative retained history before adoption and monitor latency. Consider incremental upserts/appends or archiving as history grows. Import limits are validation ceilings, not a performance guarantee.
- Command receipts have no automatic expiry. Keep them for reliable retry deduplication; a future retention policy must define how old retries are handled before deleting receipts.
- Reports run in the browser against the loaded workspace. There is no server-side report archive or SAP connector.
- Migrations run before HTTP starts. The health endpoint checks database connectivity, not a full domain-data integrity scan.

## Dependency status

Release CI runs `npm audit --omit=dev` against the checked-in lockfile. The lockfile and current CI result are the evidence for a release; an old audit date or advisory paragraph is not a current dependency finding. ExcelJS transitive overrides are declared in `package.json` and checked by `tests/dependency-compatibility.test.cjs`. Review dependency changes with their build and runtime effects; use the [testing guide](TESTING.md) for the maintained release checks.


## Excel source orders and calendar cutover

ExcelJS reads `.xlsx` / `.xlsm` cell data in the browser without executing VBA, formulas or external links; a shared normalized row contract is revalidated by the server. Import preview compares business keys (DO + material), then a revision-checked command stores the whole confirmed batch in one PostgreSQL transaction. `source_imports` retains provenance and as-of dates; `source_orders` has stable identity/delivery state; `source_order_versions` retains immutable imported payloads. Source data is queried independently of the 15-second planning workspace refresh. File formulas are not evaluated.

`jobs.source_order_id` projects the nullable link from the JSON payload. Multiple cards can fulfil an order. A combined card stores sourceAllocations in its JSON; job_source_allocations projects all order links for queries. Legacy singular links are backfilled into that projection without changing job JSON. Jobs retain source versions, quantity/code/customer/date snapshots and Bags weight snapshots. Repeat imports retain existing source identities and accepted priority. Business-field differences queue a review candidate; rolling counters and worksheet position alone do not authorize changes. Existing quantities, dates, status and manual fields are not silently overwritten. Planning Undo excludes source tables. Restore/reset captures a full source recovery copy; current V10 portable backup downloads the complete business graph on demand; V3 was the legacy source-data format.

The calendar cutover command records its effective MYT date and prior calendar. Past pending tasks use that prior calendar for all segments, including overflow. Started/completed tasks use locked absolute segments; any legacy unlocked execution plan is frozen before cutover. Pending work allocates around locked segments and downtime and may delay later assigned dates. Validation rejects actual overlaps, not legitimate queue spill into another assigned day. Start uses the transaction's server timestamp and existing command receipts preserve that timestamp on retries.

## Editable working calendar

Ordinary `settings.update` changes to `dayStart` / `availableHours` create a server-managed effective-dated `calendarHistory` from the transaction's current MYT date. A null-date baseline plus ascending dated periods preserves prior assigned-day calendars. A later date appends a period; another change on the same date replaces that day's period. Top-level hours project the latest period. Client settings payloads cannot edit history. Legacy `calendarCutover` remains readable and is normalized only when hours change. No startup seed, SQL migration or production calendar change is performed by deploying this release.

The allocator resolves the effective calendar and per-line date exception for each future working window; it does not reuse the assigned date’s hours for all overflow segments. Started/paused/completed tasks keep absolute locked segments, including previously unlocked legacy execution plans frozen at the transition. New committed inventory drafts receive the server-owned `calendarManagedRelease` marker; only pending, unlocked, marked cards have their release floors rebased after a working-hours change. Manual/API constraints and unmarked older cards retain their original floors. Copies are unmarked; a combined card remains managed only when all members were managed, and retains the latest member floor. New drafts retain a release floor instead of a calculated slot start. Engine and generator share shift-window and business-day downtime intervals, including times after midnight. Draft edits and atomic confirmation validate against the saved shift rather than a fixed 19:00 cutoff. Revisions, command receipts and transaction rollback apply to calendar changes.

The optional history is included in current V2 planning state and V9 database portable backups. Old backups without it still load. Older application binaries cannot read the new settings key after an hours change; recover with a current compatible build or the complete pre-change database backup.


## Planning review and browser drafts

`getOverviewMetrics` separates assigned-date quantities from the proportional share of scheduled production segments within a selected shift. Ledger-based production summaries are queried separately in a repeatable-read transaction and displayed only against the matching workspace revision. They use posting dates and immutable packaging snapshots rather than completed-card totals or current bag weights.

`previewMoveImpact` applies `moveJob` to an in-memory state, compares all scheduled ranges (including later assigned dates), checks protected execution data and evaluates current order deadlines. The modal captures its base revision, loads current due dates without modifying source snapshots, and blocks confirmation on a stale workspace. The server remains authoritative through the existing transaction and expected revision.

`usePlanningDraft` owns editable generated proposals separately from committed workspace state. Strict browser storage preserves one draft plus an optional exact pending command. Ordinary restores require matching revision/timestamp and non-past dates. Uncertain pending commands may be retried with the original receipt ID even after a revision change; no new batch is generated until that result is resolved. Other-tab edits are detected with storage events and best-effort compare checks, but localStorage cannot provide a truly atomic cross-tab transaction. Browser drafts are neither shared nor part of portable/database backup. No SQL migration is needed.

## Operational progress and reviewed source corrections

The business-data clear command uses the existing Admin/revision/receipt transaction. It exports the full recoverable graph before clearing business tables, preserves inventory product definitions/policies, catalog/settings/accounts, and records the reason in the new activity history. It does not load demo content. Empty-workspace rejection protects the retained recovery copy from a redundant clear.

Each inventory order stores its import-time existing-stock policy. Reservation rebalance protects own-production-only orders first, capped by net attributed production minus delivered quantity and physically available compatible stock. Ordinary stock-aware orders then reserve the remaining stock. Production, collection and correction paths use the same rebalance, avoiding double deductions. V10 adds this semantic to portable backups; old versions explicitly default to stock-aware behavior.

Actual-time corrections validate timestamp order, future bounds, pauses and same-PM actual overlaps before changing start/end fields. The existing locked schedule and continuation plans remain intact. Neither quantity movements nor receipt/progress timestamps are rewritten; history retains old/new values and the correction reason.

Migrations 012 and 013 add persistent source discrepancies, production-progress samples/resets and recovery columns. Startup does not create inventory movements, modify existing source versions or activate date hours. `Settings.workingHoursOverrides` is canonical per date/line with server-owned activation time and reason. The engine and generator resolve each future line window independently; the board uses the envelope of open line windows and shades closed intervals. Absolute started/completed segments remain protected.

Progress reads net production receipts and sample evidence in one repeatable-read snapshot. Server-created, receipt-command-linked samples are idempotent. Corrections retain original evidence and append resets; imported/Done quantities cannot manufacture throughput history. The shared frontend polls visible production, reconciles workspace revisions, marks retained stale quantities and hides stale estimates. It never changes quantities from a clock tick.

Discrepancies retain import provenance, observed source version, canonical candidate hash and resolution. Review commands run inside the existing workspace transaction/receipt boundary, lock the source/review, validate current protections and apply only explicitly selected fields with a reason. Duplicate imports never silently update existing orders. Source identity and execution snapshots remain immutable; quantity protections include reservations, pending/actual production and delivery. Backup v5 includes the queue and progress evidence; previous-workspace recovery carries the same graph.

Legacy started/completed jobs lacking locked segments are frozen only when their computed segments would change under the date exception. This preserves their effective schedule; unrelated execution payloads stay byte-identical. The single calendar activity event records the reason and affected date/lines.

## Weekly capacity and desktop lists

Planning reuses `ProductionList` across screen sizes. Desktop Timeline and mobile List remain the defaults; each device-class preference lives independently in the existing session navigation memory. List rows open the same drawer and Move workflow, without changing the scheduling or command contracts.

`getWeeklyCapacity` resolves the complete schedule once, then clips production/changeover segments to each line's own Monday–Sunday business shifts. Available intervals include date exceptions, calendar history and downtime. MT is proportional to production-segment duration, so carry-over is counted on the day where it occupies capacity. Load includes changeover; open time deducts only work within available intervals, while locked work outside availability raises a review signal. The weekly view and day drill-through do not write any jobs. Daily in-shift metrics use the same per-line shift boundaries.

## Automatic recovery copies

The desktop API child owns one optional automatic-backup service. It exports the repeatable-read portable V10 business graph, validates it and enforces the portable size limit before publishing a file. The private data directory survives replacement of installed application files. Startup finds the newest valid managed snapshot, schedules the next 24-hour interval or one immediate catch-up, and never replays every missed interval.

A single-flight job writes an exclusive temporary file, syncs/closes it and renames in the same directory. Managed-only retention runs after successful publication; export/write failures retain existing copies and schedule a15-minute retry. Shutdown cancels future timers and awaits the in-flight export before closing the database pool. `GET /api/backup/status` exposes sanitized operational metadata; it never exposes the absolute directory or raw errors. No SQL migration or workspace revision is involved. Multiple application replicas would require a shared scheduler/advisory-lock design before enabling this service on every replica. Portable copies intentionally remain separate from full `pg_dump` release/disaster-recovery backups.

## Dated report history and pending-card replacement

Migration014 adds immutable order observations, planning control events, import modes and per-report reconciliation diagnostics. Raw workbook facts and current accepted operational state are separate projections: SAP appends identities; legacy dated-order observations remain readable without replaying completed/collected statuses as physical movements. New Baseline imports read stock only and neither create order observations nor change order status/reservations. The first empty-ledger history batch uses Opening plus daily anonymous flows. Existing-ledger reports only affect stock through explicit count reconciliation. Reservations and planner/start guards honour hold/cancel/review controls.

`job.splitPending` runs as a pure conservation mutation inside the existing store transaction. The database checks posting history, then cancels the original and inserts linked children. Job payloads preserve `derivedFromJobId`; source allocations retain their saved versions and snapshots. Recombining matching portions aggregates quantities by source ID without changing that ID's allocation key. Current V10 backups retain that graph, observation/control history, import modes and diagnostics; the dated-history section was introduced in V6. Legacy formats retain explicit compatibility readers.

## Selected demand, balancing and manual notes

Draft requests use an explicit set of Goods Issue Dates and optionally a subset of source-order IDs. The server intersects both with current admitted, active, pending demand; an invalid explicit selection fails the whole preview rather than silently omitting orders. An empty date set excludes new MTO demand. In-progress and carryover candidates remain separately derived, and MTS target replenishment has its own option. The stored `deliveryDate` / `due_date` fields retain their compatible representation of the SAP Goods Issue Date.

Preference mode retains the previous line ranking. Balanced mode shares new demand across same-day capacity using scaled integer quantities and the earliest feasible finish horizon, accounting for rates, changeovers, available slots and fixed work. PM preferences break ties. This changes proposals only; confirmation still uses the existing revision/transaction/idempotency checks.

Migration 018 stores independent `source_orders.manual_notes`. `data.setOrderNotes` follows the Admin-only command path, workspace revision and receipt checks, and records a change event without copying note text into operational logs. Source version snapshots and SAP remarks remain unchanged. Portable V10 exports/restores notes; earlier backups supply empty notes. Browser draft V2 retains the new selection criteria while preserving concrete V1 pending commands for their original retry.

## Desktop updates

The Electron main process owns `electron-updater` and a fixed public GitHub release feed. A sandboxed, context-isolated preload exposes a fixed set of operations for Settings → Desktop; there is no arbitrary updater URL, path or shell access. IPC handlers accept only the exact main window and its root loopback frame, validate arguments and recheck the Admin session for privileged actions. Availability, download progress, errors and explicit installation consent are displayed in the dashboard; ordinary exit never installs an update. Installation waits for backups and confirmed API then PostgreSQL shutdown. Failures abort handoff. The installation directory and private data directory remain separate.

The computer-local `closeToTray` preference is backward compatible and defaults to true. It persists independently of shared planning settings and changes runtime behavior only after a successful config write. With the preference disabled, a normal window close respects renderer unload handling before shutdown. The tray retains open/quit access when the main window is hidden. Desktop state subscriptions have explicit disposal, and normal browser sessions have no preload bridge.

Each published version includes its generated NSIS installer, blockmap and `latest.yml` from the same build. Standard SHA-512 artifact validation is retained. Windows builds currently have no signing certificate or publisher-name configuration; publishing credentials are never included in the app. Installed-release upgrade behavior and company endpoint policy remain target-machine rollout checks.

## Presentation and report scope

Production details use kept-mounted Orders / Production / Activity panels. Running/completed cards open on Production; final output entry must be finished or cancelled before changing panels. Tab changes do not write business data.

Draft capacity is derived from `getBoard` for confirmed work plus all draft proposals, independently of card filters. Matrix figures cover the whole shift, including elapsed time; remaining contiguous capacity is validated separately. Overview puts order/stock priorities before the daily production schedule.

Orders, Stock, Daily stock and production History have device-local Compact / Comfortable and optional-column preferences. Hidden cells, headers and colgroups use the same selection. Identity, key dates/quantities, stock variants and actions stay available. These controls affect presentation only; report generation still selects complete records and fields. History filtered exports include all matching pages; quick reports use the selected planning day and all four lines.


## Plant display and handover

`#/wallboard` is inside AuthGate and renders a read-only four-PM screen without the workspace shell or mutation controls. Actual running jobs (including prior-day work) are separated from today's pending schedule. It follows MYT today, uses the existing 15-second workspace/production polling, and records successful fetch time separately from the last business mutation. Failed/stale connections retain last known data with an explicit warning. Fullscreen requires a user gesture and is released when leaving the screen.

`#/handover` reads relational `handover_notes` through a repeatable-read, paginated endpoint. Admin commands participate in workspace revision checks, receipts and security audit. Actor/time are server-owned; logical job/order IDs are validated on creation, with saved labels preserving history independently of later business replacements. Notes cannot mutate inventory or production. V9 portable graphs add handover data and previous-recovery symmetry; restored actors are username snapshots, independent of local accounts.
