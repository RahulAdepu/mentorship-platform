# Database backups

The platform's database (Cloudflare D1) is copied to a private Cloudflare R2 bucket **once a week**, automatically, and
can be restored with a tested script. This page covers what is backed up, where, for how long, how to run one now, and
how to restore step by step.

Two layers protect the data:

| Layer                           | What it covers                                                        | Use it for                                                   |
| ------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------ |
| **D1 Time Travel** (built in)   | Any minute of the last **7 days** (Workers Free) or 30 days (Paid)    | Recent mistakes: a bad migration, a wrong `UPDATE`/`DELETE`  |
| **Weekly R2 backup** (this doc) | The last **12** Sundays (about 3 months), independent of the database | Older problems, a deleted database, a copy outside D1 itself |

Try Time Travel first for anything that happened in the last few days (see [Time Travel](#time-travel-first-choice-for-recent-mistakes)).

## What, when, where

- **What:** every application table (found from `sqlite_master`; SQLite, Cloudflare and `d1_migrations` internals are
  skipped). The list of applied migrations is recorded in the manifest. This includes personal data (names, emails,
  phone numbers, interview feedback), so the bucket must stay private: never enable public access or a public
  `r2.dev` URL on it.
- **When:** every **Sunday from 04:00 UTC (09:30 IST)**. The 5-minute cron (`api/src/scheduled.ts`) claims the week in
  `system_settings` (`backupWeeklyLastRunAt`, one conditional write, like the daily retention job), so overlapping cron
  runs cannot start two backups. A missed 04:00 tick is caught up by the next tick that Sunday.
- **Where:** the R2 bucket bound as `BACKUPS` in `wrangler.toml`, one per environment:

  | Environment | Bucket                       | Folder                 |
  | ----------- | ---------------------------- | ---------------------- |
  | dev         | `mentorship-backups-dev`     | `backups/development/` |
  | staging     | `mentorship-backups-staging` | `backups/staging/`     |
  | production  | `mentorship-backups-prod`    | `backups/production/`  |

- **Layout** of one backup, `backups/<env>/<YYYY-MM-DD>T<HHmm>Z/` (UTC start time; a second backup in the same minute
  gets seconds too):
  - `<table>.<NNNN>.ndjson.gz` (or `.ndjson.gz.enc` when encrypted): up to 500 rows per file, one JSON array per line
    with the values in the manifest's column order, gzip-compressed.
  - `manifest.json`, written **last**: format version, environment, trigger (`scheduled`/`manual`), start and finish
    time, who started it, app version, schema version (last migration name) and the migration list, every table with
    its columns, foreign keys, row count and files (name, rows, bytes, **sha256**), the triggers' SQL, totals, and the
    encryption details if any. A folder without a manifest is incomplete and is never restored.

### How a run works (and why it is split into steps)

The Workers Free plan allows 10 ms of CPU per invocation, cron or HTTP. So a backup is done in bounded **steps**: each
step reads at most 3,000 rows (and writes at most 24 files) and saves its progress in `system_settings` (`backupState`); the next cron
tick (5 minutes later) continues. Today's database (about 30 users; a few MB even after years) finishes in one or two
steps. A very large database still finishes, just over more ticks: about 36,000 rows an hour.

- **No double runs:** starting a run and every step are compare-and-swap writes of `backupState`, and a step holds a
  5-minute lease while it works. Two overlapping invocations never write the same backup twice, and a second backup
  cannot start while one is running.
- **Crash-safe:** files are named by table and index, so a step that dies is simply redone after its lease expires
  (same names, overwritten). A step that keeps dying (6 attempts) or keeps failing (3 errors) marks the run FAILED.
- **Consistent enough to restore:** tables are read children-first (reverse foreign-key order). Parents are never
  deleted while referenced, so every child row in a backup finds its parent even if the app keeps writing between
  steps. A backup is not a single point-in-time snapshot across tables if it spans several steps; rows written during
  the run may or may not be in it. Slot counters are recomputed on restore, so they are always right.

### Retention

After a backup **succeeds** (its manifest is written), older backups are pruned: the newest **12** complete backups are
kept, and incomplete folders older than the new backup (failed or abandoned runs) are removed. If the new backup
**fails, nothing is deleted.** Change the number in `shared/backups.ts` (`BACKUP_RETENTION_COUNT`) and in the privacy
policy (`src/features/legal/documents.tsx`, "How long we keep it").

### Logs, audit and alerts

- Structured log lines (Workers Logs / `wrangler tail`): `backup_started`, `backup_step`, `backup_done` (rows, files,
  bytes, pruned folders), `backup_failed`, `backup_skipped` (no bucket), `backup_start_failed`.
- Audit trail (Tech Ops → Audit trail, or Users → Identity audit filters): `ops.backup` (MEDIUM, written by the system
  when a run finishes or fails) and `ops.backupManual` (CRITICAL, a founder started one by hand). See
  `shared/audit-severity.ts`.
- **On failure** every active Founder gets an email ("Database backup failed") through the normal notification queue,
  **at most once a day** however many runs fail (the queue's `event_key` is `ops.backup_failed|<day>|<email>`).

## Encryption

- **At rest:** R2 encrypts all objects at rest by default. This is always on.
- **Optional application-level encryption:** set the Worker secret `BACKUP_ENCRYPTION_KEY` to base64 of 32 random bytes
  and every backup file is also encrypted with **AES-256-GCM** (12-byte random IV per file, the file name as additional
  authenticated data so files cannot be swapped). The manifest stays readable and records the algorithm and a key
  **fingerprint** (first 16 hex characters of the key's SHA-256), never the key. A malformed key fails the backup (and
  emails founders); it never falls back to writing plaintext.

  ```bash
  # Generate a key (32 random bytes, base64)
  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
  # Store it as a secret (it is never printed back); repeat per environment
  npx wrangler secret put BACKUP_ENCRYPTION_KEY --env staging
  npx wrangler secret put BACKUP_ENCRYPTION_KEY            # production
  ```

- **Key handling:** keep a copy of the key **outside Cloudflare** (for example in a password manager, plus a sealed
  offline copy). Cloudflare secrets cannot be read back, and **if the key is lost, the backups made with it cannot be
  read by anyone.** Changing the key affects only new backups; keep old keys until the backups made with them have aged
  out (12 weeks). Do not change it while a backup is running (that run fails and is retried next week, or run it again
  by hand).

## Run a backup now

Tech Ops → **Backups** → **Run backup now** (Founder only; co-founders see the list). It asks for confirmation, then
backs up this environment's database. A small database finishes in the request; a larger one continues on the cron
and the tab refreshes itself. One manual backup per 10 minutes, and never while another is running (both checked in the
database, so they hold across Worker instances). The same through the API:

- `GET /api/ops/backups` (`ops.backups_view`: Founder, Co-Founder): `{ configured, environment, schedule,
retentionCount, encryption, current, backups[] }`. `current` is the running or last run (status, progress, error);
  each backup has id, status (`COMPLETE`/`INCOMPLETE`), start/finish, trigger, size, files, rows per table, encrypted,
  schema version. No data is returned.
- `POST /api/ops/backups` (`ops.backups_run`: Founder): `201 { id, status, finished }`; `429 RATE_LIMITED` within 10
  minutes of the previous start; `409 CONFLICT` while one runs or when no bucket is bound; `502 INTEGRATION_FAILED` for
  a malformed encryption key.

If no bucket is bound the tab says **Backups are not configured**, the cron logs `backup_skipped` once a week, and
nothing else changes.

## Restore

### Time Travel (first choice for recent mistakes)

D1 keeps a point-in-time history: any minute of the **last 7 days on the Workers Free plan, 30 days on Workers Paid**
(Cloudflare D1 docs, "Time Travel and backups"). It restores the database in place.

```bash
npx wrangler d1 time-travel info mentorship-staging --env staging          # current bookmark
npx wrangler d1 time-travel restore mentorship-staging --env staging --timestamp "2026-12-20T10:00:00Z"
```

Production: same without `--env` (`mentorship-prod`), only with the owner's approval. A restore overwrites the current
state; export first (`npx wrangler d1 export <db> --remote --output before-restore.sql`).

### From a weekly backup, step by step

The restore is done on **your computer** with `scripts/restore-backup.mjs` (Node 22+, no extra packages). It downloads
the backup, verifies it, decrypts it if needed and writes a SQL file. It never touches a database itself.

1. **Pick the backup.** Tech Ops → Backups lists them; the id is the folder name, e.g. `2026-12-27T0400Z`. Only
   **Complete** ones can be restored.
2. **Create a fresh database** and bring it to the backup's schema version (the list shows it, e.g.
   `0012_account_merge`). Restore into a new database, not over the live one:

   ```bash
   npx wrangler d1 create mentorship-restore
   # Add it to wrangler.toml temporarily (e.g. a [[env.restore.d1_databases]] block with binding DB and
   # migrations_dir = "migrations"), then:
   npx wrangler d1 migrations apply mentorship-restore --env restore --remote
   ```

   If the code has newer migrations than the backup, check out the commit where the last migration is the backup's
   schema version (or apply migrations only up to it), restore, then apply the newer migrations.

3. **Generate the SQL** (downloads into `./backup-<id>/` with `wrangler r2 object get --remote`):

   ```bash
   # encrypted backups: put the key in a file outside the repo, or set BACKUP_ENCRYPTION_KEY in the shell
   node scripts/restore-backup.mjs --bucket mentorship-backups-staging --env staging --id 2026-12-27T0400Z \
     --key-file ~/backup-key.txt --out restore.sql
   # or from a folder you already downloaded (e.g. from the dashboard)
   node scripts/restore-backup.mjs --dir ./backup-2026-12-27T0400Z --out restore.sql
   ```

   It checks the manifest format, every file's **sha256**, the key fingerprint (wrong key: clear error), decryption,
   and that every file and table has the row count the manifest says. Any mismatch stops it.

4. **Apply it:** `npx wrangler d1 execute mentorship-restore --env restore --remote --file restore.sql`

   The SQL first checks the target (a failing `CHECK` stops it before any data is written):
   - the target's `d1_migrations` has exactly the backup's migrations, ending with its schema version;
   - every table except `system_settings` is **empty** (`--force` skips only this check, for a target you emptied
     yourself; `system_settings` rows are replaced).

   Then it inserts parents before children (and, inside `users` and `bookings`, a referenced row before the rows that
   point at it), with `PRAGMA defer_foreign_keys = ON` as a second safety net. **Slot counters:** slots are inserted
   with `booked_count = 0` and the existing triggers count the bookings as they are inserted; then each slot's `status`
   and `updated_at` are set back to the backed-up values. `trg_bookings_active_limit` (which compares with today's
   date and setting) is dropped during the insert and recreated from the manifest's own SQL. The backup's progress row
   (`backupState`) is not restored. At the end it checks every table's row count and that every slot's counter equals
   its seat-holding bookings, then drops its `_restore_guard` table. If a check fails, the guard table stays and the
   error names the check.

5. **Check and switch:** compare a few counts with the Backups tab, sign in against it (e.g. point a dev Worker at it),
   then either point the environment's `database_id` at the restored database and deploy, or copy back only what you
   need. Note that restored `PENDING` notifications will be sent by the cron of whatever Worker uses that database.
6. **Clean up:** delete `restore.sql` and `backup-<id>/` (personal data), and remove the temporary config entry.

### Test a restore every quarter

Backups that were never restored are a hope, not a plan. Every 3 months (first Sunday of Jan/Apr/Jul/Oct):

1. Run steps 2–4 above with the latest staging backup into a scratch database.
2. Compare row counts with the manifest (the script prints them) and spot-check a booking, a scorecard and a user.
3. Delete the scratch database (`npx wrangler d1 delete mentorship-restore`) and the local files.
4. Note the date and result in the RUNBOOK change log or a change request.

The automated tests already do this on every run (`api/src/services/backup-restore.test.ts`): a populated database
(merged accounts, aliases, a reschedule chain, a full slot, a candidate over today's booking limit, quotes, newlines and
Unicode) is backed up to an in-memory R2, read back with the restore library, applied to a fresh migrated database, and
compared table by table and counter by counter; it also checks the empty-target and schema guards, encryption, a wrong
key and a damaged file.

## Cost

Within the Cloudflare free tier. R2's free tier is 10 GB-month of Standard storage, 1 million Class A operations
(writes, lists) and 10 million Class B operations (reads) a month; deletes are free (Cloudflare R2 pricing page,
December 2026). Twelve backups of a few MB each, about 25 writes a week and a few reads when someone opens the tab are
a tiny fraction of that. D1 reads for a backup are the size of the database once a week.

**R2 must be enabled on the Cloudflare account** before the buckets can be created. Enabling it may require adding a
payment method even for free-tier use; the owner should check **Dashboard → R2** for the account.

## Setup checklist (per environment)

> **Current status (2026-12-26):** R2 is not yet enabled on the account, so the `BACKUPS` bindings for staging and production are commented out in `wrangler.toml` and backups are skipped there (the Backups tab shows "Backups not configured"). After step 2, uncomment those two blocks and deploy.

1. Enable R2 on the account (dashboard), if not yet.
2. Create the bucket **before deploying** (a deploy fails if a bound bucket does not exist):
   `npx wrangler r2 bucket create mentorship-backups-staging` (and `-prod`, `-dev`). Leave public access off.
3. Optional: `npx wrangler secret put BACKUP_ENCRYPTION_KEY --env staging` and store the key safely (above).
4. Deploy. In Tech Ops → Backups press **Run backup now** once and check it shows **Complete**.

## Code map

| What                                  | Where                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup job, schedule, retention, list | `api/src/services/backup.ts`                                                                                                                                        |
| Cron hook                             | `api/src/scheduled.ts`                                                                                                                                              |
| API                                   | `api/src/routes/backups.ts` (mounted at `/api/ops/backups`)                                                                                                         |
| Shared types and constants            | `shared/backups.ts`                                                                                                                                                 |
| Tech Ops tab                          | `src/features/ops/BackupsPanel.tsx`, `src/hooks/useBackups.ts`                                                                                                      |
| Restore script and library            | `scripts/restore-backup.mjs`, `scripts/backup-restore-lib.mjs`                                                                                                      |
| Tests                                 | `api/src/services/backup*.test.ts`, `api/src/routes/backups.test.ts`, `tests/unit/backups-panel.test.tsx`, `api-e2e/backups.e2e.test.ts`, `e2e/full/07-ops.spec.ts` |
