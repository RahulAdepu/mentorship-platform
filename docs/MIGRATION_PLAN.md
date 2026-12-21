# Migration Plan: Google Sheets → Cloudflare D1

> **Historical record:** this describes the pre-migration Google Sheets + Apps Script system. The GAS code was removed from `main` (see the `sheets-rollback` tag); for the current system see [ARCHITECTURE.md](ARCHITECTURE.md).

> Generated 2026-12-20 — Phase 0 deliverable.

---

## Decision Log

### Auth: Google OIDC with email allowlist (not Cloudflare Access)

**Why:** Cloudflare Access requires a paid plan ($0 for up to 50 users on the free tier, but
it adds an opaque auth layer and complicates local dev). Google OIDC is free, the team already
uses Google accounts, and we already have an `email → role` mapping in the users table.
Sessions use secure, HttpOnly, SameSite=Lax cookies — no more localStorage tokens.

### Frontend: Keep React 18 + Vite + Tailwind on Cloudflare Pages

**Why:** The frontend is clean, well-tested, and 37 kB gzip. No reason to change it.
Cloudflare Pages gives free hosting with automatic deploys from GitHub, same as Pages does now.
Only change: replace `HashRouter` with `BrowserRouter` (Pages supports SPA rewrites via `_redirects`).

### API: Hono on Cloudflare Workers

**Why:** Lightweight (14 kB), TypeScript-native, Workers-first, middleware-friendly.
Zod for request validation. Shared TypeScript types between frontend and API.

---

## Phase Plan

### Phase 1 — Project Setup & D1 Schema (Day 1)

1. Initialize Cloudflare project: `wrangler init`, `wrangler.toml` with dev/staging/prod D1 bindings.
2. Create D1 databases: `mentorship-dev`, `mentorship-staging`, `mentorship-prod`.
3. Write numbered SQL migrations (`migrations/0001_init.sql`) with all 15 tables + indexes + constraints.
4. Set up monorepo structure:
   ```
   mentorship-platform/
   ├── src/                    # Frontend (existing)
   ├── api/                    # Hono Worker
   │   ├── src/
   │   │   ├── index.ts        # Entrypoint
   │   │   ├── routes/         # Route handlers
   │   │   ├── middleware/      # Auth, CORS, rate-limit, error handler
   │   │   ├── services/       # Business logic (port from GAS)
   │   │   ├── db/             # D1 query helpers, types
   │   │   └── lib/            # Shared utilities
   │   └── vitest.config.ts
   ├── shared/                 # Types shared between frontend and API
   ├── migrations/             # D1 SQL migrations
   ├── scripts/                # Data migration, backup
   └── wrangler.toml
   ```
5. `.dev.vars.example` with all required secrets.
6. Test: migrations apply cleanly, `PRAGMA foreign_keys = ON` works.

### Phase 2 — D1 Schema Design

```sql
-- Core tables with UUID PKs, timestamps, soft deletes, FK enforcement

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('FOUNDER','CO_FOUNDER','INTERVIEWER','CANDIDATE')),
  email_verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'INVITED' CHECK (status IN ('ACTIVE','SUSPENDED','INVITED')),
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE auth_challenges (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE interview_slots (
  id TEXT PRIMARY KEY,
  date_ist TEXT NOT NULL,          -- YYYY-MM-DD, always a Saturday
  start_utc TEXT NOT NULL,
  end_utc TEXT NOT NULL,
  duration_min INTEGER NOT NULL CHECK (duration_min IN (45, 60)),
  buffer_min INTEGER NOT NULL DEFAULT 15,
  capacity INTEGER NOT NULL DEFAULT 2,
  booked_count INTEGER NOT NULL DEFAULT 0,
  slot_type TEXT NOT NULL CHECK (slot_type IN ('INTERVIEW','BREAK')),
  label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','FULL','BLOCKED','CANCELLED')),
  booking_deadline_utc TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_slots_date ON interview_slots(date_ist);
CREATE INDEX idx_slots_status ON interview_slots(status, date_ist);

CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL REFERENCES interview_slots(id),
  candidate_id TEXT NOT NULL REFERENCES users(id),
  interviewer_id TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'CONFIRMED'
    CHECK (status IN ('CONFIRMED','CANCELLED','RESCHEDULED','COMPLETED','NO_SHOW')),
  attendance TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (attendance IN ('PENDING','PRESENT','LATE','NO_SHOW','EXCUSED')),
  topic_note TEXT NOT NULL DEFAULT '',
  cancel_reason TEXT NOT NULL DEFAULT '',
  calendar_event_id TEXT,
  calendar_sync_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
  rescheduled_from_id TEXT REFERENCES bookings(id),
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(slot_id, candidate_id, status)  -- prevent double-booking at DB level
);
CREATE INDEX idx_bookings_candidate ON bookings(candidate_id, status);
CREATE INDEX idx_bookings_slot ON bookings(slot_id, status);
CREATE INDEX idx_bookings_interviewer ON bookings(interviewer_id) WHERE interviewer_id IS NOT NULL;
CREATE UNIQUE INDEX idx_bookings_idempotency ON bookings(idempotency_key);

CREATE TABLE evaluations (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  interviewer_id TEXT NOT NULL REFERENCES users(id),
  criteria_scores TEXT NOT NULL DEFAULT '[]',  -- JSON array
  overall_score REAL NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL CHECK (outcome IN ('STRONG_YES','YES','MAYBE','NO','NEEDS_FOLLOWUP')),
  private_notes TEXT NOT NULL DEFAULT '',
  candidate_feedback TEXT NOT NULL DEFAULT '',
  is_published INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  published_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(booking_id, interviewer_id)
);

CREATE TABLE waitlists (
  id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES users(id),
  target_date_ist TEXT NOT NULL,
  preferred_slot_id TEXT REFERENCES interview_slots(id),
  status TEXT NOT NULL DEFAULT 'WAITING'
    CHECK (status IN ('WAITING','OFFERED','CONVERTED','EXPIRED','CANCELLED')),
  position INTEGER NOT NULL,
  offer_expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_waitlists_date ON waitlists(target_date_ist, status);

CREATE TABLE slot_switch_requests (
  id TEXT PRIMARY KEY,
  requester_booking_id TEXT NOT NULL REFERENCES bookings(id),
  requester_id TEXT NOT NULL REFERENCES users(id),
  target_slot_id TEXT REFERENCES interview_slots(id),
  counterparty_booking_id TEXT REFERENCES bookings(id),
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_by TEXT REFERENCES users(id),
  review_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE change_requests (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'P2' CHECK (priority IN ('P0','P1','P2','P3')),
  status TEXT NOT NULL DEFAULT 'PROPOSED',
  requested_by TEXT NOT NULL REFERENCES users(id),
  assigned_to TEXT REFERENCES users(id),
  dev_notes TEXT NOT NULL DEFAULT '',
  qa_notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE technical_demos (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  presenter_id TEXT NOT NULL REFERENCES users(id),
  start_utc TEXT NOT NULL,
  end_utc TEXT NOT NULL,
  meeting_link TEXT NOT NULL DEFAULT '',
  attendee_ids TEXT NOT NULL DEFAULT '[]',  -- JSON array
  status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','COMPLETED','CANCELLED')),
  summary_notes TEXT NOT NULL DEFAULT '',
  calendar_event_id TEXT,
  calendar_sync_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL CHECK (channel IN ('EMAIL','CALENDAR')),
  recipient_email TEXT NOT NULL,
  template TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','SENT','FAILED','DEAD_LETTER')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  next_retry_at TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_notifications_status ON notifications(status, next_retry_at);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  timestamp_utc TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  actor_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  diff_sanitized TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_audit_action ON audit_logs(action, timestamp_utc);
CREATE INDEX idx_audit_entity ON audit_logs(entity_type, entity_id);

CREATE TABLE system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,  -- JSON
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Slot-to-interviewer assignment (replaces JSON column)
CREATE TABLE slot_interviewers (
  slot_id TEXT NOT NULL REFERENCES interview_slots(id) ON DELETE CASCADE,
  interviewer_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (slot_id, interviewer_id)
);
```

**Key improvements over Sheets:**

- Foreign keys enforced (`PRAGMA foreign_keys = ON`)
- `UNIQUE(slot_id, candidate_id, status)` prevents double-booking at DB level
- `UNIQUE(idempotency_key)` for atomic idempotent booking
- Proper indexes on every filtered/joined column
- No JSON-in-cells for relationships (new `slot_interviewers` table)
- `COLLATE NOCASE` on email for case-insensitive matching
- `CHECK` constraints validate enums at the database level

### Phase 3 — Hono API (Day 2–4)

Port each GAS service to a Hono route module with Zod validation:

| GAS Service            | Hono Route File                                         | Endpoints                                                                                                                            |
| ---------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Code.gs (auth)         | `api/src/routes/auth.ts`                                | POST `/auth/request-otp`, `/auth/verify-otp`, `/auth/logout`, GET `/auth/session`                                                    |
| Code.gs (users)        | `api/src/routes/users.ts`                               | GET `/users`, POST `/users/invite`, PATCH `/users/:id/role`, `/users/:id/status`, POST `/users/transfer-ownership`, PATCH `/profile` |
| BookingService.gs      | `api/src/routes/slots.ts`, `api/src/routes/bookings.ts` | CRUD for slots, bookings, waitlist, switch requests                                                                                  |
| AdminService.gs        | `api/src/routes/admin.ts`                               | Manual booking, assign interviewer, manage waitlist/switches                                                                         |
| EvaluationService.gs   | `api/src/routes/evaluations.ts`                         | CRUD evaluations, mark attendance, publish                                                                                           |
| OpsService.gs          | `api/src/routes/ops.ts`                                 | Change requests, demos                                                                                                               |
| NotificationService.gs | `api/src/routes/notifications.ts`                       | View queue, retry, process                                                                                                           |
| ReportService.gs       | `api/src/routes/reports.ts`                             | Reports, CSV exports                                                                                                                 |
| —                      | `api/src/routes/health.ts`                              | GET `/health` with D1 connectivity check                                                                                             |

Middleware stack:

1. **Request ID** — UUID on every request, returned in `X-Request-Id` header
2. **CORS** — strict origin allowlist (Pages domain only)
3. **Rate limiter** — per-IP sliding window (Workers KV or in-memory with D1 fallback)
4. **Auth** — read session cookie, verify token hash in D1, attach `actor` to context
5. **RBAC** — `requireRole()` / `requirePermission()` middleware per route
6. **Error handler** — consistent `{ ok: false, error: { code, message } }` envelope
7. **Structured logging** — JSON to `console.log()` with request ID, actor, action, duration

### Phase 4 — Auth Migration (Day 2)

- Replace OTP-only with **Google OIDC** sign-in:
  - Google OAuth consent screen → get client ID/secret
  - `GET /auth/google` → redirect to Google consent
  - `GET /auth/callback` → exchange code, verify email is in `users` table, set HttpOnly cookie
  - Open signup: if `registration_mode = 'OPEN_SELF_SIGNUP'` and email not found, auto-create CANDIDATE
- **Keep OTP as fallback** for users without Google accounts (optional, can drop if team is all-Google)
- Session cookie: `__Host-session` prefix, `Secure`, `HttpOnly`, `SameSite=Lax`, 24h/7d TTL

### Phase 5 — Frontend Adapter (Day 3)

- Create `api/src/services/adapters/d1Adapter.ts` implementing `ApiAdapter` interface
- Replace `text/plain POST to GAS` with standard `application/json` to Workers API
- Switch `HashRouter` → `BrowserRouter` (Pages supports `_redirects` for SPA)
- Cookie auth means no more `token` parameter threading — just `credentials: 'include'`
- Update `apiClient.ts` to pick adapter based on `VITE_API_MODE`

### Phase 6 — Data Migration Script (Day 4)

- Node script reads existing Google Sheet (read-only via service account)
- Cleans, normalizes, deduplicates data
- Maps Sheets row format → D1 INSERT statements
- Runs against local/staging D1 first
- Produces validation report: row counts, rejected rows with reasons
- Idempotent: safe to re-run

### Phase 7 — Email & Calendar (Day 5)

- Email via **Cloudflare Email Workers** (free) or **Resend** free tier (100 emails/day, then $20/mo)
  - Recommendation: **Resend** — better deliverability, easy API, generous free tier for 20–30 users
  - Alternative: forward to Gmail via Workers `fetch()` to Gmail API with service account
- Calendar via Google Calendar API with service account (same as current, but called from Workers)
- Notification queue: D1 table + Cron Trigger (every 5 min, same as current)

### Phase 8 — Testing (Day 5–6)

- Port all 88 existing tests to new API structure
- Add `@cloudflare/vitest-pool-workers` for D1 integration tests
- Double-booking prevention: test concurrent `db.batch()` with UNIQUE constraint
- Auth/RBAC: test every role × every endpoint
- Playwright smoke test: sign in → book slot → check dashboard → cancel

### Phase 9 — CI/CD (Day 6)

```yaml
# .github/workflows/ci.yml
on: [push, pull_request]
jobs:
  lint-typecheck-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - run: npm ci
      - run: npm run lint
      - run: npm run typecheck
      - run: npm test

  deploy-staging:
    needs: lint-typecheck-test
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - run: wrangler d1 migrations apply mentorship-staging
      - run: wrangler pages deploy dist/ --project-name mentorship-platform
      - run: wrangler deploy --env staging

  deploy-production:
    needs: deploy-staging
    if: github.ref == 'refs/heads/main'
    environment: production # manual approval gate
    steps:
      - run: wrangler d1 migrations apply mentorship-prod
      - run: wrangler deploy --env production
```

### Phase 10 — Production Hardening (Day 7)

- Security headers in `_headers` file (CSP, HSTS, X-Frame-Options)
- CSRF: double-submit cookie pattern or SameSite=Strict
- D1 Time Travel documentation (point-in-time restore)
- Weekly Cron export to R2 or reporting Google Sheet
- `docs/RUNBOOK.md` — common incidents, restore, add/remove user, rotate secrets
- `docs/FREE_TIER.md` — usage estimates for 30 users

---

## Free Tier Feasibility (30 users)

| Resource         | Free Tier Limit | Estimated Daily Usage         | Headroom |
| ---------------- | --------------- | ----------------------------- | -------- |
| Workers requests | 100K/day        | ~500 (30 users × ~17 actions) | 200×     |
| Workers CPU time | 10ms/request    | ~2–5ms average                | 2–5×     |
| D1 reads         | 5M rows/day     | ~5000 (500 req × 10 rows avg) | 1000×    |
| D1 writes        | 100K rows/day   | ~200                          | 500×     |
| D1 storage       | 5 GB            | < 10 MB (years of data)       | 500×     |
| Pages requests   | Unlimited       | ~200                          | ∞        |
| Pages bandwidth  | Unlimited       | ~50 MB                        | ∞        |

**Conclusion:** Comfortably within free tier. The trigger for Workers Paid ($5/mo) would be
exceeding 100K requests/day (~3000 active daily users) or needing Durable Objects for
real-time features.

---

## Cutover Strategy

Detailed in `docs/CUTOVER.md`. Summary:

1. Run migration script against staging D1 → verify counts match
2. Freeze GAS writes (set `bookingsOpen: false` + announce to team)
3. Run final migration script against production D1
4. Switch DNS / GitHub Pages → Cloudflare Pages
5. Smoke test all 8 flows from DEPLOYMENT.md
6. Monitor for 48h
7. Keep GAS deployment live (read-only) for 2 weeks as rollback
