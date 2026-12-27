# Operations Runbook

> **Production is deployed but not serving** (since 2026-12-26): Worker `mentorship-platform-api`, database `mentorship-prod` (empty). The site `https://mentorship-platform-gilt.vercel.app` still uses staging. Production commands use the top-level config (no `--env`); use `--env staging` for staging.

Commands below target **production** (the top-level config in `wrangler.toml`, database `mentorship-prod`). For staging add `--env staging` and use `mentorship-staging`; the staging Worker is `https://mentorship-api-staging.adepurahul04.workers.dev`. `wrangler d1 execute` defaults to the local database, so remote commands need `--remote`.

## Common Operations

### Add a User

**Via admin UI:** Sign in as Founder/Co-Founder → Users → Invite user → enter email, name, role.

**Via D1 console:**

```bash
npx wrangler d1 execute mentorship-prod --command "INSERT INTO users (id, email, full_name, role, status, created_at, updated_at) VALUES ('usr_$(uuidgen)', 'user@example.com', 'Jane Doe', 'CANDIDATE', 'ACTIVE', datetime('now'), datetime('now'));" --remote
```

### Remove/Suspend a User

**Via admin UI:** Users → find user → Change Status → Suspended.

**Via D1:**

```bash
npx wrangler d1 execute mentorship-prod --command "UPDATE users SET status = 'SUSPENDED', updated_at = datetime('now') WHERE email = 'user@example.com';" --remote
```

This also revokes their sessions on next request (auth middleware checks status).

### Reset a User's Sessions

```bash
npx wrangler d1 execute mentorship-prod --command "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = (SELECT id FROM users WHERE email = 'user@example.com');" --remote
```

### Rotate Secrets

```bash
# Pipe values in so they are never printed (add --env staging for staging)
openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET
openssl rand -hex 16 | npx wrangler secret put OTP_PEPPER
printf '%s' "$RESEND_API_KEY" | npx wrangler secret put RESEND_API_KEY
```

After rotating `SESSION_SECRET`, all existing sessions become invalid — users must sign in again.

After rotating `OTP_PEPPER`, any in-flight OTP codes become invalid (they expire in 10 minutes anyway).

### View Logs

```bash
# Live tail production logs
npx wrangler tail

# Filter errors only
npx wrangler tail --format json | jq 'select(.level == "error")'
```

### Run a D1 Query

```bash
# Read query
npx wrangler d1 execute mentorship-prod --command "SELECT count(*) FROM bookings WHERE status = 'CONFIRMED';" --remote

# Check database size
npx wrangler d1 info mentorship-prod
```

### Audit log and data retention

**Why the audit log exists.** It answers "who changed what, and when" for disputes (a cancelled booking, a changed score), for security (a role change, a suspension, a sign-in from an account that should be idle) and for undoing mistakes. Entries are sanitized: tokens, codes and secrets are stored as `[REDACTED]`.

**Importance levels** (column `audit_logs.severity`, migration 0010). Set automatically from the action; the one mapping is `shared/audit-severity.ts`:

| Level    | What                                           | Examples                                                                                                                                                                      |
| -------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Critical | Changes who can do what, or what everyone sees | role changes, suspend/reactivate, email/name changes, invite revoked, ownership transfer, founder bootstrap, settings, report exports, email requeue, slot generation/updates |
| High     | Records people depend on day to day            | bookings (create, cancel, reschedule, manual, switches), waitlist, attendance, evaluations, profile edits, invites, demos, change requests                                    |
| Medium   | Routine activity                               | sign-in (code or Google), sign-out, automatic time-zone updates, `retention.cleanup`                                                                                          |

Filter them in Tech Ops → Audit trail (chips per level, action, record, dates) or `GET /api/users/audit?severity=CRITICAL,HIGH&action=users.&from=2026-12-01&to=2026-12-31` (docs/API_CONTRACT.md). New actions must be added to `shared/audit-severity.ts` (a test fails otherwise; unknown actions default to High). If you change a level, existing rows keep their old level unless you add a migration with an `UPDATE`.

**Daily cleanup** (`api/src/services/retention.ts`). The 5-minute cron runs it once per UTC day, on the first tick at or after 03:00 UTC (08:30 IST); the day is claimed in `system_settings` key `retentionLastRunAt`, so overlapping runs cannot both clean up and a missed tick is caught up later the same day.

| Data                              | Deleted when                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Sessions                          | expired or revoked more than 30 days ago                                                               |
| Sign-in codes (`auth_challenges`) | expired or used more than 7 days ago                                                                   |
| Emails (`notifications`)          | status SENT (delivered or skipped) and more than 90 days old; FAILED, DEAD_LETTER and PENDING are kept |
| Audit log                         | older than 2 years (730 days), every level                                                             |

Users, bookings, evaluations, profiles, slots and settings are never deleted. Deletes run in batches of 500 rows, at most 10 batches per table per day (≤ 5,000 rows a table), well inside the D1 free tier and the Worker CPU limit; anything left waits for the next day (`capped` in the log). Each run logs one line, for example:

```json
{
  "event": "retention_cron",
  "sessions": 12,
  "otpCodes": 40,
  "notifications": 230,
  "auditLogs": 0,
  "total": 282,
  "batches": 5,
  "capped": [],
  "ms": 38
}
```

and, only when it deleted something, writes one Medium `retention.cleanup` audit entry. To change a period or the batch limits, edit `RETENTION` / `RETENTION_BATCH_SIZE` / `RETENTION_MAX_BATCHES` in `api/src/services/retention.ts` (and this table), then deploy. To run it now: locally `curl "http://localhost:8787/__scheduled?cron=0+3+*+*+*"` with `wrangler dev --test-scheduled`; remotely, delete the claim so the next tick runs it: `DELETE FROM system_settings WHERE key = 'retentionLastRunAt';`.

### Access requests

People who are not on the platform can ask for access after proving their email ([ACCESS_REQUESTS.md](ACCESS_REQUESTS.md)). Review them in the admin portal → **Access requests** (Founders and Co-Founders get an email digest at most once an hour while requests wait). Approving creates an INVITED account and emails the person; denying sends a polite email (your note only if you tick "include").

- **Someone says they never got the code:** codes go only to addresses without an account; members get a "you already have an account" email instead, suspended accounts get nothing. Check `notifications` is not the issue (codes are sent directly): `npx wrangler tail --env staging` and look for `access_request_code` lines (they carry an `emailTag`, never the address).
- **"Not accepting requests right now":** 200 requests are pending. Review or deny some; the limit is `MAX_PENDING_REQUESTS` in `shared/access-requests.ts`.
- **Let a denied person ask again before 30 days:** `npx wrangler d1 execute mentorship-staging --env staging --remote --command "UPDATE access_requests SET status = 'WITHDRAWN', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE email = 'person@example.com' AND status = 'DENIED';"`
- **Spam wave:** deny in bulk (select rows → Deny selected), then consider turning on Turnstile (ACCESS_REQUESTS.md "Turning on Cloudflare Turnstile").
- **Retention:** the daily cleanup marks PENDING requests older than 30 days EXPIRED and deletes decided ones after 180 days and anti-abuse counters after 2 days; the `retention_cron` log line has an `accessRequests` object with the counts.

### Merge duplicate accounts

One person with two accounts: the Founder merges them in the admin portal → **Users and access** → **Merge accounts** (step-by-step guide, rules and limits: [ACCOUNT_MERGE.md](ACCOUNT_MERGE.md)). The duplicate's bookings, scorecards, profile and other records move to the kept account in one atomic step; clashing bookings are cancelled by rule; the duplicate is suspended with a tombstone email and its old address becomes a sign-in alias of the kept account. Every merge writes two CRITICAL `users.merge` audit entries and a row in `account_merges`.

- **"The accounts have different roles":** change one account's role first (Users → role dropdown), then merge.
- **"Changed since you previewed":** someone signed in or edited one of the accounts; review the refreshed preview and confirm again.
- **List recent merges:** `npx wrangler d1 execute mentorship-staging --env staging --remote --command "SELECT created_at, keep_id, remove_id, removed_email FROM account_merges ORDER BY created_at DESC LIMIT 20;"`
- **Sign-in addresses of an account:** `SELECT email FROM user_email_aliases WHERE user_id = '<id>';`
- **Give an alias address to someone else:** `DELETE FROM user_email_aliases WHERE email = 'old@example.com';` (the kept account then stops accepting it), then invite the address normally.
- **Undo a merge by mistake:** there is no button; follow the manual recovery steps in [ACCOUNT_MERGE.md](ACCOUNT_MERGE.md#why-there-is-no-undo-and-manual-recovery) after taking a backup.

## Incident Response

### Free-Tier Limit Hit

**Symptoms:** 429 errors in logs, API returning "Too many requests", slow page loads.

**Diagnosis:**

```bash
npx wrangler d1 info mentorship-prod
# Check rows read/written counts
```

**Fix:**

1. If approaching D1 limits (5M reads/month): optimize queries, add caching, or upgrade to Workers Paid ($5/mo).
2. If Workers request limit (100K/month): reduce polling frequency in frontend, add client-side caching.
3. **Upgrade path:** `wrangler` → Cloudflare Dashboard → Workers & Pages → Plans → Workers Paid ($5/month).

### Restore from Backup (D1 Time Travel)

D1 automatically keeps a point-in-time history: the last 7 days on the Workers Free plan, 30 days on Workers Paid. For anything older, restore a weekly R2 backup (next section).

```bash
# List available restore points
npx wrangler d1 time-travel info mentorship-prod

# Restore to a specific point
npx wrangler d1 time-travel restore mentorship-prod --timestamp "2026-12-20T10:00:00Z"
```

**Warning:** This overwrites the current database state. Take a snapshot first:

```bash
npx wrangler d1 export mentorship-prod --output backup-before-restore.sql --remote
```

### Weekly database backups (R2)

Every Sunday from 04:00 UTC the cron backs the database up to the private R2 bucket `BACKUPS` (`mentorship-backups-<env>`), keeping the last 12. Full guide: [BACKUPS.md](BACKUPS.md).

- **Check:** Tech Ops → **Backups** shows each backup (Complete/Incomplete, size, rows) and the current or last run. Failures email every active Founder at most once a day and write an `ops.backup` audit entry.
- **Run one now:** Tech Ops → Backups → **Run backup now** (Founder; once per 10 minutes). Locally: `curl "http://localhost:8787/__scheduled?cron=0+4+*+*+0"` with `wrangler dev --test-scheduled`.
- **Restore:** `node scripts/restore-backup.mjs --bucket mentorship-backups-<env> --env <env> --id <backup id>` writes a verified SQL file; apply it with `wrangler d1 execute <fresh db> --remote --file <file>` to a **fresh** database migrated to the backup's schema version (step by step: [BACKUPS.md](BACKUPS.md#from-a-weekly-backup-step-by-step)).
- **"Backups are not configured":** the environment has no bucket bound. Create it (`npx wrangler r2 bucket create mentorship-backups-<env>`) and deploy.
- **Stuck "in progress":** each cron tick continues it; a step that keeps failing marks it FAILED after 3 errors (or 6 attempts that never saved). To abandon it by hand: `DELETE FROM system_settings WHERE key = 'backupState';` (its partial folder is removed after the next complete backup).
- **Test a restore every quarter** (BACKUPS.md, "Test a restore every quarter").
- **Encryption key** (`BACKUP_ENCRYPTION_KEY`, optional): keep a copy outside Cloudflare; without it encrypted backups cannot be read.

### Emergency Rollback to the Legacy Google Sheets Backend

The Apps Script backend is no longer on `main`. If D1/Workers is down and the platform must keep running, follow the rollback section in [CUTOVER.md](CUTOVER.md): run the **Deploy to GitHub Pages (Legacy GAS)** workflow from the `sheets-rollback` tag. Data written to D1 since cutover must be reconciled to the Sheet by hand.

### Email Delivery Failing

**Symptoms:** Users not receiving OTP codes or notifications.

**Diagnosis:**

```bash
npx wrangler d1 execute mentorship-prod --command "SELECT template, status, last_error, attempts FROM notifications ORDER BY created_at DESC LIMIT 10;" --remote
```

**Fixes:**

1. Check Resend dashboard for bounces/blocks: https://resend.com/emails
2. Verify `RESEND_API_KEY` is set: `npx wrangler secret list`
3. Check that `mail.arvostra.com` is still **Verified** in Resend → Domains (DKIM/SPF/MX records in Cloudflare DNS). If it is not verified, Resend rejects every send from it. The sender is `EMAIL_FROM` in `wrangler.toml`.
4. Queued emails go out on the `*/5 * * * *` cron; press **Deliver now** under Tech Ops → Notifications to send immediately.
5. Check daily limit (100 free): reduce notification frequency or upgrade Resend plan
6. Retry failed notifications via admin UI: Notifications → Retry
