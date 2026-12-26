# Command API

Reviewed against Millplan v0.5.23 on 8 December 2026. See the [maintainer handoff](HANDOFF.md) for deployment and recovery boundaries.

Default base URL: `http://127.0.0.1:8080` (configurable through PORT). Responses use JSON. All business endpoints require a valid session. The default boundary accepts only loopback Host names on configured ports and rejects foreign/cross-site browser mutations.

## Authentication and authorization

`GET /api/health` and `GET /api/auth/session` are public. Session response: `{user: AuthUser | null, setupRequired: boolean}`. User fields are `id`, `username`, `role` (`admin` / `viewer`), `active`, `mustChangePassword`, `createdAt`, `updatedAt`, `lastLoginAt`. Hashes and tokens are never included in JSON.

| Endpoint | Input / permission |
| --- | --- |
| `POST /api/auth/setup` | `{token,username,password}`; one-time private host bootstrap ticket, empty account table only |
| `POST /api/auth/login` | `{username,password}`; sets HttpOnly session cookie |
| `POST /api/auth/logout` | `{}`; session required, revokes current session |
| `POST /api/auth/change-password` | `{currentPassword,newPassword}`; session required, revokes all user sessions; sign in again |
| `GET /api/admin/users` | Admin; `{users: AuthUser[]}` |
| `POST /api/admin/users` | Admin; `{username,role,password}` |
| `PATCH /api/admin/users/:id` | Admin; subset of `{role,active}` |
| `POST /api/admin/users/:id/reset-password` | Admin; `{password}` |

Passwords contain 8–128 characters. New/reset staff passwords require a change before any business access. Login and setup return the session response; password change returns `{user,signedOut:true}` and clears the cookie. Account updates/reset return `{user}`. There is no registration endpoint. Duplicate usernames are case-insensitive. The last active Admin is protected.

The 12-hour `millplan_session` cookie is HttpOnly, SameSite=Strict and Secure over HTTPS. All auth writes retain exact-origin/JSON checks. All business writes and previews require Admin; `/api/backup`, `/api/backup/previous` and `/api/backup/status` require Admin. Viewer reads support browser-generated Excel/PDF exports and redact workspace recovery payloads. Anonymous business calls return 401; insufficient roles or temporary-password restrictions return 403. Account disable, role change and password reset revoke sessions. Authentication tables are outside portable V10 backups/restores; native dumps omit live session rows.

## Endpoints

| Method and route | Result |
| --- | --- |
| `GET /api/health` | `{"status":"ok"}` when a database query succeeds; 503 on a recognized database outage |
| `GET /api/inventory/production-summary?date=YYYY-MM-DD` | Repeatable-read `{revision,date,netQuantityMt,jobCount,unconvertedCount}`; exactly one valid date, no other filters |
| `GET /api/workspace` | Consistent workspace envelope; `Cache-Control: no-store` |
| `GET /api/operations-summary` | Read-only repeatable-read `{revision,serverNow,asOfDate,dueSoonThrough,counts,freshness}`; rejects all query parameters |
| `GET /api/inventory` | Finished-goods products, exact variant buckets and stock freshness |
| `GET /api/performance/readiness?from=YYYY-MM-DD&to=YYYY-MM-DD` | Signed-in users. Counts by past Issue Date and evidence classification (onTime, late, short, unknown). |
| `GET /api/attention` | Authenticated. Active orders still to plan through today, standard stock shortages, pending reviews and freshness dates. |
| `GET /api/planning/versions?date=YYYY-MM-DD&target=N&base=M` | Admin. Omit base to preview eligibility against the current plan. Omit target to select the previous version. Historical comparisons are read-only. |
| `GET /api/handover/transfers?date=YYYY-MM-DD` | Authenticated. Returns a live shift list, submissions for the selected day and all outstanding acknowledgements. |
| `GET /api/planning/reoptimise?date=YYYY-MM-DD` | Admin. Read-only proposal using one database snapshot, with shift bounds, planned changes and their impact, metrics, revision, server timestamp and proposal digest. |
| `GET /api/inventory/order-index` | Authenticated read-only snapshot of workspace revision and order identities, customers, issue dates, inventory variants and reserved quantities in native units |
| `GET /api/inventory/orders` | Reservation, production, collection and net-to-plan progress |
| `GET /api/inventory/daily?date=YYYY-MM-DD` | Daily Opening, movements and Closing; date is optional |
| `GET /api/inventory/ledger?itemId=...&limit=...` | Ledger entries; optional item and limit filters |
| `GET /api/inventory/orders/:id/journal` | Production and collection history for an order |
| `POST /api/data/preview` | Admin-only, read-only SAP comparison |
| `POST /api/inventory/daily-import/preview` | Admin-only, read-only stock-report comparison |
| `POST /api/inventory/draft` | Admin-only, read-only planning proposal |
| `POST /api/inventory/draft/compare` | Admin-only. Same inputs with explicit issueDates. Returns three draft previews in orders-first, preference and balanced order from one read-only workspace snapshot |
| `GET /api/orders/recent-manual` | Admin-only. Up to 24 original customer names and stock item IDs from the signed-in user's manual or WhatsApp orders, newest first |
| `GET /api/backup/status` | Read-only automatic portable-backup status; rejects all query parameters; no filesystem paths or backup payloads |
| `POST /api/commands` | Applies one validated command and returns the confirmed envelope |

Envelope:

The operations summary captures one MYT date and counts all matching rows, independently of pagination. `counts.overdueToPlan` matches `/api/data?view=needs-production&deliveryTo=<yesterday>`; `dueSoon` matches pending delivery orders between `asOfDate` and `dueSoonThrough` (today + 3, inclusive). `stockShortages` counts standard blank-Medication/FMR MTS products whose available stock is below a non-null safety target; missing standard buckets count as zero stock and other variants cannot offset them. `pendingImportReviews` counts pending review rows. Freshness includes `latestOrderImport: {asOfDate,importedAt} | null`, `newestExcelAsOfDate`, `inventoryBaselineDate` and `lastVerifiedStockCountDate`. A late upload of an older file can therefore have a newer upload time and an older file date. This endpoint writes no records and changes no revision.

Automatic-backup status returns `enabled`, `format: "portable-v10"`, `intervalHours`, `retentionCount`, `state` (`disabled`, `idle`, `running` or `degraded`), `lastAttempt: {at,result,code?,sanitizedMessage?} | null`, `lastSuccess: {at,fileName,bytes} | null` and `nextAttemptAt: string | null`. Attempt results are `success`, `failed` or `success_with_warning`. UTC timestamps are formatted as MYT in Settings. Failure is operational status, not a business-data mutation or a failed database health check. No HTTP trigger, deletion or stored-file listing endpoint is provided; manual export and previewed restore continue through the existing backup flow.

```typescript
interface WorkspaceEnvelope {
  state: AppState; // schemaVersion: 2, catalog, jobs, settings, events
  revision: number;
  isDemo: boolean;
  previousBackup: AppState | null;
  updatedAt: string; // ISO timestamp
  canUndo: boolean;
}
```

POST requires `Content-Type: application/json`. The command body limit is 66 MB (portable backup payloads are capped at 64 MB); SAP order preview is capped at 10 MB, daily-stock preview at 66 MB and planning-draft preview at 1 MB; unknown request/command fields are rejected.

```json
{
  "expectedRevision": 0,
  "commandId": "a-new-uuid-for-this-action",
  "command": {
    "type": "job.create",
    "input": {
      "date": "2026-10-16",
      "lineId": "PM1",
      "orderNo": "EXAMPLE-001",
      "productCode": "DEMO-A",
      "description": "Example production",
      "bin": "B01",
      "mode": "bags",
      "bagCount": 200,
      "quantityMt": 10,
      "remarks": ""
    }
  }
}
```

Read the current revision first. Use a new command ID for a new action; retain the **same ID and identical command** for an uncertain retry. A duplicate can return a newer current workspace than the original response. Do not generate a new ID merely because the first response was lost.

## Commands

| Type | Additional fields |
| --- | --- |
| `job.create` | `input: JobInput` (all fields in the example required) |
| `job.update` | `jobId`, `patch: Partial<JobInput>` |
| `job.move` | `jobId`, `toLineId`, optional `beforeJobId`; omitted means append |
| `job.start` | `jobId`; start time is server-generated |
| `job.positionLock` | `jobId`, `locked` boolean. A pending pin persists as positionLocked and validated lockedSegments. Start consumes the flag. |
| `planning.fillGap` | `start` and `end` are the exact opening bounds in Unix milliseconds. `input` follows `job.createFromSources` with exactly one eligible order and its full net quantity. Validates the current clock, order version, reservations and all existing scheduled segments before saving. |
| `planning.restoreVersion` | `date`, `revision` identify the saved target. The envelope still requires the current expected revision. Revalidates protected work, capacity, order eligibility, net increases and recorded stock links. |
| `handover.submit` | `date`. The server captures unfinished batches and unresolved notes through the selected day, with the sender and timestamp. |
| `handover.acknowledge` | `transferId`. Records the signed-in Admin and receipt time once. No automatic note resolution or production posting. |
| `planning.reoptimise` | `date`, `asOf`, `signature` from preview. Recomputes the proposal at the given revision and rejects mismatches and previews older than ten minutes. |
| `data.pasteOrders` | `rows` of 1–200 data.createManualOrder commands sharing source and stock preference. Validated and committed atomically. |
| `job.startEarlier` | `jobId`, `actualStart` before server time and a required `reason`. Applies start and audited time correction atomically with the same order restrictions as Start. |
| `job.pause` | `jobId`, nonblank `reason` (trimmed, at most 1,000 characters); time is server-generated |
| `job.resume` | `jobId`; time is server-generated |
| `job.complete` | `jobId`, `actualQuantityMt`, optional `completionNote`; end time is server-generated |
| `job.recordActual` | `jobId`, `actualQuantityMt`, optional `completionNote`; preserves existing start/end |
| `job.correctActualTimes` | `jobId`, `actualStart`, optional `actualEnd` (required for completed cards), nonblank `reason`; corrects running/completed timestamps without replaying output |
| `job.cancel` | `jobId` |
| `job.clearPendingDay` | `date: YYYY-MM-DD`; atomically cancels eligible pending cards assigned to that date, preserving production-recorded cards, orders and stock |
| `job.reportIssue` | `jobId`, nonblank `reason` |
| `job.resolveIssue` | `jobId` |
| `job.confirmBin` | `jobId` |
| `job.copyBatch` | `sourceDate`, `targetDate`, `items: {sourceJobId, orderNo, quantity}[]`; 1–500 items |
| `catalog.create` | `input: {code, description, defaultMode}` |
| `catalog.update` | `productId`, `patch: Partial<{code, description, defaultMode}>` |
| `catalog.setActive` | `productId`, `active: boolean` |
| `settings.update` | complete `settings: Settings` |
| `workspace.restore` | `backup: AppState` or supported portable V3–V10 backup; validates then replaces the business workspace with a recovery copy |
| `workspace.resetDemo` | `date: YYYY-MM-DD`; replaces workspace with demo and retains recovery copy |
| `workspace.clearBusinessData` | `reason`, `confirmation: "DELETE"`; Admin-only atomic business-data deletion, configuration/accounts retained and full previous recovery copy saved |
| `workspace.undoLastMove` | No additional fields |

Lines are `PM1` through `PM4`. Quantity mode is `bags` or `bulk`; use `bagCount: null` for bulk. Quantities must be finite and non-negative. Bagged MT is calculated using the configured bag weight. Scheduling and status constraints are checked server-side. See [domain types](../src/domain/types.ts) for complete settings/job/backup shapes.

Copy quantity is a discriminated object: `{mode: "bags", bagCount: 200}` or `{mode: "bulk", quantityMt: 10}`. Its mode must match the source. Dates must differ, sources must belong to `sourceDate`, and cancelled/duplicate source IDs and blank new order references are rejected. Cards are ordered by their original line/sequence, appended to `targetDate`, reset to pending and scheduled with current rules. Any invalid item or schedule collision rolls back the whole batch. Use the same request ID/content to retry an uncertain copy; the batch cannot partially persist.

Catalog codes are trimmed and unique ignoring case, including inactive products. Code length is at most 80, description at most 200; both are required. Create defaults to active; setActive controls availability. Stored products have `{id, code, description, defaultMode, active}`. Catalog changes do not rewrite existing job fields. Empty ordinary workspaces have no products; explicitly reset Demo workspaces include eight fictional products.

Working hours remain editable through `settings.update`, including after legacy calendar activation. Changing `dayStart` or `availableHours` creates or replaces today's MYT calendar period using the transaction timestamp; callers must preserve the returned `calendarHistory` / `calendarCutover` metadata unchanged. Earlier assigned-day calendars and started/paused/completed locked segments are retained. Newly committed inventory drafts have a server-owned `calendarManagedRelease` field so their pending release floors can follow later hours changes; public job create/update inputs cannot write it. Manual and unmarked older release floors are preserved. Generate and review a fresh planning draft after changing hours; the save does not add or delete production cards.

Current database portable exports use **V10**; the embedded planning `AppState` and offline planning exports remain **V2**. These are independent format numbers. Restore accepts supported V1–V9 legacy files, with warnings for missing sections; V1 planning is normalized with an empty catalog. A planning-only restore does not contain source orders or inventory and replaces those business sections with empty data. Portable restore retains a recovery copy but does not replace authentication tables. Full database dumps are a separate recovery format.

## Order selection and planning impact (0.5.37)

- `GET /api/data/selection` uses the same filters as `GET /api/data` without pagination. It returns `{revision, ids}` for up to 2,000 active, undelivered inventory orders. Recheck planning eligibility before draft generation.
- `data.batchOrderAction` accepts distinct `sourceOrderIds`, `action` (verify or hold) and a required `reason`. Verification keeps Issue Dates. All selected rows must still be active. The transaction, workspace revision and command ID cover the entire group.
- Holds and single-order `data.setPlanningControl` holds/cancellations accept `batchAction` (remove, stock or review). Omission preserves links for older clients. Cards with execution evidence, locks or issues require `acknowledgeProtected: true` and remain unchanged. Remove subtracts only the affected native-unit shares. Stock keeps the physical total without posting inventory.
- Both pickup filters and counts require active, uncollected orders with full remaining coverage after the Issue Date. The Excel outstanding counter retains day-one semantics.

## Stock forecast, SAP comparison and collections (0.5.38)

- The inventory snapshot includes `postedByJob` in native units, net of corrections. The client combines it with order progress and scheduled jobs from the same workspace revision. Forecasts are read-only. Replenishment uses the normal production editor and `job.create`.
- SAP import updates optional `sapPresence` in the same transaction as order admission. Matching uses DO and full material code. Each unit has an independent Issue Date range. `lastSeen`, `comparedOn`, `issueDate`, `unit`, `misses`, `fileKey` and optional `verifiedAt` are preserved in backups. Missing rows never cause automatic cancellation. Verify active orders with `data.batchOrderAction` and action `verify`.
- `GET /api/inventory/collections?from=YYYY-MM-DD&to=YYYY-MM-DD` returns collection records by dispatch date with corrections applied. Both roles can read this report.
- Admin command `delivery.collectBatch` accepts `occurredOn`, `postingKey`, `vehicle`, `remarks` and 1–500 distinct `rows` containing `sourceOrderId` and `quantity` in Bags or MT. All orders must be active, reserved and for the same sold-to party and ship-to destination. A validation failure rolls back the whole group. Retry an uncertain request with its original identifiers and payload.
- Quick edit drafts are local to the account and profile. A refresh compares field values before submitting the existing revision-checked `data.quickEdit` command.

## Inventory and order command reference

These commands use the same revision, receipt, Admin and transaction boundaries. Refer to [inventory command types](../src/domain/inventoryTypes.ts), [daily-import types](../src/domain/dailyImport.ts) and [command parser](../src/domain/commands.ts) for complete required fields and strict validation.

| Command | Purpose / main fields |
| --- | --- |
| `inventory.configure` | `itemId`, policy/weight/extra `patch`; historical movement snapshots stay unchanged |
| `inventory.adjust` | Reasoned count adjustment; `itemId`, bucket, `quantityDelta`, optional `countedQuantity`, `reason`, `postingKey`, optional `occurredOn` |
| `inventory.receive` | `itemId`, bucket, positive `quantity`, optional `movementType` (`received`, `return`, `rework`), `postingKey`, optional note/date; rework removes stock |
| `production.recordReceipt` | `jobId`, cumulative native-unit `totalActualQuantity`, optional `occurredOn`; the UI converts its new-entry quantity to this cumulative total |
| `production.correct` | Original `movementId`, `correctedTotalQuantity`, `reason`, `postingKey`, optional date |
| `production.correctJobTotal` | `jobId`, `correctedTotalQuantity`, `reason`, `postingKey`, optional date; retains correction/reversal history |
| `delivery.record` | `sourceOrderId`, this collection's native-unit `quantity`, `postingKey`, optional date |
| `delivery.reverse` | Original `movementId`, this reversal's `quantity`, `reason`, `postingKey`, optional date |
| `data.updateManualFields` | `sourceOrderId`, protected manual-field `patch`; SAP imports do not overwrite it |
| `data.setOrderNotes` | `sourceOrderId`, `notes` (up to 2,000 characters); separate from SAP Remark |
| `job.transferOrder` | `jobId`, `sourceOrderId`, `toLineId`, optional `targetJobId`; moves one allocation from an eligible pending card |

`inventory.importBaseline`, `inventory.importWorkbook` and `inventory.importDailyReports` remain compatibility entries. New UI stock imports use `inventory.importStockReports`; compatibility paths do not authorize importing lower dated-sheet orders. Collection and physical stock receipt are separate actions from production status.

## Pause intervals and change history

Paused jobs keep `status: "running"` and optionally store `pauseIntervals: {pausedAt: string, resumedAt: string | null, reason: string}[]`. Only running jobs can pause/resume; at most the final interval may be open. Intervals are ordered, non-overlapping, start no earlier than actual start and end no later than actual end. Completing while paused closes the interval at the same timestamp as actual end. Clock regressions are rejected. Pausing does not change `lockedSegments`, release the line or recalculate planned utilisation. Copy omits all pause intervals.

Do not send pause/resume timestamps: unknown command fields are rejected. Both commands use normal revision checks, transactions, receipts and retry deduplication. A job accepts at most 10,000 pause intervals.

New activity may carry `changes: {field: string, before: string | number | boolean | null, after: string | number | boolean | null}[]`. These snapshots are derived from normalized persisted values. Unchanged fields and incidental timestamps are omitted; missing values use `null`. Move Undo stores the reverse changes. Settings changes record causal settings values, not every derived pending-job quantity. Large settings lists use bounded count/fingerprint summaries. At most 100 unique changed fields are accepted per event.

Existing jobs/events may omit these optional fields and remain readable in version 1 or 2 imports. The JSON schema version remains 2; no SQL migration is needed for the optional JSONB fields. Restore replaces activity along with the workspace. The visible activity entries are not an immutable compliance log. Authenticated command actor metadata is retained separately in `security_audit`, outside portable business restores.

## Errors

```json
{
  "error": {
    "code": "STALE_REVISION",
    "message": "The workspace changed. Refresh it before making another change.",
    "requestId": "server-generated-id"
  },
  "workspace": "latest envelope is included for STALE_REVISION"
}
```

| Status | Typical codes | Client handling |
| --- | --- | --- |
| 400 | `INVALID_COMMAND`, `INVALID_REQUEST`, `MALFORMED_JSON`, `INVALID_HOST` | Correct input/request; domain validation did not apply a change |
| 401 | `AUTH_REQUIRED` | Sign in again; preserve unsaved work before retrying |
| 403 | `ADMIN_REQUIRED`, `PASSWORD_CHANGE_REQUIRED` | Use an authorized account or complete the required password change |
| 403 | `INVALID_ORIGIN`, `CROSS_SITE_REQUEST` | Use the local application or explicitly configured development origin |
| 409 | `DRAFT_EXPIRED`, `IMPORT_TARGET_DATE_CHANGED` | Keep the selected files/draft, refresh server context and regenerate or preview again |
| 409 | `STALE_REVISION` | Accept latest envelope, keep draft and review before submitting a new action |
| 409 | `COMMAND_ID_CONFLICT`, `UNDO_NOT_AVAILABLE` | Do not reuse an ID for different content; Undo may have expired |
| 413 / 415 | `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` | Reduce input / send JSON |
| 503 | `DATABASE_UNAVAILABLE` | Reconnect, retaining the command ID for uncertain saves |
| 500 | `INTERNAL_ERROR` | Preserve the draft and retain request ID for diagnostics |

Do not infer a failed commit from a disconnected response: the database may have committed before the client lost the reply. Use the idempotent retry contract. Logs and public error responses do not expose connection URLs or SQL details.


## Source order data

- `GET /api/data`: `search`, `deliveryFrom`, `deliveryTo`, `unit` (`MT|Bags`), `productionStatus`, `deliveryStatus`, `overdue` (`production|pickup`), `importId`, `page`. Returns 50-row `items`, `page`, `total` and filtered `stats` across all matches. Current lead/pickup days use the Malaysia calendar and saved Issue Date; raw imported day counts remain available separately.

`productionStatus=stock-ready` selects orders whose remaining collection quantity is covered by compatible inventory reservations. `stats.stockReady` counts these separately from `stats.completed`; reserving stock does not record production or delivery. Historical completion remains `external-complete`.

SAP `SourceImportInput` also accepts optional `useExistingStock: boolean` (default `true`). It is saved only for newly accepted orders; duplicates retain their original policy. `false` reserves only net production attributed to that order, capped by physical stock, rather than general pre-existing stock. Such attributed output is protected before ordinary reservations are allocated. Inventory order-progress queries expose `useExistingStock`. V10 portable inventory rows retain this flag; V1–V9 restores default it to `true`, with an explicit UI warning.
- `GET /api/data/import-context`: server-authoritative `{asOfDate,targetIssueDate,timeZone:"Asia/Kuala_Lumpur",revision}`. Dates are Malaysia today and tomorrow; no client date override is accepted.
- `GET /api/data/imports`: batch options (ID, file name, as-of date, import timestamp and row count).
- `GET /api/data/:id`: current fields, production/delivery status, linked card ID, deadline counts, review flag and immutable versions.
- `POST /api/data/preview`: `SourceImportInput` (`fileName`, `sheetName`, `digest`, `asOfDate`, normalized `rows`). Read-only validation/comparison; every row must have Goods Issue Date (`deliveryDate`) on or after server tomorrow and `asOfDate` equal to server today. Response includes `asOfDate`, `targetIssueDate`, added/changed/unchanged totals and changed field names. `409 IMPORT_TARGET_DATE_CHANGED` requires reloading context and re-previewing the retained file.
- `GET /api/backup`, `GET /api/backup/previous`: current V10 backup or retained compatible recovery backup (which may use an earlier supported format). Data is fetched on demand, not in the live workspace response or Undo snapshot.

All source mutations use the existing `POST /api/commands` revision/command-ID envelope:

```ts
{ type: 'data.import', input: SourceImportInput }
{ type: 'job.createFromSource', input: { sourceOrderId, sourceOrderVersion, date, lineId, bin, remarks } }
{ type: 'data.setDeliveryStatus', sourceOrderId, delivered, reason? }
{ type: 'settings.activateCalendar', effectiveFrom, dayStart, availableHours }
{ type: 'job.start', jobId }
```

`job.start` rejects a client-supplied `actualStart`; the server timestamp is retained on retry. Import accepts up to 2,000 orders per transaction, validates every row before writes, and retains existing orders absent from the file. An order can be split across several cards; a combined card stores ordered source allocations. Imports only insert previously unseen DO + full-material identities; existing orders are skipped without new source versions or changed import dates. Source fields on linked cards cannot be changed through ordinary `job.update`; cancelled cards can be replanned. Delivery reopen requires a reason. Imported Done never invents actual production timestamps.

Legacy database portable backup v3 is `{schemaVersion:3, exportedAt, planning:AppState, sourceData:{imports,orders,versions}}`. Restore validates the complete graph inside the transaction and retains both planning and source data as a recovery copy. Version 1/2 planning backups remain accepted and replace Data with an empty set. Live `AppState.schemaVersion` remains 2 for planning compatibility.

### Combined order production

```ts
{ type: 'job.createFromSources', input: { orders: [{sourceOrderId, sourceOrderVersion, plannedQuantity}], date, lineId, bin, remarks } }
{ type: 'job.combinePending', jobIds: [firstId, secondId], bin, remarks }
{ type: 'production.correctJobTotal', jobId, correctedTotalQuantity, reason, postingKey, occurredOn? }
```

Create accepts 1–500 unique order shares and derives the product, snapshots and card total on the server. Combine accepts 2–500 pending/unposted source cards on one date and line with identical product/packaging/bucket identity. It keeps the earliest card and cancels the other originals atomically. Stale versions, incompatible products and invalid allocations roll back the whole command. All normal revision checks and command receipts apply.

`Job.sourceAllocations[]` saves source ID, version, immutable source snapshot (including customer/date when available) and planned quantity in the source unit. Legacy singular source metadata remains readable. Current V10 backups retain source allocations and the full production ledger; allocations were introduced in V4. Import previews expose `skipped` and per-row `importAction: "insert" | "queue-review" | "skip-unchanged"`; `changed` is informational and never authorizes overwrite.

`GET /api/inventory/jobs/:id/production` returns the physical card total and optional `orderTotals` split by source order; a `null` source ID identifies extra stock. Correcting a card total retains original postings and records the required reversal or additional receipt. A combined card is posted once and attributed in allocation order, with output beyond the allocated total becoming compatible stock.

Draft demand rows may include `sourceAllocationQuantity`: the actual order portion of physical `quantity`. Draft job `sourceAllocations` cannot exceed current unplanned order demand; their sum can be smaller than physical card quantity, with the balance becoming stock. Omit allocations for a pure stock continuation.

`POST /api/inventory/draft` accepts optional boolean `combineSameProduct` (default `true`). Adjacent compatible MTO orders in accepted priority order are grouped within the same due date before line allocation; each card retains its source allocations, with at most 500 orders per card. Grouping never pulls a later order ahead of intervening demand. Different due dates remain separate batches. `false` keeps separate order cards. Queue priority is in-progress continuation, unfinished earlier accepted batches, newly accepted batches, then MTS; batch order is stable. The response includes `carryovers` and `carryoverBacklog` in addition to new `jobs`, demand/backlog, utilisation and late warnings. Generation is read-only; it only proposes changes to eligible existing cards.


Draft preview accepts `fromDate`, `toDate` (at most 31 planning days), optional `issueDates` (up to 366 distinct Goods Issue Dates), optional `sourceOrderIds`, `planningMode: "preference" | "balanced" | "orders-first"`, `includeStockReplenishment` and `combineSameProduct`. An explicit empty `issueDates` array excludes new MTO demand, while unfinished work is considered separately. The legacy `demandThrough` field remains accepted for compatibility; the current UI selects Issue Dates rather than a due-by cutoff. Selection and remaining quantities are revalidated at preview and commit.

Current-day preview capacity begins at a five-minute boundary at least five minutes after generation. `generatedAt` remains the actual generation timestamp. Confirm before the earliest proposed `notBefore` (including carryover segment starts); `planning.commitDraft` returns `409 DRAFT_EXPIRED` after that time instead of silently shifting release times. Revision, inventory and capacity validation still apply. A previously recorded command receipt is resolved before expiry checks, so retries of an uncertain committed request remain safe.

## Overview receipt summary and planning previews

Production summary counts `production` movements and reversals of production by ledger `occurred_on`. Imported baseline production, receipts of other types, dispatch and stock adjustments are excluded. MT uses the immutable movement snapshot (or original production snapshot on reversal); bag conversion uses saved weight, never today's stock policy. Unknown bag conversions are omitted from net MT and counted in `unconvertedCount` (movement entries). `jobCount` counts distinct linked jobs, including a job whose net receipt is zero. The returned workspace revision identifies the same read snapshot; the client reconciles a mismatch before displaying it with planning metrics.

Move review is a pure client-side calculation using shared scheduling rules and current order deadlines from the same revision. Confirm sends the existing `job.move` command with the unchanged workspace version guard. Deadline risk uses Malaysia calendar finish date, matching Generate planning.

Generated drafts use browser-local storage key `millplan.planning-draft.v1`, with a strict V2 payload parser and 8 MB limit. The storage key keeps its `.v1` suffix; that suffix is not the payload version. Legacy V1 drafts are recognized, but migrated criteria require regeneration; a concrete pending command keeps its original retry identity. There is no server-side saved-draft service or database schema change for browser-local persistence. Saved drafts retain their base revision/timestamp; a changed workspace or passed planning date requires regeneration. Before `planning.commitDraft`, the exact command ID, expected revision and body are persisted. Reload retries reuse them so the command receipt resolves an already-committed result before stale checking. Local storage uses best-effort instance/timestamp/fingerprint checks and storage events for other tabs; it is not an atomic multi-user draft service. Portable workspace backup is V9 and does not include this browser-local draft.

## Date-specific line hours, progress and import reviews

`settings.replaceWorkingHoursOverrides` accepts `{date, lines:[{lineId,dayStart,availableHours}], reason}`. It atomically replaces exceptions for one current/future MYT date; omitted lines inherit the effective calendar, `availableHours:0` closes a line and an empty list clears that date. Server-owned activation metadata, canonical date/line uniqueness, interval validation, revision checks and command receipts apply. `settings.update` cannot replace this metadata. Pending work and inventory drafts resolve each future date/line window independently; locked execution segments remain absolute.

`GET /api/inventory/production-progress?jobId=a&jobId=b` accepts 1–100 unique IDs and returns `{revision,serverNow,jobs}` from one repeatable-read snapshot. Each job has native-unit `plannedTotal`, nullable `actualTotal`, trusted/untrusted samples, nullable `estimate` and `estimateUnavailableReason`. Actual totals are net ledger receipts. Live estimates require three increasing trusted samples across at least 15 active minutes, latest within 20 minutes, a running/unpaused card below target, and its locked plan end. Corrections append estimate-reset events; completion samples do not qualify. Estimates label ahead/on-plan/late with a five-minute tolerance.

`GET /api/data/reviews?status=pending&page=1` returns 50-row pages, filtered total and per-status counts. `GET /api/data/reviews/:id` returns current/candidate fields, observed/current source versions, protected fields and provenance. Existing import rows use `importAction:"queue-review"` for changed candidates or `"skip-unchanged"`; only unseen identities use `"insert"`.

Commands `data.applySourceCorrection {reviewId,expectedSourceVersion,selectedFields,reason}` and `data.dismissSourceCorrection {reviewId,expectedSourceVersion,reason}` use the ordinary versioned command envelope. Apply verifies the pending candidate and source version under lock, permits only selected safe fields, recalculates compatible reservations and creates an immutable source version. DO/material/unit identity, protected manual fields and quantity with reservations/execution cannot be replaced. Stock movements, old allocations and card snapshots are not replayed or rewritten. An obsolete review can be dismissed against the current source version. Duplicated semantic imports backfill missing review candidates without replaying inventory.

Current portable database backup V9 is `{schemaVersion:9,exportedAt,planning,sourceData,inventory,productionProgress,baselineHistory,dailyPlanning,handoverNotes}`. `handoverNotes` is `{notes:HandoverNote[]}`. V8 retains `sourceData.orders[].manualNotes` but has no handover section; V7 also lacks manual order notes. The complete reference graph is validated and the previous workspace is retained transactionally. `dailyPlanning` contains `admissionBatches`, `orderAdmissions` and `continuationReservations`; `planning.settings.linePreferences` stores routing preferences. Planning `AppState` and offline export remain version 2. V1–V9 restore remains supported; missing admission metadata does not silently admit legacy orders into automatic new demand.

## Stock-only Baseline, future-dated SAP and split cards

`POST /api/inventory/daily-import/preview` accepts `{reports: StockReportInput[]}` and returns revision, file/date/stock counts, formula/continuity/count differences, warnings and `requiresReconcile`. It is read-only and does not inspect or project orders. `GET /api/data/:id/observations` reads retained historical observations; new stock-only imports do not append them.

Stock/import revision-checked `/api/commands` variants:

```typescript
{type:'inventory.importStockReports', reports:StockReportInput[], reconcile:boolean, reason:string}
{type:'data.importBatch', inputs:SourceImportInput[], decisions?:MatchDecision[]}
{type:'data.quickEdit', revision:number, reason:string, changes:Array<{
 sourceOrderId:string, notes?:string, issueDate?:string, medication?:string, fmrOmed?:string
}>}
{type:'data.reviewSchedule', revision:number, jobId:string, date:string, lineId:'PM1'|'PM2'|'PM3'|'PM4'}
{type:'data.setPlanningControl', sourceOrderId:string,
 action:'release'|'hold'|'cancel'|'historicalDone'|'historicalOut', reason:string, stockAccounted?:boolean}
{type:'job.splitPending', jobId:string, groups:Array<{
 date:string, lineId:'PM1'|'PM2'|'PM3'|'PM4', bin:string, remarks:string,
 allocations:Array<{sourceOrderId:string,plannedQuantity:number}>, unallocatedQuantity:number
}>}
```

A stock report includes `fileName`, SHA-256 `digest`, `sheetName`, `asOfDate` and `stockRows` only. Stock rows carry exact unit/bag-weight/policy and all reported daily movements. `orderRows` is excluded from the new command; the legacy daily-report entry only tolerates an empty array and cannot import orders or trigger missing-order checks. Reports in one batch need unique ascending dates. Stock differences require explicit reconciliation and a nonblank reason; existing ledger history is never replayed.

For paired SAP files the client sends one import batch after checking cross-file duplicates. Quick edit accepts 1–50 unique orders in one transaction. Date changes require a reason. Notes are independent of SAP status. Schedule review acknowledges a changed Issue Date on an eligible pending batch and optionally moves the whole batch. Use its current date and line to keep the schedule. Both commands use the workspace revision from the preview alongside the usual expectedRevision and commandId.

SAP `data.import` and `data.importBatch` enforce Goods Issue Date later than Malaysia today server-side, including manually mapped files. They reject empty batches and any rows dated today or earlier. Different future dates may share one batch. `targetIssueDate` remains the inclusive earliest accepted date, not an exact-match date. DO + complete material identifies an order; duplicates retain saved quantity/date/status/manual fields, changed candidates enter review, and missing identities are not deleted. New identities record accepted batch target date and ordinal; duplicate retries retain original priority.

A split creates2–500 nonempty pending children with server-owned `derivedFromJobId`. Quantities use whole Bags or0.001MT; every source allocation and unallocated quantity must balance exactly. Dates/lines/bin/remarks may vary, product and saved source facts cannot. The original is cancelled and retained; its actual output/stock is never changed. Unstarted cards with posted output or locks are rejected. Same-order split portions can recombine only with matching saved source version and snapshot. All validation, child persistence, audit, revision and retry receipts commit together.

Database and automatic backups export V10. The automatic-backup service recognizes validated managed V5–V10 snapshots; portable restore additionally supports older formats. Older restore previews warn about omitted acceptance/continuation history. Historical observations, controls and split lineage remain restorable; a new Baseline never adds order history.

### Reviewed carryovers and PM preferences

`planning.commitDraft` accepts `{type:'planning.commitDraft',previewRevision,jobs:InventoryDraftJob[],carryovers:DraftCarryover[]}`; at least one new job or carryover is required. A carryover contains `jobId`, `kind:'reschedule'|'continuation'`, native `remainingQuantity`, `unit`, original date/line, priority date/ordinal, proposed `date`, `lineId`, `notBefore` and reserved `segments`. All values are revalidated against current stock, actual output and capacity in the same revision-checked transaction. Network retries use the original command ID.

`reschedule` retains the pending card ID, quantity and allocations, and may span several selected days without splitting or cloning the card. `continuation` retains the card's original PM, actual timestamps and locked historical segments; its remaining-capacity reservation is stored separately and cleared/recomputed after actual updates. Zero reservations suppress obsolete unlocked capacity after posted output, including corrected-to-zero receipts; they do not count as new production. Partial capacity leaves a backlog. Other confirmed future cards stay unchanged. Generation at midnight does not itself move cards.

`settings.update` accepts optional `settings.linePreferences = {enabled,defaultPreferredLines,rules:[{fsCode,packaging:'Bags'|'Bulk',preferredLines}]}`. Codes are complete case-normalized FS tokens, never material substrings; rules are unique per code/packaging and each PM list has 1-4 distinct entries. Demand priority wins, followed by earliest day, preferred PM and same-day overflow PM. Equal preferred PMs use earlier completion. See [inventory workflow](inventory-workflow.md#line-preferences) for the default table.

The one-time operational reset is local maintenance only, after backup and restore verification. No HTTP reset endpoint is introduced. Configuration/catalog/item policy survives; new stock must be imported before automatic generation. DataGrip's loopback port remains 5434.


## Planning versions

The database retains up to 30 versions per planning date. Versions are local operational history, cleared on workspace restore, demo reset or business-data deletion. Portable backups include the current plan and optional `handoverNotes.transfers` records. Older backups without transfers remain readable.

## Shift handover

`GET /api/handover` is authenticated and Viewer-readable. Query: optional `shiftDate=YYYY-MM-DD`, `status=open|resolved|all`, optional `lineId=PM1..PM4`, optional `search` (up to 200 characters), and `page` (1–2,000,000). Without a date, only `status=open` is accepted so unresolved items from earlier days remain visible. Results are `{revision,notes,total,page,pageSize:50}` from one consistent read; filters apply before pagination. Search treats SQL wildcard characters literally.

Admin commands use the existing `/api/commands` envelope:

- `handover.create {shiftDate,category:'unfinished'|'machine'|'reminder',note,lineId?,jobId?,sourceOrderId?}`. Note text is nonblank and at most 2,000 characters. Supplied references must exist; PM and job/order allocation links must agree. IDs, authors, saved labels and timestamps are generated by the server.
- `handover.resolve {handoverId}` retains the original record and records the handling actor/time. A second distinct resolution returns `HANDOVER_ALREADY_RESOLVED`; the original command retry stays idempotent.

V9 exports `{handoverNotes:{notes:[...]}}` with open and handled records and saved labels. V1–V8 restores clear missing handover records after a preview warning; the previous recovery copy includes them. Usernames are portable snapshots; account IDs are not imported. Handover notes do not create production or stock movements. Reset-demo clears them with recovery retained.

### Orders-first draft policy

`planningMode: "orders-first"` requires an explicit `issueDates` array. Omission returns 400; an empty array excludes new MTO demand. Omitting the mode retains the compatible preference policy. New MTO placements favour completion date, soft PM preferences within 30 minutes and a whole card unless splitting advances the completion date or saves at least 30 minutes. Split quantities preserve integer bags and 0.001 MT precision. MTS uses the existing preference policy after MTO allocation and may use spare capacity concurrently. Carryover, revision and commit validation are unchanged.

Draft explanation reasons include `orders-first` and `soft-preference`; strict browser draft V2 parsing accepts them. Display totals are derived from the edited projection and are not persisted in preview contracts. There is no schema or portable-backup version change.
