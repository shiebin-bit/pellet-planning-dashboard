# Testing

Reviewed against Millplan v0.5.14 on 4 December 2026. Test counts recorded with older dated releases are historical evidence, not the current suite size. `package.json`, `tests/browser-suite.json` and the linked release CI are authoritative for current commands and results.

## Packaged desktop compatibility smoke (Windows)

After a fresh `npm run desktop:dist` or `npm run desktop:pack`, run `npm run test:desktop:packaged`. The smoke verifies the 0.4.2 ordinary-file artifact matches the reviewed desktop sources before launching it. It checks Electron 45.3.4 and uses a new temporary `MILLPLAN_DESKTOP_DATA_DIR` with unused HTTP/PostgreSQL ports; the regular company workspace is not selected.

The check covers first-Admin setup, an authenticated catalog write, portable backup, restart persistence, credential/ticket log redaction and clean API/PostgreSQL shutdown. Failed test evidence remains in its temporary directory. This is an unpacked-executable smoke, not a test of company endpoint policy or the NSIS installation/upgrade wizard. Verify those on an approved target PC when available.

Use Node 24.x. `npm ci` installs the lockfile exactly.

## Windows desktop checks

`npm run test:desktop` covers encrypted first-run configuration, refusing credential replacement for an existing cluster, invalid-secret rejection, database stop/restart ownership, occupied-port refusal, forwarded backup arguments/status, and refusing to overwrite a dump. These focused tests use temporary directories and injected tool adapters; they do not replace an installed application smoke check.

Build on Windows with `npm run desktop:dist`. Check the packaged executable against a disposable profile/database for first launch, a safe save and restart, native import/download/print, single-instance behaviour, tray close/Quit, backups and port-conflict handling. For an existing company migration, freeze writes, retain a full dump, compare every table and the portable workspace after restoration, and test a second dump in a separate database. Read-only verification may inspect the live UI; mutation fixtures must remain isolated.

CI uses native PostgreSQL 16 on Ubuntu 24.04 for the existing domain/API/browser checks. A separate Windows job runs desktop checks, builds the bundled installer and uploads the EXE as a workflow artifact. The artifact starts with an empty workspace and contains no private files. Clean company-PC installation, application-control policy and signing checks remain rollout responsibilities.

The Windows artifact also contains the generated `latest.yml` and EXE blockmap. Publish all three from the same successful commit. Updater tests cover explicit consent, Admin checks, offline/error paths, silent handoff, backup ordering and failed/partial service cleanup. The packaged smoke checks startup and persistence; it does not claim a real installed-release upgrade has been exercised on the company PC.

Issue-Date and notes coverage uses fictional records in a disposable PostgreSQL database. Planner/API tests cover nonconsecutive/empty date selections, authoritative selected-ID validation, unchanged preference mode, integer-balanced PM shares, independent MTS demand, note authorization, duplicate import preservation and V8/legacy restores. `tests/browser-issue-selection.cjs` checks date selection, individual exclusions, editing notes, notes on a confirmed production card and mobile layout. Planning-safety, draft-bulk and carryover browser checks retain coverage of exact pending retries, saved drafts and unchanged original records.

`tests/browser-table-ux.cjs` adds fictional 57-row stock/history fixtures in the isolated test database. It checks synchronized top/bottom pagination, empty-filter recovery, bounded scrolling/sticky headers, horizontal controls at desktop/390/320px, bottom-row physical-count modal focus/scroll restoration, close-before-load cancellation, retained drafts and idempotent retry after a lost adjustment response. It also verifies independent planning/stock/history date labels and reads the downloaded quick Excel to prove empty History filters do not truncate a planning-day report. All fixtures/screenshots stay in ignored `output/playwright/table-ux`; the original test workspace is restored in `finally`.

```powershell
npm test
npm run build
npm audit --omit=dev
```

The unit suite covers scheduling, quantities, frozen states, carry-over, conflicts, actual output, attention selection, report bounds, version 1/2 backup validation, recoverable storage, catalog uniqueness/snapshots/autocomplete, atomic copy, empty defaults and deterministic synthetic history.

The six synthetic-history cases cover a bounded fictional month, preserved source records and computed plans, frozen completed work, bags and output variance, chronological non-overlap, repeat imports, Malaysia date boundaries and unschedulable downtime. The administrator CLI defaults to a dry run and requires a demo workspace; verify its write path against a disposable database before changing import behavior. Check that an event-insert failure rolls back preceding job inserts, a concurrent revision change aborts the import, and a repeated import leaves both rows and revision unchanged.

## Real PostgreSQL API tests

`tests/auth-api.test.ts` uses real password/session flows and verifies anonymous/Viewer denials, temporary-password gating, reset and disable revocation, backup redaction, transactional last-Admin protection, reset-versus-login races, throttling and deduplicated command audit. Legacy business tests authenticate through the test-side client helper; there is no application test-mode bypass. `tests/browser-auth-setup.ts` creates and drops its own isolated database to verify private host bootstrap, remote setup denial, fragment removal and preservation of pre-existing production records. `tests/browser-auth.cjs` verifies Admin-created Viewer accounts, password change/sign-out, read-only navigation, export and session revocation.

These tests **truncate their configured tables**. Use a dedicated database with a separated `test` token in its name, such as `millplan_test`. The guard rejects the configured application database even if its credentials/query parameters differ. With no TEST_DATABASE_URL the suite skips; skipped tests are not a successful database verification.

```powershell
createdb --host 127.0.0.1 --port 55432 --username millplan millplan_test
# Set TEST_DATABASE_URL privately to the matching disposable loopback:55432/millplan_test URL.
npm run test:api
Remove-Item Env:TEST_DATABASE_URL
```

The API tests exercise concurrent revisions, invalid-command rollback, duplicate receipts, command-ID conflicts, move Undo, restore/recovery, demo reset, server timestamps and HTTP boundaries. They also test migration 003, catalog uniqueness/persistence and historical snapshots, plus whole-copy rollback, append ordering, reset fields and duplicate copy retry. They use real PostgreSQL. Keep DATABASE_URL pointed at the normal application identity and TEST_DATABASE_URL at a different disposable database; the guard deliberately rejects matching identities.

## Browser integration

`npm run test:browser` runs a real-login authorization scenario plus the maintained business workflow scripts listed in `tests/browser-suite.json`. A test-side client signs in with a fictional Admin and supplies its session cookie; the application has no authentication bypass. The runner locally provisions that Admin only in the explicitly disposable test database. Mutation suites replace the selected workspace and restore the starting state in `finally`. Use a **separate disposable database/server**, never the real planning service. Create `millplan_browser_test` in a separate native PostgreSQL test cluster on port 55432, using `createdb --host 127.0.0.1 --port 55432 --username millplan millplan_browser_test`. The browser account/bootstrap helpers refuse the production default database port 5434. Copy `.env` to ignored `.env.browser-test`; set its DATABASE_URL to the disposable cluster on `127.0.0.1:55432` with database `/millplan_browser_test` and test-only credentials; keep HOST=127.0.0.1, set PORT=8091 and AUTOMATIC_BACKUP_ENABLED=false. Do not leave the copied production host, port or credentials in place. Build `dist` first.

```powershell
npx playwright install chromium
node --env-file=.env.browser-test --import tsx server/index.ts
```

In another terminal:

```powershell
$env:BROWSER_BASE_URL='http://127.0.0.1:8091'
$env:BROWSER_ALLOW_REPLACE='1'
# Set TEST_DATABASE_URL privately to the exact disposable server database URL.
# Set DATABASE_URL to that same disposable URL for the browser runner's host-local account provisioning.
# Historical regression fixtures use direct test-only access; they never bypass the public SAP date gate.
npm run test:browser
Remove-Item Env:BROWSER_BASE_URL, Env:BROWSER_ALLOW_REPLACE, Env:TEST_DATABASE_URL, Env:DATABASE_URL
```

Installed Chrome is a fallback if the bundled Chromium is absent. `PLAYWRIGHT_CHANNEL=chrome` can select it explicitly. Each suite closes its browser and saves ignored evidence under `output/playwright/database/`, `output/playwright/redesign/` or `output/playwright/data/`.

The original suite's **12 workflow groups** cover:

1. Empty database loading and ignoring pre-existing browser-only records.
2. Add/edit confirmation and persistence across reload.
3. Whole-card movement, bin confirmation and server Undo.
4. Current-time Start, issue/resolve and Done with actual output/server time.
5. Stale edits require explicit reload and never recreate a remotely removed task.
6. Actual-output conflicts retain draft values until explicit reload and preserve completed timestamps.
7. Explicit reconnection cannot advance a draft's revision without a reload gate.
8. A lost successful response retries one command ID without duplicate production.
9. Network failure locks the originating form, does not show Saved, and recovers the same pending command.
10. History line filter, numeric Excel readback, PDF generation and settings conflict/reload/persistence.
11. JSON restore/demo reset retain recovery copies, reconcile intentional settings replacement and fit desktop/mobile layouts.
12. Initial connection failure blocks fallback and reconnects without page errors.

The efficiency suite adds catalog management/defaults/manual input and snapshot preservation, unsaved Settings isolation, cancelled-source exclusion, blank new orders, quantity/carry-over preview, copy append/reset, lost-copy-response recovery and stale-draft review. It verifies 124 History fixtures across three pages, combined filters, actual coverage, activity pagination, empty results, full Excel export while page 2 is displayed, and desktop/mobile layouts.

The pause/audit suite covers required pause reasons, trusted time, locked plans and reload persistence; multiple pauses/resume; lost pause/resume replies with request deduplication; Done closing an open interval; stale drafts and explicit review; paused filtering and reason search; before/after quantities, moves, Undo, settings and catalog snapshots; legacy activity; cross-day downtime independent of planned segments; Excel numeric readback, daily clipping, complete range stops, print/PDF and responsive layouts; copying paused cards clears execution data; offline Undo appends reverse structured changes. Unit/API tests additionally reject invalid transitions, overlapping imported intervals, clock regression, duplicate/open intervals, stale revisions and command-ID misuse. Optional fields preserve legacy JSON/recovery compatibility.

The UI regression suite adds four-line board fit at 1366 × 768, first-screen Overview hierarchy, all six pages at 320/390/768/1440px, calendar/export/dialog/drawer bounds, keyboard focus and Escape, primary/status text contrast (4.5:1), and print visibility. It uses explicit demo fixtures and blocks browser writes after setup.

CI runs the complete suite on Ubuntu with PostgreSQL 16, Node 24 and Playwright Chromium. Browser tests use the CI-only database after the API suite.

## Release checks

Alongside the automated suites, verify the packaged Windows application starts healthy; records/revision persist after app and DB restarts; a real stopped DB returns 503 and recovers; and a custom-format dump restores to another database with matching records and metadata. Never use the application's actual data for destructive outage or fixture testing.

For the offline compatibility build, check four fitted horizontal lines at 1366×768, direct drag/insertion/Undo, retained input drafts, Done, report downloads, restore recovery, and 390px touch layouts. The delivery verification retained the existing 9 horizontal, 10 drag and 5 report/restore workflow groups. These local historical QA scripts/evidence are excluded from source because they use machine-specific paths; the portable database suite is committed.


The Data suite uploads fictional `.xlsx` files with all 13 screenshot fields, detects the header, validates the import preview and lost-response retry, checks 50-row paging and filtered statistics, creates whole-order MT/Bags cards from Data and the board, verifies immutable source fields and bag-weight snapshots, reimports changed quantities without overwriting production, separates Done from delivery, reads back backup v4 and checks mobile/dialog focus. Numeric identifier/date/formula/parser edge cases are covered by unit tests. No real SAP workbook was available, so real-file compatibility remains a first-import verification step.

Calendar/source tests cover 07:00–19:00 carry-over, cross-assigned-date queues, historical calendar selection, locked overlap rejection, source edit/copy protection, atomic import failure, revision conflict, command retry, delivery provenance, source-version compatibility and portable recovery. Test setup remains isolated from the deployed workspace.

The Excel Data release passes 96 unit tests across 17 files, 15 PostgreSQL API tests and 35 browser workflow groups across the five suites. Deployment also rehearses calendar activation against a copy of the latest workspace and compares every original job payload, catalog item and execution timestamp before and after activation.


## Inventory verification

The inventory suite uses only fictional workbook fixtures and a disposable PostgreSQL database. It covers exact reservation arithmetic, MTS safety stock and overproduction, multiple receipts and partial collections, cumulative production correction, delivery reversal, full OUT and reopening, historical DONE/OUT without replay, later-import policy preservation, physical-count differences, command retries, concurrent revision conflicts and atomic rollback. Domain tests cover 25kg/50kg snapshots, downtime, horizon capacity, split cards and append-only planning. Browser checks import a fictional XLSM, generate/review/save a draft, record partial output and collection, and verify the separate Stock navigation, direct-route reload, keyboard tab switching, Daily stock, backup v4 and 320/390px layouts. Screenshots and generated fixtures remain under ignored output/playwright/inventory.

Run API files serially (`--test-concurrency=1`) because they reset the same disposable test workspace. Never run API and browser mutation suites concurrently against one database.

Order/stock detail dialog regressions verify bottom-row opening, viewport bounds, background isolation, keyboard-reachable disclosures, scroll/focus restoration, in-dialog policy saving and status feedback, and transitions into planning or production details. The order picker is checked at1366/390/320px with bounded table scrolling, keyboard horizontal scrolling when needed, collapsible filters and a visible sticky planning action.

Main Orders-table checks use long fictional customer/product names at1920/1366/1024/390/320px: desktop columns fit without overflow, text remains within cells, narrow-layout scroll controls work and remain visible down the long list, and the page has no horizontal overflow.

## Insert-only imports and combined production

Due-date batch checks cover generating `5220(A+B) → 5811 → later 5220(C)`, switching the combine option, saving per-order quantities and showing due dates in the draft. Planner unit tests additionally cover four-line batching before assignment, 501-order allocation limits, compatible stock extras across split days, and full-material/Medication isolation. The UI suite checks visible card rows for intersections and clipping at 1640×900, 1366×768, 1366×650 and 390×844, including the short-height regression.

The combined-production suite uses fictional orders and stock in a disposable database. It checks same-product selection while disabling a different full material with the same FS display code, per-order quantity inputs, desktop/320px/390px dialogs, short display codes and retained full material IDs, partial receipts and Done without double posting, combining pending cards while retaining cancelled originals, Excel/print allocation details and portable backup round trips. Reimporting a changed existing order alongside a new one must leave its saved fields, source versions and ledger unchanged and add only the new order. Evidence stays under ignored `output/playwright/combined-production/`.

The order-details regression checks the prominent allocation section before schedule/actions, read-only customer/delivery hydration for legacy cards and every combine candidate, one visible modal, Escape/focus return, anchored selection, and a three-order merge. Both automatic command responses are deliberately lost before explicit retry; all attempts must use one command ID and preserve the selection without duplicate cards. Compatibility unit tests share the backend batch identity and cover full material, stock variants, duplicate sources and the aggregate 500-order boundary.

This release also checks generated extra output end to end: 30 MT on hand plus a 100 MT order and 20 MT extra produces a 90 MT card with a 70 MT order allocation. Editing stock extra changes the unscheduled-extra warning; saving and restoring retain the physical total and source allocation separately. Final local verification passed 121 unit tests, 30 PostgreSQL API tests and all ten browser scripts.

Fixed-action regressions verify drawer actions stay visible at 1366×650, 390px and 320px while details scroll, transient feedback does not cover the footer, the quantity shortcut focuses without posting, external form submits preserve native validation, and cancellation restores focus including the conflict path. Toolbar checks assert date/Add only on Overview and Planning, reports only on Overview/Planning/History, direct History range reports and Settings-only full backup. Orders precision fixtures assert seven main columns, nine picker columns, at least 14px primary text, 20.000 MT ordered versus 19.999 MT reserved and 0.001 MT to plan, expandable breakdowns and whole Bags.

Product/stock/mobile regressions cover FS display codes with full SAP identity retained, explicit and description-derived bag sizes, saved order packaging despite a different current stock-policy weight, standard-MTS shortage after reservations, and exclusion of MTO/Medication/FMR variants. Controlled browser responses test initial loading, service failure and retry, last-successful stock balances during refresh, optional product metadata failure without hiding daily balances, and hiding previous-date daily rows while a new date loads. Mobile checks verify four PM list groups, combined-card quantity and order count, Enter-to-open, reachable Move, focus return, no page overflow at 320px, switching back to four timeline tracks, and unchanged desktop fit. Unit coverage includes exact 0.001 MT replenishment arithmetic.

This UI release passed 126 unit tests, 30 PostgreSQL API tests and all ten browser scripts. Table checks also cover a Chrome overlay-scrollbar boundary where a reserved gutter could advertise horizontal scrolling even though the complete table was already visible; bounded scrolling, sticky headers and genuine horizontal controls remain verified on desktop and mobile.

## Editable working calendar

Calendar tests cover legacy materialization, repeated same-day changes, later effective periods, metadata tamper rejection, canonical history/backup validation and historical zero-capacity calendars. They preserve started/paused/completed locks, manual/API release constraints and unmarked old cards; server-managed inventory floors rebase, copies lose the marker and mixed combines retain the latest floor without gaining it. API tests exercise stale revisions, exact retries and failed calendar writes without partial persistence.

`tests/browser-calendar.cjs` edits an already activated calendar, reloads Settings, checks the board window and retained quantities/locks, compares 320 MT in an 8-hour day against 480 MT in a 12-hour day across four fictional 10 MT/hr lines, and accepts a 20:00 finish. A 22:00–06:00 shift with 01:00–02:00 downtime produces 280 MT and commits successfully; outside-window legacy warnings and 320/390px layouts are checked. Evidence stays under ignored `output/playwright/redesign/calendar/`. Final local verification passed 137 unit tests, 31 PostgreSQL API tests and all eleven browser scripts against a disposable database; production data was not used for mutation tests.


## Planning-safety regression checks

`tests/browser-planning-safety.cjs` uses fictional fixtures and a disposable loopback database. It checks distinct assigned/in-shift/posting-date metrics, partial running receipts, move preview/cancel without commands, confirmed movement, Settings leave/stay, edited local draft reload, stale and other-tab blocking, exact-ID lost-response recovery, malformed/unavailable storage, and responsive dialogs. Unit tests cover carry-in/out proportional quantities, due-date and protected-task move effects, planner-produced backlog round trips, strict storage validation, capacity limits and storage conflict/failure behavior. Serial API tests cover read filters, baseline exclusion, correction dates, immutable 25kg reversal after a 50kg policy change, unknown historical conversions, and grouped-job counting.

Local feature verification: 152 unit tests, 33 PostgreSQL API tests, a production build and all 12 browser scripts passed against the disposable test database.


## Excel dependency compatibility

`npm test` also runs `tests/dependency-compatibility.test.cjs`. It resolves the dependency copies used by ExcelJS and ZipStream and checks workbook buffer/stream round trips, both Archiver utility glob implementations (including exclusion), archive glob/ignore and ZIP reading. Targeted overrides retain ExcelJS 4.4 and Archiver 5 while replacing the vulnerable Unzipper/Glob/Minimatch paths. These overrides cross some transitive declared ranges; keep the compatibility regression, review the lockfile on updates, and require clean install, audit, build and browser import/export checks. Do not replace this with an audit suppression or a global Minimatch override that breaks older callable exports.


## Live progress, date exceptions and source reviews

The isolated API suite adds receipt progress, working-hours and source-review tests. Coverage includes native whole Bags/0.001MT totals; trusted live samples, pauses, stale data and correction resets; command retries and stale revisions; date-specific overtime/closures with protected history and invalid-calendar rollback; append-only imports; business-field-only differences (rolling counters and worksheet position do not queue); protected quantities/manual fields; selected reasoned corrections and V5 recovery/round trips. The stored legacy review flag remains distinct from pending queue visibility.

Three additional browser scripts use fictional data, loopback ports other than8080, explicit replace opt-in and a portable-backup restore in finally:

- `browser-live-progress.cjs`: Now across four lines; authoritative40/100Bags to50/100Bags; labelled estimate rendering via a fictional response; stale retention/hiding and retry;320/390px layouts. Estimate arithmetic itself is verified by domain/API tests.
- `browser-working-hours.cjs`: reasoned14-hour PM1/PM2 overtime with PM3/PM4 closed (280MT), normal four-line hours next day (480MT), untouched historical card, unsaved-date guard and mobile layouts.
- `browser-import-reviews.cjs`: retained duplicate source data, protected reserved quantity, reason/selected fields, draft preservation, dismissal,51-row pagination, mobile dialog and V5 backup.

Before production rollout, a restored private production dump is migrated in a separate rehearsal database. Existing tables and complete planning/source/inventory sections must compare equal; new review/progress collections start empty. Company data and rehearsal evidence stay in ignored backups, never test fixtures or GitHub.

Local release verification on3November2026 passed181 domain tests,1 dependency compatibility test,42 PostgreSQL API tests, all15 browser scripts, the production build and a runtime dependency audit with0 reported vulnerabilities. Browser fixture calendars are isolated from preceding API date exceptions; receipt API fixtures work outside shift hours. CI runs the same full suites on a fresh database.

## Desktop list, weekly capacity and automatic backups

`browser-weekly-list.cjs` verifies independent desktop/mobile Timeline and List choices, complete descriptions and native quantities, detail opening, navigation memory, non-overlapping rows and read-only weekly drill-through. The weekly fixtures cover overtime, closures, overnight downtime, changeovers, backlog and proportional carry-over quantities. Domain checks also cover closed-day queues, historical locked work outside availability, week boundaries and 0.001 MT precision. Overview shift totals use each line's actual working hours.

Automatic-backup tests cover atomic publication, export/write failures, retry, single-flight execution, shutdown, restart catch-up and retention that protects manual or invalid files. Status API tests check strict read-only behavior and sanitized responses. `automatic-backup-db.test.ts` exports a current V9 copy from fictional PostgreSQL data, restores it in the disposable database and compares planning, source history, inventory and production progress. `browser-backup-status.cjs` checks disabled/saved/running/degraded/unavailable states, recovery, usable manual download/restore and 320/390px layouts without posting commands.

The 4 November 2026 release includes 342 domain tests, one dependency compatibility test, 11 backup scheduler/status tests, 45 serial PostgreSQL API tests and 18 browser scripts. Runtime dependency audit reports zero vulnerabilities. Production rollout compares all 17 existing tables and the complete portable workspace graph before and after the app-only update; the public repository contains only fictional fixtures.

## Compact workbench interface

`browser-workbench-ux.cjs` adds a nineteenth browser script with fictional fixtures. It checks secondary Planning actions behind More, native keyboard activation, Escape/outside/Tab dismissal, copy/order/combine dialog opening and visible focus restoration. Main Orders and Stock rows keep native Bags/0.001 MT quantities and at least 14px primary text; product disclosures reveal the full saved description and SAP code with keyboard access. Tests measure ordinary row heights and first-screen mobile card position, verify existing order/stock dialogs and 320/390px overflow, and reject all browser commands while comparing the complete unchanged business sections. Existing command, copy, combine, Undo and picker regressions use the More disclosure before performing the same assertions. The full suite continues to verify four fitted desktop lanes, status/action contrast, print output and all other application workflows.

Production readability checks cover consistent product/quantity/time/status order, multi-order badges, aligned allocation table columns with mobile reflow, and plain Overview labels with keyboard/outside-dismissed metric explanations. Navigation assertions use Orders while preserving the existing data route.

Card-preview regressions cover late focus-induced scroll events, real page scrolling and viewport resizing. A focused card retains its accessible preview within the viewport; hover-only previews still dismiss when the page moves.

## Dated-import and split regression coverage

`tests/daily-import-api.test.ts` covers stock-only read-only previews, exact anonymous stock history, reasoned count-only reconciliation and duplicate no-op behavior. Lower dated-sheet orders, status and manual fields are deliberately ignored. The historically named nextday API checks cover authoritative Malaysia dates and all future Issue Dates, mixed/empty dates, duplicate and changed orders, accepted-batch priority, carryover/continuation capacity, V7 restoration and transactional conflicts/retries. `tests/split-api.test.ts` retains quantity-conservation, lineage, rollback, stale-revision and retry coverage.

`tests/browser-baseline-split.cjs` uses fictional multi-file workbooks to exercise the single Baseline/SAP modal, preserved file drafts across mode changes, failed/retried read-only preview, keyboard/focus restoration, scrolling at1366/390/320px, packaging filters and partial-order split/recombine. No mutation suite is allowed against production8080. Real company workbook reconciliation is a separate private staged rehearsal; its files and screenshots must stay outside public Git history.

Verification on 16 November 2026 passed 200 maintained unit tests, one dependency compatibility test, 11 backup scheduler/status tests, 55 PostgreSQL API tests and all 20 browser scripts. Unit discovery is restricted to the actual `src` directory so ignored rollback copies cannot inflate local results. Additional API checks cover duplicate history after later stock activity and manual review, an established zero-stock baseline, and historical DONE/OUT without invented timestamps. The production build passed at that release; the runtime dependency audit reports zero vulnerabilities. A private five-day baseline was imported and restored in a separate database, with every latest Closing checked against the ledger. Real records and maintenance payloads are excluded from the public repository.


## Future-dated SAP import, carryovers and PM preferences

`src/lib/feedWorkbook.test.ts` verifies that every future Goods Issue Date is eligible, while today/earlier/invalid-date rows are excluded before unrelated material or quantity validation. Eligible rows still require valid fields. Coverage also includes full identifiers, manual mapping with the same date gate, duplicate validation among eligible rows, month/year boundaries and empty matches. The dated-sheet parser ignores malformed lower order cells entirely.

`tests/browser-nextday.cjs` uses fictional `.xlsm` fixtures and an explicitly disposable loopback database (`BROWSER_ALLOW_REPLACE=1`, production 8080 rejected). It exercises stock-only import with no order creation, tomorrow-and-later eligibility/exclusion counts, duplicate retention, a simulated midnight context change that preserves the file, zero eligible rows, read-only dates, line-preference search, and single-modal scrolling/focus at 320/390/1366px. Business data is backed up and restored in `finally`; browsers are closed even on failure.

Run new scenarios alongside maintained unit/API/browser regressions in the isolated databases. The local-only reset rehearsal must compare retained catalog, inventory-product policies and Settings, prove a full restore first, and verify empty operational records afterward. Do not import actual company files or include private backups/screenshots in public tests. Release test totals are recorded only after the current verification completes.

`tests/browser-carryover.cjs` verifies a draft containing only Continue / Carry over proposals, browser-local save/resume, confirmation without replacement cards, unchanged original IDs/quantities/actuals/locks, V7 continuation reservations, reload deduplication and 1366/390px modal bounds and focus. It requires the same disposable-database opt-in and restores its original workspace in `finally`.

## Draft filtering and bulk adjustments

`src/lib/orderFilterPresets.test.ts` covers fixed/relative dates, leap-day and year boundaries, validated storage, duplicate names and limits. `tests/browser-issue-selection.cjs` also covers explicit named-filter save/apply/update/delete, reload, responsive layout and draft assignment/manual-adjustment explanations. Planner tests verify reason metadata independently of job/commit data; saved-draft tests cover backward compatibility and explanation validation. `tests/desktop-diagnostics.test.cjs` verifies the allowlisted diagnostic payload and authorization before any file selection or write.

`tests/browser-draft-bulk.cjs` uses 52 fictional orders to cover filtering before 50-row pagination, cross-page selection, selection clearing on search changes, and DO/full Material searches. A fixed future card leaves insufficient capacity for a proposed group: preview must reject the whole adjustment without changing the browser draft or database. A valid alternative checks preview invalidation, stable draft identity/order, preserved quantities and allocations, unchanged carryovers, 1366/390px dialog bounds and final full-draft confirmation.

Run this focused browser check with `BROWSER_BASE_URL` pointing to a disposable loopback server and `BROWSER_ALLOW_REPLACE=1`. The script refuses production port 8080, restores the initial test workspace in `finally`, and closes its browser. It is also included in `npm run test:browser`. Screenshots go to ignored `output/playwright/draft-bulk/`.

Verification on 20 November 2026 passed 230 maintained domain tests, one dependency compatibility test, 11 backup scheduler/status tests, 69 PostgreSQL API tests with zero skips, and all 22 browser scripts. App/server typechecks, the production build passed at that release. A private full database dump was restored in an isolated database, migrated, exported as V7 and restored again; jobs, orders, ledger, progress, retained activity, catalog, stock policies and Settings were compared. Zero-continuation regressions include receipt-before-Start, full receipt, correction to zero, reload, Start without resurrecting old capacity, and V7 restoration. No company fixtures or recovery files are published.

## Installer upgrade paths and shortcuts

The Windows release job runs `scripts/test-desktop-installer-upgrade.ps1` after packaging. This is a disposable-CI-only installer check, not a user maintenance script. It installs into a temporary path without the product name, performs a silent update, checks the exact executable path and desktop/Start menu link targets, retains a private-data sentinel, and repeats after removing the desktop shortcut to verify that an opt-out remains respected. Never run installer integration checks against an existing user installation or production data directory.

Planning wizard regression checks cover selection without writes, retained edits across step navigation, final review/confirmation, native date input labels, short Timeline order summaries and complete order moves. Existing carryover, batch transfer, retry and bulk-adjustment checks use the explicit review step.

## Plant display and shift handover

`src/domain/handover.test.ts` validates strict command/portable data boundaries. `tests/handover-api.test.ts` covers authenticated Viewer reads, Admin mutations, server actor/time, link validation, revision/idempotency, filtering/pagination, handled history and V9/V8 recovery behavior using a disposable database. `tests/browser-handover-wallboard.cjs` exercises create/conflict text retention, prior-day items, linked details, handling, unsaved-close guard, Viewer controls, read-only wallboard, fullscreen, connection recovery and desktop/mobile bounds.

## Current table display and detail-panel checks

`browser-uiux-remaining.cjs` verifies per-table density/column choices, reload persistence, reset, corrupt/unavailable storage, keyboard dismissal, mobile bounds, and all-page Excel/PDF exports while optional table columns are hidden. It also checks exact before/after business-data equality, production detail tabs and guarded order-detail return.

`browser-workbench-ux.cjs` explicitly selects Compact before asserting compact row heights; Comfortable intentionally uses larger text/spacing. `browser-business-priorities.cjs` keeps its first-screen table-position limits so new controls cannot silently push Orders/Stock below the established viewport target. Draft matrix checks live in `browser-issue-selection.cjs`; keyboard/responsive metric-help checks live in `browser-ui.cjs`.

For documentation-only changes, validate referenced files/links and current contracts, and render every delivered document page. Application and installer suites need not be rerun locally when no executable code, dependency, configuration or binary changes; the repository CI still runs on pushes.
