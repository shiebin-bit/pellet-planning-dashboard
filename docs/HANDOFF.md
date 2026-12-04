# Millplan maintainer handoff

Reviewed against application v0.5.15 on 4 December 2026. This is an entry point for IT and the next maintainer; operating procedures are in [Operations](OPERATIONS.md), contracts in [API](API.md), and internal design in [Architecture](ARCHITECTURE.md).

## What is deployed

Millplan is a Windows desktop application containing Electron, a separately supervised Express API, the React interface and PostgreSQL 16. Company PCs use the NSIS installer from the [verified GitHub release](https://github.com/shiebin-bit/pellet-planning-dashboard/releases/tag/v0.5.15); they need no Docker, Node.js or separate PostgreSQL installation. A new installation starts with an empty workspace. Company data and credentials are not part of the installer or public repository.

| Item | Current behavior / location |
| --- | --- |
| Default dashboard | `http://127.0.0.1:8080` |
| Default PostgreSQL | `127.0.0.1:5434`; retained for DataGrip |
| Private data root | `%LOCALAPPDATA%\FFM\MillPlan` for the operating Windows account |
| Desktop configuration | `config/desktop.json` under that private root; separate from a developer checkout's `.env` |
| Database | `postgres/data/` under the private root |
| Automatic business snapshots | `backups/automatic/` under the private root |
| Full database dumps | `backups/database/` under the private root |
| Startup evidence | `logs/startup.log`; fallback `%TEMP%\millplan-startup.log` when the private root cannot be created |
| Desktop controls | Settings → Desktop: service status, support details, tray behavior, shortcut repair and updates |

The application runs as the current Windows user, not as a Windows service. Closing to the tray normally keeps it running; Quit, Windows sign-out and shutdown stop the services. Different Windows accounts have separate workspaces. The encrypted database credential is bound to the Windows account/profile: do not migrate a database by copying `desktop.json` to another PC. Installer location changes do not move the private data root. Never delete or edit the live PostgreSQL data directory to fix an installation issue.

## Accounts and remote use

- First Admin setup takes place in the host desktop window using its private setup ticket. Subsequent accounts are Admin-created; there is no self-registration or display-name field.
- Roles are Admin and Viewer. Viewers can view pages and export operational Excel/PDF reports. Data changes, previews, backup downloads/restores, account administration and native desktop operations require Admin.
- Passwords are 8–128 characters. New/reset staff passwords require a change before business access. Password reset, role changes and account disable revoke sessions. Use the trusted host CLI only for authorized account recovery; see [Accounts and access](OPERATIONS.md#accounts-and-access).
- The default listener is loopback. Ethernet versus Wi-Fi does not enable remote access on its own. A configured proxy/tunnel and the host services must be running, with correct Host/Origin/proxy settings and application login. See [Cloudflare Tunnel](OPERATIONS.md#cloudflare-tunnel). This desktop pilot is not an unattended shared-server deployment.

## Current business contracts

| Area | Behavior that must be preserved |
| --- | --- |
| Baseline import | Dated worksheet stock and daily movements only. Ignore lower orders/status/manual fields. Initial ledger uses the reported aggregates; later imports reconcile differences through confirmed adjustments rather than replaying movements. |
| SAP import | Read bag/bulk sheets. Accept every Goods Issue Date later than Malaysia today, not just tomorrow. Revalidate at commit; midnight may require another preview. |
| Duplicate orders | DO + complete material identity. Keep saved quantities, dates, status, notes and accepted priority; queue business-field differences for review. Missing rows do not delete/cancel orders. |
| Product identity | Short FS labels are display only. Stock uses complete material identity, packaging, saved bag weight and exact Medication/FMR bucket. Bags are integers; bulk precision is 0.001 MT. |
| Automatic planning | Reviewable proposals using current stock, reservations, unfinished work, selected Issue Dates/orders, working calendar and capacities. PM preferences and balanced mode affect proposals; confirmation revalidates them atomically. |
| Production and collection | Start/Done use server time. Partial receipts increase stock once; final Done includes previously recorded output. Customer collections reduce stock separately. Done is not delivery. |
| Writes and retry | `/api/commands` requires revision and command ID. Retry an uncertain action using the same ID and identical content. A stale/expired draft must be reviewed or regenerated. |

## Do not confuse the backup formats

| Format | Contents / limitations |
| --- | --- |
| **V9 database portable JSON** | Business graph: planning/settings/catalog, source imports/orders/versions/reviews/manual notes, inventory/collection ledger, progress, retained baseline history, accepted batches, continuations and shift handover notes. Replaces the business workspace on restore. |
| **V2 planning AppState / offline export** | Planning state only. The embedded `planning` within V9 is also V2. It does not replace a complete business or database backup. |
| **V2 browser draft payload** | Unconfirmed planning and exact pending retry, stored locally under the historical key `millplan.planning-draft.v1`. Not included in portable/database backups. |
| **Full database dump** | Separate maintenance recovery: also preserves account hashes, security audit, migrations, receipts and recovery metadata. Live session rows are excluded by the maintained backup workflow. |

Portable restore accepts supported V1–V8 legacy files with missing-data warnings. It does not restore accounts/passwords. Old orders without acceptance records are not silently admitted into new automatic demand. The automatic scheduler writes V9 and recognizes validated managed V5–V9 copies for catch-up/retention. The prior recovery copy can use an earlier supported format; do not infer its format from the current download version.

Device-only table display preferences and account-scoped saved order filters are separate from business backups. Private planning drafts are cleared at sign-out; table layout preferences contain no business data and can remain on the device.

## Plant display and handover

Plant display is an authenticated read-only route. It uses actual running status rather than starting tasks from the planned clock, follows Malaysia today and polls every 15 seconds. Last connected time is the last successful workspace fetch, not the last business edit. Stale/failed connection keeps last known data with a warning; sign-out/session expiry still removes access. The browser needs a click to enter full screen.

Handover notes are relational business records with server-owned author/time and optional logical job/order references plus saved labels. Admin can create and mark handled; Viewer can read. All open items includes earlier dates, with paginated date/PM/status/search history. V9 portable restore includes notes; V1–V8 omit and clear them with a warning. Usernames remain snapshots on portable restore and are not account mappings.

## Before a change or recovery

1. Record the installed version, Windows account, private data location and reported service status. Collect sanitized support details; keep company records, credentials and logs private.
2. Make the appropriate protected backup. A portable copy is useful for business restore; use the documented full-dump procedure for complete database recovery or migration.
3. Prove restore in a separate database/data directory with unused ports. Compare records and retained settings. Do not test restore on the operating plant workspace.
4. Apply the approved change in a planned window. Check sign-in, service health, retained records, a representative read/export, and shortcuts after updates.
5. On failure, retain the error/request ID and affected draft. Follow [Troubleshooting](OPERATIONS.md#troubleshooting) and the documented recovery procedure; do not use an unrelated stock movement or database edit to compensate.

## Repository and verification

- Runtime and dependency truth: [`package.json`](../package.json) / lockfile. Developer Node.js is 24; installed desktops use their bundled runtime.
- API route and role boundaries: [`server/app.ts`](../server/app.ts); write validation: [`src/domain/commands.ts`](../src/domain/commands.ts); V9 reference-graph validation: [`server/sourceBackup.ts`](../server/sourceBackup.ts).
- Run maintained checks from [Testing](TESTING.md). Database suites require explicitly disposable databases; browser helpers reject production port 5434. Keep company Excel and private backups out of public fixtures.
- CI verifies domain/API/browser behavior, dependency audit, packaged Windows startup/persistence and installer upgrades/shortcuts. A release needs the matching installer, blockmap and `latest.yml` from one verified build. Documentation-only changes do not require another installer version.
- Target-PC endpoint policy, plant workflow fit, network/proxy deployment and representative-history performance still need acceptance in the company environment. Passing CI does not establish those results.

For daily staff use: [one-page Quick Start](QUICK_START.md) and [English User Manual](USER_MANUAL.md).
