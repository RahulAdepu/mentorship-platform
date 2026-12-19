# Mentorship Interview & Operations Platform

Lightweight, mobile-first web application for managing Saturday mentorship interviews, evaluations, technical demos, Change Requests (CRs), notifications, and reporting across four role-based portals: **Founder**, **Co-Founder**, **Interviewer**, and **Candidate**.

## Current Status

- **Phases 1–11 are built** in the frontend, the local adapter and the Apps Script backend.
- **Phase 12 (production deployment) has not been done.** It needs the owner's Google and hosting accounts: see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- The Apps Script code is tested against in-memory stand-ins for Google's services. It has not yet run against real Sheets, Gmail or Calendar.
- What was checked in each phase is in [docs/TEST_PLAN.md](docs/TEST_PLAN.md).

## Architectural Decisions & Assumptions

1. **Frontend:** React 18 + TypeScript + Vite + Tailwind CSS (minimal runtime dependencies: `react`, `react-dom`, `react-router-dom`, `lucide-react`).
2. **Backend (target):** Google Apps Script (GAS) Web App + private Google Sheets + Gmail + Google Calendar (`backend/gas/`), kept decoupled behind `src/services/contract.ts` for future PostgreSQL/Supabase migration.
3. **Authentication:** Primary login via **Email OTP (6-digit code sent via Gmail)**, hashed in storage with expiry and attempt limits. Google Sign-In can be added as a later enhancement.
4. **Google Quota Posture:** Designed defensively for free `@gmail.com` limits (~100 emails/day) via queued, idempotent notifications with retry backoff; works seamlessly on Workspace too.
5. **Hosting:** Static build ready for **Vercel** (`vercel.json` with SPA rewrite and security headers) and **GitHub Pages** (`HashRouter`, relative `base: './'`).
6. **Candidate Registration:** Configurable in `system_settings` (`INVITE_ONLY` | `OPEN_SELF_SIGNUP`), defaulting to `INVITE_ONLY`.
7. **Local Dev Mode:** When `VITE_API_MODE=local`, the app uses an explicitly badged in-browser Local Dev Adapter that mirrors backend RBAC and validation. Live Gmail/Calendar integrations are **not** faked as real.

## Quick Start

```bash
cd R:\Website\mentorship-platform
npm install
cp .env.example .env
npm run dev
```

In local dev mode, OTP verification codes are displayed inside a clear dev-only notice banner (never in production GAS mode).

## Scripts

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start Vite dev server |
| `npm run typecheck` | Run strict TypeScript checking |
| `npm test` | Run Vitest unit & integration tests |
| `npm run build` | Typecheck and build production static bundle (`dist/`) |
| `npm run preview` | Preview built `dist/` bundle locally |

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [RBAC Permission Matrix](docs/RBAC_MATRIX.md)
- [Data Model](docs/DATA_MODEL.md)
- [API Contract](docs/API_CONTRACT.md)
- [Test Plan & Verification Log](docs/TEST_PLAN.md)
- [Deployment Guide](docs/DEPLOYMENT.md)
