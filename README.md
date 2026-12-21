# Mentorship Interview & Operations Platform

Lightweight, mobile-first web application for managing Saturday mentorship interviews, evaluations, technical demos, Change Requests (CRs), notifications, and reporting across four role-based portals: **Founder**, **Co-Founder**, **Interviewer**, and **Candidate**.

## Architecture

```mermaid
graph LR
    Browser["Browser (React SPA)"]
    Vercel["Vercel (Frontend)"]
    Workers["Cloudflare Workers (Hono API)"]
    D1["Cloudflare D1 (SQLite)"]
    Resend["Resend (Email)"]
    Google["Google OIDC"]

    Browser --> Vercel
    Browser --> Workers
    Workers --> D1
    Workers --> Resend
    Workers --> Google
```

| Layer    | Technology                                                 |
| -------- | ---------------------------------------------------------- |
| Frontend | React 18 + TypeScript + Vite + Tailwind CSS                |
| API      | Cloudflare Workers + Hono + Zod validation                 |
| Database | Cloudflare D1 (SQLite, FK enforced)                        |
| Auth     | Google OIDC + Email OTP fallback, HttpOnly session cookies |
| Email    | Resend API (free 100/day)                                  |
| Hosting  | Vercel (frontend) + Cloudflare Workers (API)               |

## Local Development Setup

```bash
# 1. Clone
git clone https://github.com/RahulAdepu/mentorship-platform.git
cd mentorship-platform

# 2. Install dependencies
npm install

# 3. Configure secrets
cp .dev.vars.example .dev.vars
# Edit .dev.vars with your Google OAuth credentials, Resend API key, etc.

# 4. Create local D1 database
npx wrangler d1 create mentorship-dev
# Copy the database_id into wrangler.toml under [env.dev]

# 5. Apply migrations
npx wrangler d1 migrations apply mentorship-dev --local

# 6. Start dev servers
npm run dev          # Frontend (Vite) on :5173
npx wrangler dev     # API (Workers) on :8787
```

### Environment Variables

See [.dev.vars.example](.dev.vars.example) for all required secrets. Never commit `.dev.vars`.

## Scripts

| Command               | Purpose                                                |
| --------------------- | ------------------------------------------------------ |
| `npm run dev`         | Start Vite dev server                                  |
| `npm run typecheck`   | Run strict TypeScript checking                         |
| `npm test`            | Run Vitest unit & integration tests                    |
| `npm run build`       | Typecheck and build production static bundle (`dist/`) |
| `npm run preview`     | Preview built `dist/` bundle locally                   |
| `npx wrangler dev`    | Start Workers API locally                              |
| `npx wrangler deploy` | Deploy Workers API to Cloudflare                       |

## Deployment

### Frontend (Vercel)

```bash
# Option 1: CLI
npm i -g vercel
vercel link
vercel --prod

# Option 2: Connect GitHub repo in Vercel dashboard for automatic deploys
```

Set these environment variables in Vercel dashboard:

- `VITE_API_MODE` = `d1`
- `VITE_API_URL` = `https://your-worker.workers.dev`

### API (Cloudflare Workers)

```bash
npx wrangler d1 migrations apply mentorship-prod --remote
npx wrangler deploy --env production
```

### CI/CD via GitHub Actions

- **PR:** Lint + typecheck + test (ci.yml)
- **Push to main:** Auto-deploy frontend to Vercel (deploy-vercel.yml)
- **Production API:** Manual approval (deploy-production.yml)

#### Required GitHub Secrets

| Secret                  | Source                                                         |
| ----------------------- | -------------------------------------------------------------- |
| `VERCEL_TOKEN`          | [vercel.com/account/tokens](https://vercel.com/account/tokens) |
| `VERCEL_ORG_ID`         | `.vercel/project.json` after `vercel link`                     |
| `VERCEL_PROJECT_ID`     | `.vercel/project.json` after `vercel link`                     |
| `CLOUDFLARE_API_TOKEN`  | Cloudflare dashboard                                           |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard                                           |

See [docs/CUTOVER.md](docs/CUTOVER.md) for the full cutover plan from Google Sheets.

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

| Doc                                       | Description                                  |
| ----------------------------------------- | -------------------------------------------- |
| [Architecture](docs/ARCHITECTURE.md)      | System design and component overview         |
| [Audit](docs/AUDIT.md)                    | Pre-migration architecture audit             |
| [Migration Plan](docs/MIGRATION_PLAN.md)  | Detailed D1 migration plan                   |
| [Cutover Plan](docs/CUTOVER.md)           | Step-by-step cutover and rollback procedures |
| [Runbook](docs/RUNBOOK.md)                | Common operations and incident response      |
| [Free Tier Estimates](docs/FREE_TIER.md)  | Usage projections and upgrade triggers       |
| [Data Migration](docs/DATA_MIGRATION.md)  | Google Sheets → D1 migration guide           |
| [RBAC Matrix](docs/RBAC_MATRIX.md)        | Role-based permission matrix                 |
| [Data Model](docs/DATA_MODEL.md)          | Database schema documentation                |
| [API Contract](docs/API_CONTRACT.md)      | API endpoint reference                       |
| [Test Plan](docs/TEST_PLAN.md)            | Test coverage and verification log           |
| [Deployment (Legacy)](docs/DEPLOYMENT.md) | Original GAS deployment guide                |
