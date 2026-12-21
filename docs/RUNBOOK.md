# Operations Runbook

## Common Operations

### Add a User

**Via admin UI:** Sign in as Founder/Co-Founder → Users → Invite User → enter email, name, role.

**Via D1 console:**

```bash
wrangler d1 execute mentorship-prod --command "INSERT INTO users (id, email, full_name, role, status, created_at, updated_at) VALUES ('usr_$(uuidgen)', 'user@example.com', 'Jane Doe', 'CANDIDATE', 'ACTIVE', datetime('now'), datetime('now'));" --env production
```

### Remove/Suspend a User

**Via admin UI:** Users → find user → Change Status → Suspended.

**Via D1:**

```bash
wrangler d1 execute mentorship-prod --command "UPDATE users SET status = 'SUSPENDED', updated_at = datetime('now') WHERE email = 'user@example.com';" --env production
```

This also revokes their sessions on next request (auth middleware checks status).

### Reset a User's Sessions

```bash
wrangler d1 execute mentorship-prod --command "UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = (SELECT id FROM users WHERE email = 'user@example.com');" --env production
```

### Rotate Secrets

```bash
# Generate a new secret
openssl rand -base64 32

# Set it in production
wrangler secret put SESSION_SECRET --env production
wrangler secret put OTP_PEPPER --env production
wrangler secret put RESEND_API_KEY --env production
```

After rotating `SESSION_SECRET`, all existing sessions become invalid — users must sign in again.

After rotating `OTP_PEPPER`, any in-flight OTP codes become invalid (they expire in 10 minutes anyway).

### View Logs

```bash
# Live tail production logs
wrangler tail --env production

# Filter errors only
wrangler tail --env production --format json | jq 'select(.level == "error")'
```

### Run a D1 Query

```bash
# Read query
wrangler d1 execute mentorship-prod --command "SELECT count(*) FROM bookings WHERE status = 'CONFIRMED';" --env production

# Check database size
wrangler d1 info mentorship-prod --env production
```

## Incident Response

### Free-Tier Limit Hit

**Symptoms:** 429 errors in logs, API returning "Too many requests", slow page loads.

**Diagnosis:**

```bash
wrangler d1 info mentorship-prod --env production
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
wrangler d1 time-travel info mentorship-prod --env production

# Restore to a specific point
wrangler d1 time-travel restore mentorship-prod --timestamp "2026-12-20T10:00:00Z" --env production
```

**Warning:** This overwrites the current database state. Take a snapshot first:

```bash
wrangler d1 export mentorship-prod --output backup-before-restore.sql --env production
```

### Emergency Rollback to GAS

If D1/Workers is down and you need the platform operational:

1. Re-enable the GAS web app deployment (see CUTOVER.md rollback section)
2. Update frontend env vars and redeploy:
   ```bash
   # In .env.production:
   VITE_API_MODE=gas
   VITE_GAS_WEB_APP_URL=https://script.google.com/macros/s/.../exec
   npm run build && npx wrangler pages deploy dist
   ```
3. Any data written to D1 since cutover needs manual reconciliation to the Sheet

### Email Delivery Failing

**Symptoms:** Users not receiving OTP codes or notifications.

**Diagnosis:**

```bash
wrangler d1 execute mentorship-prod --command "SELECT template, status, last_error, attempts FROM notifications ORDER BY created_at DESC LIMIT 10;" --env production
```

**Fixes:**

1. Check Resend dashboard for bounces/blocks: https://resend.com/emails
2. Verify `RESEND_API_KEY` is set: `wrangler secret list --env production`
3. Check daily limit (100 free): reduce notification frequency or upgrade Resend plan
4. Retry failed notifications via admin UI: Notifications → Retry
