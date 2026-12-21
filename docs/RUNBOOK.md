# Operations Runbook

> **Production is not deployed yet** (it needs the owner's explicit approval); the live system is staging, behind `https://mentorship-platform-gilt.vercel.app`. Until then, run these with `--env staging` and `mentorship-staging`.

Commands below target **production** (the top-level config in `wrangler.toml`, database `mentorship-prod`). For staging add `--env staging` and use `mentorship-staging`; the staging Worker is `https://mentorship-api-staging.adepurahul04.workers.dev`. `wrangler d1 execute` defaults to the local database, so remote commands need `--remote`.

## Common Operations

### Add a User

**Via admin UI:** Sign in as Founder/Co-Founder → Users → Invite User → enter email, name, role.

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

D1 automatically keeps 30 days of history (free tier).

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
