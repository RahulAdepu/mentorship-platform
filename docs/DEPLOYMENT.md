# Deployment Guide

The frontend is a static Vite build on Vercel; the API is a Cloudflare Worker with a D1 database. Vercel rewrites `/api/*`, `/auth/*` and `/health` to the Worker (see `vercel.json`), so the app is served from one origin.

| Piece    | Where                                                              | How it deploys                                                         |
| -------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Frontend | `https://mentorship-platform-gilt.vercel.app`                      | Vercel's GitHub integration (`vercel.json`: `npm ci`, `npm run build`) |
| API      | Staging: `https://mentorship-api-staging.adepurahul04.workers.dev` | `.github/workflows/deploy-staging.yml` on every push to `main`         |
| API      | Production Worker `mentorship-platform-api`                        | `.github/workflows/deploy-production.yml` (manual, type `DEPLOY`)      |
| Database | D1 `mentorship-staging` / `mentorship-prod`                        | Migrations applied by the same workflows before `wrangler deploy`      |

> `vercel.json` currently rewrites to the **staging** Worker, and the Vercel site is the only frontend. Production (Worker `mentorship-platform-api`, database `mentorship-prod`) is **not deployed yet** and needs the owner's explicit approval; then point the rewrites at the production Worker.

**Why same-origin:** the session is an HttpOnly `SameSite=Lax` cookie. If the browser called the `workers.dev` host directly, the cookie would be cross-site and not sent on API calls. Through the rewrites the browser only ever talks to the Vercel origin, and the Worker's CSRF check accepts mutations only with `Origin: https://mentorship-platform-gilt.vercel.app` (`CORS_ORIGIN`).

Tooling needs Node.js 22+ (the workflows use Node 22).

## 1. API (Cloudflare Worker + D1)

Secrets are set per environment with `wrangler secret put` (never in `wrangler.toml` or the frontend). Pipe the value in so it never shows up in arguments, terminal output or logs:

```bash
# staging (no --env flag means production: the top-level config is production)
openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET --env staging
openssl rand -hex 16 | npx wrangler secret put OTP_PEPPER --env staging
printf '%s' "$FOUNDER_EMAIL" | npx wrangler secret put FOUNDER_EMAIL --env staging
printf '%s' "$RESEND_API_KEY" | npx wrangler secret put RESEND_API_KEY --env staging
printf '%s' "$GOOGLE_CLIENT_ID" | npx wrangler secret put GOOGLE_CLIENT_ID --env staging
printf '%s' "$GOOGLE_CLIENT_SECRET" | npx wrangler secret put GOOGLE_CLIENT_SECRET --env staging
npx wrangler secret list --env staging   # names only
```

Plain variables (`APP_ENV`, `CORS_ORIGIN`, `APP_URL`, `EMAIL_FROM`) and the cron trigger (`*/5 * * * *`, repeated per environment because triggers are not inherited) live in `wrangler.toml`.

**Email:** Resend, sender `Mentorship Platform <noreply@mail.arvostra.com>` (`EMAIL_FROM`). The `mail.arvostra.com` domain is verified in Resend; its DKIM, SPF and MX records are in Cloudflare DNS. If the domain is not verified, Resend rejects every send from it. `EMAIL_API_URL` (the local test inbox, `e2e/full/mail-sink.mjs`) is honoured only when `APP_ENV` is `development` or `test`; staging and production always send through Resend.

Manual deploy (what the workflows run):

```bash
# staging
npx wrangler d1 migrations apply mentorship-staging --env staging --remote
npx wrangler deploy --env staging

# production
npx wrangler d1 migrations apply mentorship-prod --remote
npx wrangler deploy
```

GitHub secrets used by the workflows: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.

## 2. Frontend (Vercel)

Vercel builds from the repo with `vercel.json`. Set these **public** environment variables in the Vercel project:

- `VITE_API_MODE=d1`
- `VITE_API_URL` — leave it **unset** (same-origin via the rewrites). Only an absolute `http(s)` URL would be used, which breaks the session cookie; any other value is ignored with a console warning and the app falls back to same-origin.
- `VITE_APP_ENV=production` (optional label)

## 3. Smoke Checks After Deployment

Quick HTTP checks through the Vercel origin:

```bash
B=https://mentorship-platform-gilt.vercel.app
curl -s -o /dev/null -w "%{http_code}\n" "$B/health"          # 200
curl -s -o /dev/null -w "%{http_code}\n" "$B/api/settings"    # 401 without a session
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$B/auth/request-otp" -H "Origin: $B" \
  -H "Content-Type: application/json" --data '{bad'           # 400 malformed JSON
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$B/auth/request-otp" -H "Origin: https://evil.example" \
  -H "Content-Type: application/json" --data '{"email":"nobody@example.com"}'   # 403 foreign Origin
```

Then a manual pass with real inboxes you control:

1. `GET /health` on the frontend origin returns `ok: true` with `data.mode` = `"d1"` and `data.status` = `"ok"`.
2. Sign in as the Founder. The code should arrive by email, and the yellow "Local Dev Adapter" banner should not appear.
3. Invite one interviewer and one candidate, and sign in as each.
4. Generate a Saturday, book a slot as the candidate, and assign the interviewer.
5. In **Tech Ops → Notifications**, press **Deliver now** (or wait for the 5-minute cron) and check that the emails arrive.
6. Cancel the booking and confirm the seat is free again.
7. Close bookings in **Settings**, then confirm the candidate cannot book.

Before pushing, run the full local check list (lint, format, both typechecks, Vitest, both Playwright suites, `api-e2e`, build); see `.claude/skills/deploy-staging/SKILL.md`. CI only runs part of it.

> **Never** place secrets, tokens or credentials in `.env*` files or frontend code; only `VITE_*` public settings belong there.
