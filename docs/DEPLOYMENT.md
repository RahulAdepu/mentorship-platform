# Deployment Guide

The frontend is a static Vite build on Vercel; the API is a Cloudflare Worker with a D1 database. Vercel rewrites `/api/*`, `/auth/*` and `/health` to the Worker (see `vercel.json`), so the app is served from one origin.

| Piece    | Where                                                              | How it deploys                                                         |
| -------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Frontend | `https://slots.arvostra.com` (custom domain)                       | Vercel's GitHub integration (`vercel.json`: `npm ci`, `npm run build`) |
| API      | Staging: `https://mentorship-api-staging.adepurahul04.workers.dev` | `.github/workflows/deploy-staging.yml` on every push to `main`         |
| API      | Production Worker `mentorship-platform-api`                        | `.github/workflows/deploy-production.yml` (manual, type `DEPLOY`)      |
| Database | D1 `mentorship-staging` / `mentorship-prod`                        | Migrations applied by the same workflows before `wrangler deploy`      |

> `vercel.json` rewrites `/api`, `/auth` and `/health` to the **staging** Worker `mentorship-api-staging`. The production Worker `mentorship-platform-api` (database `mentorship-prod`, empty) was deployed on 2026-12-26 but is not serving yet; to go live, change the three rewrite destinations in `vercel.json` to `https://mentorship-platform-api.adepurahul04.workers.dev` (owner approval needed).

**Domain:** the app lives at `https://slots.arvostra.com` (Vercel custom domain; Cloudflare DNS has a DNS-only CNAME `slots` → `cname.vercel-dns.com`). The old `https://mentorship-platform-gilt.vercel.app` still works: it stays in `CORS_ORIGIN` and in the Google OAuth client, but emails and Google sign-in use `APP_URL` = `https://slots.arvostra.com`.

**Why same-origin:** the session is an HttpOnly `SameSite=Lax` cookie. If the browser called the `workers.dev` host directly, the cookie would be cross-site and not sent on API calls. Through the rewrites the browser only ever talks to the Vercel origin, and the Worker's CSRF check accepts mutations only with `Origin: https://slots.arvostra.com` (`CORS_ORIGIN`).

Tooling needs Node.js 22+ (the workflows use Node 22).

> **Release order for candidate usernames (migration 0014):** deploy the Worker first (its deploy applies the migrations, including 0014), then the Vercel frontend. Frontend first: saving a username returns 404, because the old Worker has no `PUT /api/me/username`. New Worker with the old frontend: booking is refused with `USERNAME_REQUIRED` and there is nowhere to choose a username, so keep that gap short. A push to `main` starts both deploys at once; to guarantee the order, apply the migrations and deploy the Worker by hand (commands under "Manual deploy") before pushing.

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

### Google sign-in ("Continue with Google")

Optional. The login page shows the button only when `GET /auth/config` returns `googleEnabled: true`, which needs `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and an `APP_URL` (https outside development). Only people who already have an account (ACTIVE or INVITED, matched on email case-insensitively) can sign in with Google, unless registration is set to open self sign-up; suspended accounts are refused. The first sign-in turns an INVITED account ACTIVE, the same as the email code.

The browser starts at `/auth/google`, and Google sends it back to **`https://slots.arvostra.com/auth/callback`** (built from `APP_URL` + `/auth/callback`; Vercel rewrites it to the Worker). The flow uses the authorization-code grant with PKCE (S256), a state and a nonce held in a signed, HttpOnly cookie valid for 10 minutes.

In [Google Cloud Console](https://console.cloud.google.com/) (one project is enough):

1. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding / Audience): User type **External**. App name `Mentorship Platform`, support email and developer contact = your address. Authorized domain: `vercel.app` is a public suffix and cannot be added; leave it empty for now (you need your own domain only to publish with a logo or to get verified).
2. **Data access / Scopes:** add `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile` (non-sensitive, no Google review needed).
3. **Audience:** while the app is in **Testing**, only the Google accounts listed under **Test users** (up to 100) can sign in. Add yours and your team's, or press **Publish app** to allow any Google account (our own allowlist still decides who gets in). With only these basic scopes publishing needs no verification.
4. **Credentials → Create credentials → OAuth client ID**, application type **Web application**, name e.g. `Mentorship staging`:
   - **Authorized JavaScript origins:** `https://slots.arvostra.com`
   - **Authorized redirect URIs:** `https://slots.arvostra.com/auth/callback` (exact: https, no trailing slash)
   - For local testing with the run-local-stack setup also add `http://localhost:5173` and `http://localhost:5173/auth/callback`.
5. Copy the **Client ID** and **Client secret** and store them as Worker secrets (pipe them in; nothing goes into git):

```bash
printf '%s' 'xxxxxxxx.apps.googleusercontent.com' | npx wrangler secret put GOOGLE_CLIENT_ID --env staging
printf '%s' 'GOCSPX-xxxxxxxx' | npx wrangler secret put GOOGLE_CLIENT_SECRET --env staging
```

Secrets take effect immediately (no redeploy). Check with `curl -s https://slots.arvostra.com/auth/config` → `{"ok":true,"data":{"googleEnabled":true},...}`, then reload the login page.

If sign-in fails, the user lands on the login page with a message (`?error=not_registered | not_allowed | not_verified | suspended | cancelled | expired | unavailable | failed`; `not_registered&request=1` means Google verified an address that has no account, and the page offers an access request, see [ACCESS_REQUESTS.md](ACCESS_REQUESTS.md)), and the Worker logs a `google_login_failed` line with the reason (`npx wrangler tail --env staging`). `redirect_uri_mismatch` shown by Google means the redirect URI in step 4 does not exactly match `APP_URL` + `/auth/callback`. If `APP_URL` ever changes (custom domain), add the new origin and callback in step 4 too.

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
B=https://slots.arvostra.com
curl -s -o /dev/null -w "%{http_code}\n" "$B/health"          # 200
curl -s -o /dev/null -w "%{http_code}\n" "$B/api/settings"    # 401 without a session
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$B/auth/request-otp" -H "Origin: $B" \
  -H "Content-Type: application/json" --data '{bad'           # 400 malformed JSON
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$B/auth/request-otp" -H "Origin: https://evil.example" \
  -H "Content-Type: application/json" --data '{"email":"nobody@example.com"}'   # 403 foreign Origin
```

Then a manual pass with real inboxes you control:

1. `GET /health` on the frontend origin returns `ok: true` with `data.mode` = `"d1"` and `data.status` = `"ok"`.
2. Sign in as the Founder. The code should arrive by email, and the yellow "Local dev adapter active" banner should not appear.
3. Invite one interviewer and one candidate, and sign in as each.
4. Generate a Saturday, book a slot as the candidate, and assign the interviewer.
5. In **Tech Ops → Notifications**, press **Deliver now** (or wait for the 5-minute cron) and check that the emails arrive.
6. Cancel the booking and confirm the seat is free again.
7. Close bookings in **Settings**, then confirm the candidate cannot book.

Before pushing, run the full local check list (lint, format, both typechecks, Vitest, both Playwright suites, `api-e2e`, build); see `.claude/skills/deploy-staging/SKILL.md`. CI only runs part of it.

> **Never** place secrets, tokens or credentials in `.env*` files or frontend code; only `VITE_*` public settings belong there.
