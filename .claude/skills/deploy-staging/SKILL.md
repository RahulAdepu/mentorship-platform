---
name: deploy-staging
description: Ship changes of the mentorship platform to staging - run every pre-push check, push to main, follow the CI and Deploy Staging workflows and the Vercel rebuild, then smoke-test through the Vercel origin; also how to set Worker secrets without printing them. Use when asked to deploy, push, release or redeploy to staging, to check whether a deploy worked, or to change staging secrets. Production needs the owner's explicit approval.
---

# Deploy to staging

- Frontend: `https://mentorship-platform-gilt.vercel.app` (Vercel's GitHub integration builds `main` with `vercel.json`).
- API: Worker `mentorship-api-staging` at `https://mentorship-api-staging.adepurahul04.workers.dev`, D1 database `mentorship-staging`.
- `vercel.json` rewrites `/api/*`, `/auth/*`, `/health` to the staging Worker, so the browser uses one origin (session cookie is `SameSite=Lax`). Vercel env: `VITE_API_MODE=d1` and **no** `VITE_API_URL` (an invalid value is ignored and falls back to same-origin, but leave it absent).

**Production** (top-level config in `wrangler.toml`, database `mentorship-prod`, `deploy-production.yml`) is deployed but not serving yet (the site proxies to staging). Never deploy it, apply its migrations or set its secrets without the owner's explicit approval.

## 1. Pre-push checks

Node >= 22. On Windows run these from PowerShell in `R:\Website\mentorship-platform` (uppercase `R`; Git Bash's lowercase `r:` path makes Vitest/Playwright load modules twice):

```powershell
npm run lint
npm run format:check
npx tsc --noEmit
npx tsc -p api/tsconfig.json --noEmit
npm test
npm run test:e2e
npm run test:e2e:full
powershell -ExecutionPolicy Bypass -File api-e2e/run.ps1
npm run build
```

All must pass. CI only reruns lint, format, both typechecks, `npm test` and `npm run test:e2e`, so the full e2e and api-e2e suites are your responsibility. They use local D1 only.

## 2. Migrations

`deploy-staging.yml` applies pending migrations before deploying the Worker, so pushing is enough. To apply them by hand (e.g. before a manual `wrangler deploy`):

```bash
npx wrangler d1 migrations list mentorship-staging --env staging --remote
npx wrangler d1 migrations apply mentorship-staging --env staging --remote
```

Test new migrations on a populated local D1 first (see the `d1-migration` skill). A failing migration stops the deploy job before `wrangler deploy`.

## 3. Push

Commit only your own files, then `git push origin main`. One push starts:

- **CI** (`.github/workflows/ci.yml`)
- **Deploy Staging** (`.github/workflows/deploy-staging.yml`): `npm ci`, migrations, `wrangler deploy --env staging`
- the **Vercel** production build of the frontend

Follow the workflow runs for your commit through the public GitHub API (no `gh` CLI needed):

```bash
SHA=$(git rev-parse HEAD)
curl -s "https://api.github.com/repos/RahulAdepu/mentorship-platform/actions/runs?head_sha=$SHA" \
  | grep -E '"(name|status|conclusion)"'
```

Repeat until both CI and Deploy Staging show `"status": "completed"` and `"conclusion": "success"`. On failure, look at the jobs: `.../actions/runs/<run_id>/jobs`. Vercel's build status shows on the commit: `.../commits/$SHA/status`.

## 4. Smoke tests through Vercel

```bash
B=https://mentorship-platform-gilt.vercel.app
curl -s -o /dev/null -w "%{http_code}\n" "$B/health"                         # 200
curl -s -o /dev/null -w "%{http_code}\n" "$B/api/settings"                   # 401 (no session)
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$B/auth/request-otp" \
  -H "Origin: $B" -H "Content-Type: application/json" --data '{bad'          # 400 malformed JSON
curl -s -o /dev/null -w "%{http_code}\n" -X POST "$B/auth/request-otp" \
  -H "Origin: https://evil.example" -H "Content-Type: application/json" \
  --data '{"email":"nobody@example.com"}'                                    # 403 foreign Origin
```

`GET $B/health` should report `data.mode` `"d1"`. For changes that send mail, use a real inbox you control and wait for the `*/5` cron (or **Deliver now** in Tech Ops). Longer manual checks: `docs/DEPLOYMENT.md` section 3.

## Secrets

Worker secrets live only in Cloudflare. Set them with `wrangler secret put`, piping the value in so it never appears in arguments, output or logs:

```bash
openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET --env staging
printf '%s' "$RESEND_API_KEY" | npx wrangler secret put RESEND_API_KEY --env staging
npx wrangler secret list --env staging        # names only
```

Never echo, print, commit or paste a secret value, and never put secrets in `.env*`, `wrangler.toml` `[vars]` or frontend code (`VITE_*` is public). Staging secrets: `SESSION_SECRET`, `OTP_PEPPER`, `FOUNDER_EMAIL`, `RESEND_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. GitHub Actions uses `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

## Rollback

- Worker: `npx wrangler rollback --env staging` (previous deployment), or revert the commit and push.
- Whole platform back to Google Sheets: run the **Deploy to GitHub Pages (Legacy GAS)** workflow from tag `sheets-rollback` (see `docs/CUTOVER.md`).
