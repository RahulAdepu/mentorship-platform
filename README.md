# Mentorship Interview & Operations Platform

Lightweight, mobile-first web application for managing Saturday mentorship interviews, evaluations, technical demos, Change Requests (CRs), notifications, and reporting across four role-based portals: **Founder**, **Co-Founder**, **Interviewer**, and **Candidate**.

- **Weekly database backups:** every Sunday the database is copied to a private Cloudflare R2 bucket (last 12 kept, optional AES-256-GCM encryption); founders can run one now in Tech Ops → Backups, and `scripts/restore-backup.mjs` restores one into a fresh database. See [docs/BACKUPS.md](docs/BACKUPS.md).
- **Account merge:** the Founder can merge two accounts of the same person (Users → Merge accounts); bookings, scorecards, profile and the rest move to the kept account and the old email keeps signing in to it. See [docs/ACCOUNT_MERGE.md](docs/ACCOUNT_MERGE.md).

## Architecture

```mermaid
graph LR
    Browser["Browser (React SPA)"]
    Vercel["Vercel (static frontend)"]
    Workers["Cloudflare Worker (Hono API)"]
    D1["Cloudflare D1 (SQLite)"]
    Resend["Resend (email)"]
    Google["Google OIDC"]

    Browser --> Vercel
    Vercel -- "/api, /auth, /health rewrites" --> Workers
    Workers --> D1
    Workers --> Resend
    Workers --> Google
```

| Layer    | Technology                                                                                     |
| -------- | ---------------------------------------------------------------------------------------------- |
| Frontend | React 18 + TypeScript + Vite + Tailwind CSS (shadcn/ui) + TanStack Query                       |
| API      | Cloudflare Workers + Hono + Drizzle ORM                                                        |
| Database | Cloudflare D1 (SQLite, FK enforced)                                                            |
| Auth     | Google OIDC + Email OTP, HttpOnly session cookies                                              |
| Email    | Resend, from `noreply@mail.arvostra.com`; queue delivered by a cron trigger every 5 minutes    |
| Hosting  | Vercel (frontend, proxies `/api`, `/auth`, `/health` to the Worker) + Cloudflare Workers (API) |

- Frontend: https://mentorship-platform-gilt.vercel.app
- Staging API Worker: https://mentorship-api-staging.adepurahul04.workers.dev

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for details.

## Local Development Setup

Requires **Node.js 22+** (Wrangler does not run on older versions). On Windows, run Vitest and Playwright from PowerShell in `R:\Website\mentorship-platform` (uppercase drive letter); a lowercase `r:` path from Git Bash makes modules load twice and tests fail with "No test suite found".

```bash
git clone https://github.com/RahulAdepu/mentorship-platform.git
cd mentorship-platform
npm ci
```

**Demo mode (no backend):** `npm run dev` starts Vite on :5173 with the in-browser `local` adapter (default `VITE_API_MODE=local`). Data is in memory and the login page shows the OTP code.

**Against a local Worker + D1:**

```bash
cp .dev.vars.example .dev.vars        # fill in secrets; never commit .dev.vars
npx wrangler d1 migrations apply mentorship-dev --env dev --local
npx wrangler dev --env dev --local    # API on :8787

# In another terminal: Vite in d1 mode, proxying /api, /auth, /health to the Worker (like Vercel does)
E2E_WORKER_URL=http://127.0.0.1:8787 VITE_API_MODE=d1 npx vite --config vite.e2e.config.ts
```

(On PowerShell, set the variables with `$env:NAME = 'value'` first.)

**Local test inbox:** `node e2e/full/mail-sink.mjs` starts a stand-in for the Resend API on :8794 (`GET /emails` lists what it received). A Worker with `APP_ENV=development` (or `test`) and `EMAIL_API_URL=http://127.0.0.1:8794/emails` sends every email there, including login codes; staging and production always use Resend. `node e2e/full/start-worker.mjs` starts a Worker on :8793 wired to the sink on a fresh local D1 (see `.claude/skills/run-local-stack`).

See [.env.example](.env.example) for frontend settings and [.dev.vars.example](.dev.vars.example) for Worker secrets.

## Scripts

| Command                                                    | Purpose                                                                          |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `npm run dev`                                              | Start Vite dev server                                                            |
| `npm run build`                                            | Typecheck and build the production bundle (`dist/`)                              |
| `npm run lint` / `npm run format:check`                    | ESLint / Prettier                                                                |
| `npm run typecheck`                                        | Strict TypeScript check (frontend); API: `npx tsc -p api/tsconfig.json --noEmit` |
| `npx vitest run` (`npm test`)                              | Unit & integration tests (web + Worker routes)                                   |
| `npm run test:e2e`                                         | Playwright smoke tests against the local demo build                              |
| `npm run test:e2e:full`                                    | Playwright full suite against a local Worker + D1                                |
| `powershell -ExecutionPolicy Bypass -File api-e2e/run.ps1` | HTTP API end-to-end suite against a local Worker + D1                            |
| `npm run knip`                                             | Report unused files, exports and dependencies                                    |

See [docs/TEST_PLAN.md](docs/TEST_PLAN.md) for what each suite covers.

## Deployment

- **Frontend:** Vercel's GitHub integration builds `main` using `vercel.json`. Vercel env: `VITE_API_MODE=d1`; leave `VITE_API_URL` unset so the app calls the same origin and the rewrites forward to the Worker (the `SameSite=Lax` session cookie only works same-origin; an invalid value is ignored and falls back to same-origin).
- **API (staging):** `.github/workflows/deploy-staging.yml` applies D1 migrations and deploys the staging Worker on every push to `main`.
- **API (production):** deployed 2026-12-26 as Worker `mentorship-platform-api` with database `mentorship-prod` (empty), but not serving yet: the Vercel site still proxies to staging. Redeploy only with the owner's approval: `.github/workflows/deploy-production.yml` (run manually, type `DEPLOY`) applies migrations to `mentorship-prod` and deploys.
- **CI:** `.github/workflows/ci.yml` runs lint, format, typechecks, Vitest and the Playwright smoke tests on pushes and PRs to `main`.

GitHub secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`. Worker secrets are set with `wrangler secret put` (pipe the value in; never print it). Email goes through Resend from `noreply@mail.arvostra.com`; the `mail.arvostra.com` domain is verified in Resend (DKIM/SPF/MX records in Cloudflare DNS).

Project skills for Claude Code live in `.claude/skills/`: `run-local-stack`, `deploy-staging`, `d1-migration`. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), and [docs/CUTOVER.md](docs/CUTOVER.md) for the cutover from Google Sheets and its rollback (`sheets-rollback` tag).

## Data Migration

To migrate existing data from Google Sheets to D1:

```bash
npx tsx scripts/migrate-sheets-to-d1.ts \
  --credentials service-account.json \
  --spreadsheet-id <SHEET_ID> \
  --output scripts/migration.sql --dry-run
```

See [docs/DATA_MIGRATION.md](docs/DATA_MIGRATION.md) for full instructions.

## Documentation

| Doc                                                      | Description                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------ |
| [Architecture](docs/ARCHITECTURE.md)                     | System design and component overview                         |
| [Audit](docs/AUDIT.md)                                   | Pre-migration architecture audit (historical)                |
| [Migration Plan](docs/MIGRATION_PLAN.md)                 | D1 migration plan (historical)                               |
| [Cutover Plan](docs/CUTOVER.md)                          | Step-by-step cutover and rollback procedures                 |
| [Runbook](docs/RUNBOOK.md)                               | Common operations and incident response                      |
| [Free Tier Estimates](docs/FREE_TIER.md)                 | Usage projections and upgrade triggers                       |
| [Data Migration](docs/DATA_MIGRATION.md)                 | Google Sheets → D1 migration guide                           |
| [RBAC Matrix](docs/RBAC_MATRIX.md)                       | Role-based permission matrix                                 |
| [Data Model](docs/DATA_MODEL.md)                         | Database schema documentation                                |
| [API Contract](docs/API_CONTRACT.md)                     | API endpoint reference                                       |
| [Test Plan](docs/TEST_PLAN.md)                           | Test coverage and verification log                           |
| [Deployment](docs/DEPLOYMENT.md)                         | Vercel + Cloudflare Workers deployment                       |
| [Schedule](docs/SCHEDULE_SETTINGS.md)                    | Seats per slot, panel breaks, 12h/24h times                  |
| [Slot swaps](docs/SLOT_SWAPS.md)                         | Candidate swaps, admin slot changes, rules and emails        |
| [Usernames](docs/USERNAMES.md)                           | @usernames candidates see, the first-time screen, API        |
| [Account merge](docs/ACCOUNT_MERGE.md)                   | Merging duplicate accounts, rules, recovery                  |
| [Backups](docs/BACKUPS.md)                               | Weekly R2 backups, encryption key, restore, Time Travel      |
| [Users page](docs/USERS_ADMIN.md)                        | Users and Identity audit tabs, audit scope and filters       |
| [Interviewer assignment](docs/INTERVIEWER_ASSIGNMENT.md) | Who can interview, one interview at a time, founders setting |
| [Legal](docs/LEGAL.md)                                   | License, policies, footer, how to update them                |
| [Security](docs/SECURITY.md)                             | Reporting vulnerabilities, scope, safe harbour               |
| [Glossary](docs/GLOSSARY.md)                             | Standard terms and UI writing conventions                    |

## License & legal

Copyright © 2026 **Rahul Adepu** ([github.com/RahulAdepu](https://github.com/RahulAdepu)). **All rights reserved.**

This is a personal project, not for sale. The source is public on GitHub for viewing only: no license is granted to
use, copy, modify, distribute, host or sell it, in whole or in part, without written permission. See
[LICENSE](LICENSE). Third-party packages remain under their own licenses
([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), regenerate with `npm run notices`).

- **Policies** (public, no sign-in): Terms of Service, Privacy Policy, Cookie & Storage Notice, Acceptable Use
  Policy, Accessibility Statement and Copyright notice at `/#/legal`, linked from the footer on every page and from
  the login screen. Source: `src/features/legal/`.
- **Security reports:** privately, as described in [docs/SECURITY.md](docs/SECURITY.md); machine-readable contact at
  `/.well-known/security.txt`.
- **Contact / permissions:** Rahul Adepu via [GitHub](https://github.com/RahulAdepu). No email address is
  published.

How to update policies and dates: [docs/LEGAL.md](docs/LEGAL.md).
