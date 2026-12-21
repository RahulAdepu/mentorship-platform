# Deployment Guide

The frontend is a static Vite build on Vercel; the API is a Cloudflare Worker with a D1 database. Vercel rewrites `/api/*`, `/auth/*` and `/health` to the Worker (see `vercel.json`), so the app is served from one origin.

| Piece    | Where                                                              | How it deploys                                                         |
| -------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Frontend | `https://mentorship-platform-gilt.vercel.app`                      | Vercel's GitHub integration (`vercel.json`: `npm ci`, `npm run build`) |
| API      | Staging: `https://mentorship-api-staging.adepurahul04.workers.dev` | `.github/workflows/deploy-staging.yml` on every push to `main`         |
| API      | Production Worker `mentorship-platform-api`                        | `.github/workflows/deploy-production.yml` (manual, type `DEPLOY`)      |
| Database | D1 `mentorship-staging` / `mentorship-prod`                        | Migrations applied by the same workflows before `wrangler deploy`      |

> `vercel.json` currently rewrites to the **staging** Worker. TODO: point it at the production Worker once production is deployed and verified.

## 1. API (Cloudflare Worker + D1)

Secrets are set per environment with `wrangler secret put` (never in `wrangler.toml` or the frontend):

```bash
# staging (use no --env flag for production: the top-level config is production)
npx wrangler secret put SESSION_SECRET --env staging
npx wrangler secret put OTP_PEPPER --env staging
npx wrangler secret put FOUNDER_EMAIL --env staging
npx wrangler secret put RESEND_API_KEY --env staging
npx wrangler secret put GOOGLE_CLIENT_ID --env staging
npx wrangler secret put GOOGLE_CLIENT_SECRET --env staging
```

Plain variables (`APP_ENV`, `CORS_ORIGIN`, `EMAIL_FROM`) and the cron trigger (`*/5 * * * *`) live in `wrangler.toml`. Mail is sent through Resend from `noreply@mail.arvostra.com`.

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
- `VITE_API_URL` — leave empty (same-origin via the rewrites). Only an absolute `http(s)` URL is used; any other value is ignored with a console warning.
- `VITE_APP_ENV=production` (optional label)

## 3. Smoke Checks After Deployment

Use real inboxes you control.

1. `GET /health` on the frontend origin returns `ok: true` with `data.mode` = `"d1"` and `data.status` = `"ok"`.
2. Sign in as the Founder. The code should arrive by email, and the yellow "Local Dev Adapter" banner should not appear.
3. Invite one interviewer and one candidate, and sign in as each.
4. Generate a Saturday, book a slot as the candidate, and assign the interviewer.
5. In **Tech Ops → Notifications**, press **Deliver now** (or wait for the 5-minute cron) and check that the emails arrive.
6. Cancel the booking and confirm the seat is free again.
7. Close bookings in **Settings**, then confirm the candidate cannot book.

> **Never** place secrets, tokens or credentials in `.env*` files or frontend code; only `VITE_*` public settings belong there.
