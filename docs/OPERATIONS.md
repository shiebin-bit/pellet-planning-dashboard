# Operations and handoff

Reviewed for v0.5.15 on 4 December 2026. For a concise transfer checklist, see [maintainer handoff](HANDOFF.md); for daily use, see [Quick Start](QUICK_START.md).

## Windows desktop installation

Install the supplied **Millplan Setup** executable as the Windows user who will operate the dashboard. It includes Electron, the built interface/API and PostgreSQL 16. A company PC needs no separate database, Node.js or container software installation. First launch creates an empty database. Real company workbooks, credentials and existing records are never included in the installer.

Download the **Millplan Setup .exe** from the GitHub Release's **Assets** and open it. The setup wizard lets you choose the installation directory and whether to create a desktop shortcut; it also creates a Start menu shortcut. The wizard initially uses the existing installation folder on upgrades. `Millplan.exe` is placed in the selected program folder. This choice moves program files only; the database and private files remain in `%LOCALAPPDATA%\FFM\MillPlan`. Open Millplan from its shortcut. By default, closing the window keeps the application in the system tray; **Quit** closes the API and then PostgreSQL. The tray process must remain running for local browser or tunnel access. Startup refuses occupied ports rather than terminating unknown processes.

The application and database run as the current user, not a Windows service. They stop on logout/shutdown. Separate Windows accounts have separate workspaces and encrypted credentials. This is a local pilot installation, not an unattended shared server.

Starting with 0.4.2, Millplan uses Electron 45.3.4, ordinary application files rather than an ASAR archive, and a supervised API child process, following NDA Tracker's desktop deployment approach. PostgreSQL 16 is retained; this release does not migrate data to SQLite. These compatibility changes do not establish the cause of a previous company-PC startup failure; test the new installer on that PC when available.

## Desktop release updates

From 0.5.1, the integrated **Settings → Desktop → Check for updates** action checks the fixed public `shiebin-bit/pellet-planning-dashboard` GitHub release feed. Checking is read-only; downloads and installation require explicit confirmation. Installation checks the current Millplan Admin session, waits for backup work, and requires confirmed API and PostgreSQL shutdown. It does not run when the app simply quits. A network/update error must not prevent normal startup or use of the installed version.

Since 0.5.1, desktop controls live in **Settings → Desktop**; version 0.5.0 used the native Help menu. The sandboxed preload exposes fixed desktop operations only to the main application frame. Download, install, local preferences, backup, folder and quit actions revalidate the current Admin session in the desktop process. No database credential or generic filesystem/shell API is exposed. The local **Keep running in the system tray** preference defaults to enabled for existing configurations; when disabled, closing the window performs full service shutdown. Browser and remote sessions do not receive this desktop bridge.

Version 0.5.2 fixes install-directory normalization during upgrades: an updater-supplied existing directory must be used exactly, even when its folder name differs from the product name. Silent updates must not apply an unset wizard shortcut choice. Existing shortcut targets must remain valid; an intentionally missing desktop shortcut remains missing. **Settings → Desktop → Create desktop shortcut** is an explicit, Admin-only repair using the running executable and the Windows desktop folder. Previously affected installations can keep their current location; no move of the private PostgreSQL data is needed.

Publish the actual versioned NSIS installer, `latest.yml` and its `.exe.blockmap` together. Build these from the same reviewed commit and publish only after CI passes. The manifest's version and SHA-512 must match the uploaded EXE; do not hand-edit a checksum to fit a different build. Keep GitHub publishing credentials in the release environment, never in the installed app. The current Windows builds are unsigned: HTTPS, release-account control and the manifest checksum are the current distribution trust boundary; configure publisher verification when a signing certificate is introduced.

Release publishing starts when a maintainer pushes a matching version tag such as `v0.5.1`. The tag workflow waits for both verification and Windows packaging, downloads **Millplan-Windows-x64** from that same run, verifies the tag/version and installer SHA-512 against the manifest, and creates a draft with the installer, blockmap, `latest.yml` and SHA256 checksums before publishing it. Publishing credentials are scoped to the release job. Ordinary branch pushes do not publish. Maintainers can edit the generated release notes afterward. If publishing fails, use the successful run’s artifact to finish the draft manually; do not distribute an updater-enabled installer while its release is missing metadata or the matching EXE.

The updater-enabled version must be installed manually once on 0.4.x machines. Subsequent updates use the existing installation location and retain `%LOCALAPPDATA%\FFM\MillPlan`. Maintain a verified backup before upgrading, especially when a release contains a database migration. Migration 018 adds a separate manual-notes column without rewriting imported SAP fields. Portable V10 preserves these notes; older formats restore them as empty strings. Company endpoint policy, proxies or blocked GitHub download hosts may still require IT support or a manually downloaded installer.

## Data and configuration

All mutable files live under `%LOCALAPPDATA%\FFM\MillPlan`, outside the installation directory:

| Path | Contents |
| --- | --- |
| `config/desktop.json` | Desktop ports, exact allowed origins and Windows-encrypted database credential |
| `postgres/data/` | PostgreSQL cluster; do not edit, move or delete while running |
| `backups/automatic/` | Managed portable V10 snapshots |
| `backups/database/` | Full database dumps |
| `logs/` | Desktop and PostgreSQL startup/shutdown diagnostics |

Default HTTP is **127.0.0.1:8080** and PostgreSQL is **127.0.0.1:5434**, preserving DataGrip's port. Desktop configuration is separate from a developer checkout's `.env`. Stop Millplan before changing desktop configuration. Never paste the encrypted credential, connection URLs or logs containing company information into public issues.

For an isolated maintainer test only, `MILLPLAN_DESKTOP_DATA_DIR` can select a different absolute, non-root data directory. Configure unused HTTP/PostgreSQL ports in that directory's `config/desktop.json` before launch. This creates a separate workspace; it does not migrate or copy the normal workspace. Leave the variable unset for everyday operation.

`desktop.json` uses version 1 with `httpPort`, `postgresPort`, `allowedOrigins`, `closeToTrayExplained`, and `database` (`user`, `name`, `encryptedPassword`). Use `allowedOrigins` only for additional exact HTTP(S) origins. Changing the stored credential alone does not rotate PostgreSQL's role password. Do not copy another user's encrypted credentials to a different PC.

For standalone web/server deployment, use `.env.example` as the private `.env` template. `DATABASE_URL` selects an existing native PostgreSQL database; `HOST` and `PORT` select the API binding. `DIST_DIR` and `MIGRATIONS_DIR` can supply absolute packaged paths. `ALLOWED_ORIGINS` contains exact additional browser origins. `AUTOMATIC_BACKUP_ENABLED`, `AUTOMATIC_BACKUP_DIR`, `AUTOMATIC_BACKUP_INTERVAL_HOURS` and `AUTOMATIC_BACKUP_RETENTION_COUNT` control snapshots. Desktop supplies these paths itself and enables snapshots.

## Start, stop and update

Use the installed shortcut or tray menu for normal operation: open **Millplan** to start, close its window to keep it in the tray, and choose **Quit** to stop the application and PostgreSQL. No separate launch/stop scripts are required.

For desktop source development on a Windows build machine:

```powershell
npm ci
npm run desktop:dev
```

The development command prepares PostgreSQL and application assets before opening Electron. The former CMD launchers and duplicate PowerShell start/stop/setup wrappers have been removed. Retained tools and their callers are listed in [Maintainer scripts](../scripts/README.md). Direct `file:` HTML entry is blocked; use the authenticated application.

Before updating, save a full database dump and a workspace JSON. Quit Millplan, run the replacement installer, then reopen it. Updates replace program resources, not the private data directory. Normal uninstall preserves company data and backups; reinstall reuses the retained compatible cluster. Do not manually delete the data directory as an update or password-repair step.

PostgreSQL stays on major version 16. A future major upgrade requires a separate verified database migration. SQL migrations run transactionally under an advisory lock. An older application may not understand newer data; rollback requires the matching pre-update dump and compatible application version.

## Backups

Backup downloads, recovery and desktop tray backup/folder actions require a signed-in Admin. Scheduled snapshots and host-local maintenance commands run with the trusted Windows user's operating-system privileges.

**Portable workspace:** Settings → Backup & recovery → Download backup. V10 includes per-order stock choices, planning, settings, products, source orders/versions, import reviews, stock ledger, collection records, progress samples/resets, retained daily history, accepted SAP batches, continuation plans and shift handover notes. It omits database migration history, command receipts, revision metadata, recovery copies and browser-only drafts. Restoration previews and replaces the workspace rather than merging. V1–V9 remain readable with warnings about absent sections; old orders without acceptance metadata do not automatically enter the new-demand queue.

**Automatic snapshots:** the desktop API creates V10 JSON snapshots every 24 hours by default and retains 14 successful managed copies. The first enabled start queues a copy immediately. On later starts, a missed interval produces one catch-up copy. Settings displays success/failure and the next attempt. The process must be running; there are no backups while the PC is off. Existing validated V5–V10 snapshots remain discoverable. Writes use exclusive temporary files, sync and atomic rename before managed-file pruning. Manual files are not pruned. Failures retain earlier backups and retry after 15 minutes.

**Full PostgreSQL dump:** includes database tables, account password hashes, security audit, receipts, recovery metadata and migrations; live `auth_sessions` rows are excluded so restored copies cannot reuse sessions. Protect these dumps as credentials. Portable V10 snapshots contain business data only: they omit accounts, passwords, sessions and security audit, and their restore leaves authentication intact. Use the desktop database-backup action or this source-checkout helper:

```powershell
.\scripts\backup.ps1
# Optional new destination filename:
.\scripts\backup.ps1 -OutputPath 'E:\Protected backups\millplan-before-update.dump'
```

The helper requests the desktop backup operation and waits for its private status sidecar. It works with a running desktop process or starts the database temporarily for a backup. Existing output files are not intentionally overwritten. Keep protected copies outside this PC and verify restoration periodically. A PostgreSQL data directory is persistent storage, not a backup.

## Restore rehearsal and recovery

Never test restoration by replacing the active company workspace. Retain the current dump, then restore into a new isolated PostgreSQL 16 database using the bundled tools under the installed `resources/pgsql/bin` directory. Supply credentials privately through a password file or environment, never a public command line:

```powershell
createdb --host 127.0.0.1 --port 5434 --username millplan millplan_restore_test
pg_restore --host 127.0.0.1 --port 5434 --username millplan --dbname millplan_restore_test --no-owner --no-privileges --exit-on-error --single-transaction 'E:\Protected backups\millplan.dump'
```

Run a matching standalone API on a different loopback port against the restored database. Compare complete portable sections, workspace revision, migration versions and table contents/counts. Only after verification and a coordinated write freeze should a maintainer switch the active database. Retain the preceding recovery source. Do not direct mutation test suites at company data.

For the former container installation, the maintenance migration freezes old writes, creates a custom-format dump, restores into an isolated native cluster, compares all persisted rows and the portable workspace, and verifies a second dump/restore before removing the project's old containers/volume. Re-importing spreadsheets is not an equivalent migration: receipts, audits and historical progress must survive.

## Cloudflare Tunnel

The desktop app preserves the existing same-origin API, so a Windows `cloudflared` connector can continue routing to **HTTP 127.0.0.1:8080** while Millplan remains running. Set the route's **HTTP Host Header** to `127.0.0.1:8080`. Add the exact public HTTPS origin to `desktop.json`'s `allowedOrigins`, then restart Millplan. Preserve other routes and origins.

Keep HTTP and PostgreSQL bound to loopback; route only the web application. Complete first-Admin setup locally before exposing the route. Check public health and the signed-out login page, then test Admin and Viewer accounts over HTTPS. Exact-origin checks validate requests; server-side session and role checks authorize them. Cloudflare Access may add another access boundary. Preserve forwarded HTTPS information so remote cookies receive `Secure`; only the loopback proxy is trusted. Separate server deployment remains possible with the same API and native PostgreSQL.

## Accounts and access

Authentication migration 017 adds accounts, hashed sessions and a separate security audit without replacing business tables. On an existing installation, back up, quit, install the update, reopen the host desktop window and create the first Admin. The one-time random ticket is passed privately in the URL fragment, removed immediately by the page, expires after 15 minutes and is never exposed by an API or log. Restart the host app if setup expires. A remote first visitor cannot claim Admin. There is no shipped password or public registration.

Admin creates accounts at **Settings → Users & access**, shares temporary passwords privately and maintains at least one active Admin. Viewer can read operational pages and export Excel/PDF; all business writes, previews, settings and backup operations require Admin. Reset/disable/role changes revoke existing sessions. Password changes revoke all sessions and require a new sign-in. Cookies expire after 12 hours and are HttpOnly, SameSite=Strict, with Secure on HTTPS. Passwords use salted scrypt; sessions store only token hashes. Login failures are throttled in-process.

For a standalone server or emergency Admin recovery from a source checkout, set the intended private `DATABASE_URL` in `.env`, then run:

```powershell
npm run users:manage -- create-admin my.admin
# Only if all Admin access is lost:
npm run users:manage -- reset-admin my.admin
```

Type the password into the prompt; interactive input is hidden. Do not put passwords in command arguments, shell history, issues or chats. `create-admin` works only when no accounts exist. `reset-admin` is a host-local, OS-privileged recovery operation for an existing Admin, reactivates it and revokes its sessions. It has no HTTP endpoint. Packaged-desktop recovery needs a maintainer with the source tool and authorized database access; the installer has no public recovery button. Keep the desktop running while connecting privately to its database; do not publish its database credential.

Application roles do not restrict someone who controls the host Windows account, PostgreSQL credentials or private files. Protect host access and dump files separately. Portable business restore leaves accounts unchanged; full recovery restores account hashes but no live session rows. Rolling back to a pre-authentication version reopens anonymous API access: disconnect the tunnel before any such rollback.

## Building and verification

On Windows with Node.js 24, npm and Visual Studio C++ x64 redistributable files, run `npm ci`, then `npm run desktop:dist`. The vendor step downloads the pinned [EDB PostgreSQL ZIP](https://www.enterprisedb.com/download-postgresql-binaries), checks its official SHA-256, and retains runtime libraries/resources and notices. The [PostgreSQL Windows page](https://www.postgresql.org/download/windows/) describes this archive for application embedding. The build copies the required Microsoft CRT DLLs from the licensed Visual Studio Redist directory into PostgreSQL's executable folder following [Microsoft's application-local deployment guidance](https://learn.microsoft.com/en-us/cpp/windows/walkthrough-deploying-a-visual-cpp-application-to-an-application-local-folder?view=msvc-170). Builders can set `MILLPLAN_VC_RUNTIME_DIR` to that x64 `Microsoft.VC*.CRT` directory. Destination PCs do not need C++ Build Tools. Installers contain no company records and make no database download at first launch.

Local installers are unsigned unless signing credentials are configured. Test the installer on a clean Windows 10/11 x64 company PC before wider distribution, including standard-user first launch, update/reinstall persistence, printing, Excel import/export and shutdown. Existing-machine smoke checks cannot prove every corporate antivirus or application-control policy will permit it.

## Troubleshooting

If Millplan exits before its window opens, inspect `%LOCALAPPDATA%\FFM\MillPlan\logs\startup.log` first. The bootstrap records runtime versions, startup stages and required-file presence before loading the main application. If the private data directory cannot be created, look for `%TEMP%\millplan-startup.log`. Later failures are recorded in the private desktop/backend logs and `postgres.log`. Diagnostic logs redact connection credentials and first-Admin setup tokens, but can still contain local paths; share them privately with IT.

No bootstrap log can indicate failure before JavaScript entry, a blocked executable, or inability to write the diagnostic destination. An empty Chromium verbose log alone does not identify the failing component. Ask IT to correlate application-control/endpoint events with the exact launch time rather than disabling protection. A startup diagnostic build cannot capture every native crash.

| Symptom | Action |
| --- | --- |
| App not visible after closing | Open its tray menu or desktop shortcut |
| Port 8080/5434 occupied | Close the known competing service or choose unused desktop ports; do not kill unknown processes |
| Startup/database error | Read the private `logs/` files and confirm the same Windows account/data directory |
| Credential cannot be decrypted | Use the original Windows account or recover an approved backup into a new installation; do not delete the cluster |
| Save cannot be confirmed | Keep the form; restore connectivity and retry the original request |
| Version conflict | Review the retained draft against the latest workspace and regenerate if required |
| Missing former browser draft | Drafts are profile/origin-local; reopen the original browser to recover them |
| Remote address unavailable | Host, Millplan tray process and tunnel must all run; check exact allowed origin and Host Header |
| Backup failure | Check private destination permissions/free space and Settings status; preserve earlier backups |

Before company-wide/cloud adoption, agree ownership of backups, credentials, access controls and operating hours. Account roles do not add direct SAP synchronization, multiple tenants or host operating-system isolation.
