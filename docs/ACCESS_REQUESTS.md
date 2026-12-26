# Access requests

When registration is invite-only (the default, Settings → registration mode `INVITE_ONLY`), someone who is not on the platform used to hit a dead end ("This Google account is not registered…"). Now they can **ask for access**; Founders and Co-Founders approve or deny each request.

Code: `api/src/routes/access-requests.ts` (endpoints), `api/src/services/access-requests.ts` (proof cookie, counters, decisions, emails, retention), `shared/access-requests.ts` (limits and types shared with the web app), `src/features/auth/RequestAccessPanel.tsx` (requester UI), `src/features/admin/AccessRequestsPage.tsx` (admin UI). Table `access_requests` and `access_request_attempts`, column `auth_challenges.purpose`: migration `0011_access_requests.sql`.

## Flow

```mermaid
sequenceDiagram
    autonumber
    actor P as Person (not on the platform)
    participant W as Login page
    participant API as Worker
    participant DB as D1
    actor A as Founder / Co-Founder

    alt Google
        P->>API: /auth/google → Google → /auth/callback
        API->>API: ID token valid, email_verified = true, no account (invite-only)
        API-->>W: Set-Cookie access_proof (signed, 15 min) + /#/login?error=not_registered&request=1
    else Email code
        P->>W: Request access → email
        W->>API: POST /auth/access-request/code
        API-->>W: same answer for every address
        API-->>P: stranger: ACCESS_REQUEST code · member: "you already have an account" · suspended: nothing
        P->>W: enters the code
        W->>API: POST /auth/access-request/verify
        API-->>W: Set-Cookie access_proof (signed, 15 min)
    end
    W->>API: GET /auth/access-request/status
    API-->>W: FORM · PENDING · DENIED · CLOSED · REGISTERED · OPEN
    P->>W: name, optional message, consent
    W->>API: POST /auth/access-request (proof cookie)
    API->>DB: insert PENDING (or update the pending one) + audit request.submitted
    API->>DB: queue hourly digest email to admins
    A->>API: GET /api/access-requests, POST /:id/approve {role} or /:id/deny {note, includeNote}
    API->>DB: one batch: create INVITED user + mark APPROVED + audit + email (only if still PENDING)
    API-->>P: email "approved, sign in" (or a polite "not approved", note only if shared)
    P->>API: normal sign-in (Google or sign-in code) → INVITED becomes ACTIVE
```

### Requester screens (login page)

| State                | Screen                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `NEEDS_VERIFICATION` | "Request access": enter email → code                                                             |
| `FORM`               | Verified email (badge: Google / email code), full name (prefilled from Google), message, consent |
| sent                 | "Request sent. You'll get an email when an administrator reviews it."                            |
| `PENDING`            | "Your request is waiting for review" + "Update my message" (resubmitting updates the same row)   |
| `DENIED`             | "Your request was declined on <date>", the note if the admin shared it, and the retry date       |
| `CLOSED`             | "Not accepting requests right now" (pending queue full)                                          |
| `REGISTERED`         | "You already have an account" (sign in instead)                                                  |
| `OPEN`               | Self sign-up is on: no request needed                                                            |

### Admin

Admin portal → **Access requests** (`/admin/requests`, Founder and Co-Founder; nav badge with the pending count, also a "Needs attention" line on the admin dashboard). Filters Pending / Approved / Denied / All, search by name or email, newest first, 20 per page. Each row: name, email, source badge, status, message (truncated, "Show more"), requested time in the viewer's zone. **Approve** asks for the role (default Candidate; a Co-Founder cannot grant Founder) and confirms. **Deny** takes an optional note and an "include the note in the email" tick. Select several pending rows for bulk approve/deny (max 50).

## Decisions

- **Approve creates an INVITED account** (with `email_verified = 1`, since the address was proven) and queues the approval email. The person signs in the normal way and becomes ACTIVE then, exactly like an invite. We do not create ACTIVE accounts directly: no session is ever issued by the request flow, and the existing sign-in checks (status, suspension) stay the only way in.
- **Requesters can only ask for CANDIDATE.** Staff roles are chosen by the admin at approval; the API rejects any other `requestedRole`.
- **One request per email at a time** (partial UNIQUE index on `email WHERE status = 'PENDING'`); resubmitting updates name/message and bumps `submit_count`.
- **Races:** the approve batch inserts the user `SELECT … FROM access_requests WHERE status = 'PENDING'`, then marks the request with a random `decision_id`; the audit and email inserts only fire `WHERE decision_id = ?`. Two admins at once: one wins, the other gets 409 with "already approved/denied by X". If the email got an account meanwhile (invite, self sign-up), approve answers 409 and closes the request as APPROVED with a note, without a second account.
- **Merge aliases count as accounts.** The old address of an account merged into another ([ACCOUNT_MERGE.md](ACCOUNT_MERGE.md)) is stored in `user_email_aliases` and still signs in to the kept account, so every "already has an account" check here (the code step, submit/status, approve and its race re-check) looks in `users.email` and then the aliases, case-insensitively (`findUserByLoginEmail`, `api/src/services/email-aliases.ts`). A request for an alias address gets the member notice and `REGISTERED`; approving a request whose address became an alias meanwhile answers 409 and closes it, linked to the kept account. The `EMAIL_IS_ALIAS` triggers (migration 0012) are the backstop for any path that skips the check.
- **Approved requests whose account is later revoked** keep `user_id = NULL` (`ON DELETE SET NULL`).

## Security measures

| Threat                                     | Measure                                                                                                                                                                                                                                                                                         |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Requests for an email you don't control    | Only after Google (`email_verified === true`) or an emailed code. The proof is an HMAC-signed cookie (`SESSION_SECRET`, domain-separated), HttpOnly, Secure, SameSite=Lax, Path=/auth, 15 min, bound to the email and Google name.                                                              |
| Code confusion                             | `auth_challenges.purpose`: `/auth/verify-otp` only accepts `SIGN_IN` codes, `/auth/access-request/verify` only `ACCESS_REQUEST`; the hash context differs too (`otp                                                                                                                             | email`vs`access-request | email`). |
| Account enumeration                        | `POST /code` gives the same status, body and cookies for strangers, members, suspended and pending addresses; the per-address limits apply to all of them; emails are sent after the response (`waitUntil`). Members get a "you already have an account" email; suspended accounts get nothing. |
| Suspended / existing users getting back in | Requests are never stored for an email that has an account (any status); approve re-checks and refuses.                                                                                                                                                                                         |
| Brute force on codes                       | 5 attempts per code (atomic reservation), 10-minute TTL, single use; at most 3 codes of any purpose per address per 5 minutes and 6 request codes per day; 10 per client address per hour.                                                                                                      |
| Spam / floods                              | 3 submissions per email per 24 h, 10 per client address per hour (durable counters in `access_request_attempts`, HMAC keys), the `/auth/*` limiter (10/min), pending cap of 200, 30-day cooldown after a denial.                                                                                |
| Bots                                       | Honeypot field `website` (silently accepted, nothing stored), minimum 3 s between verification and submit, optional Cloudflare Turnstile.                                                                                                                                                       |
| Oversized / hostile input                  | Body ≤ 8 KB; name through `shared/identity.ts` rules; message ≤ 500 chars, control/bidi/zero-width characters stripped, rendered as text (never HTML) in the UI and in plain-text emails.                                                                                                       |
| CSRF                                       | The global Origin check applies to every POST; the proof cookie is SameSite=Lax.                                                                                                                                                                                                                |
| PII in logs                                | Structured logs carry `emailTag` (truncated HMAC), never the address or IP; stored `ip_hash` is an HMAC.                                                                                                                                                                                        |
| Accountability                             | Audit: `request.submitted` (Medium), `request.approved` (Critical), `request.denied` (High), with before/after.                                                                                                                                                                                 |

## Limits (change in `shared/access-requests.ts`)

| Constant                    | Default | Meaning                                       |
| --------------------------- | ------- | --------------------------------------------- |
| `ACCESS_PROOF_TTL_SECONDS`  | 900     | proof cookie lifetime                         |
| `SUBMITS_PER_EMAIL_PER_DAY` | 3       | submissions (new or update) per email per 24h |
| `SUBMITS_PER_IP_PER_HOUR`   | 10      | submissions per client address per hour       |
| `CODES_PER_IP_PER_HOUR`     | 10      | request codes per client address per hour     |
| `CODES_PER_EMAIL_PER_DAY`   | 6       | request codes per email per day               |
| `MAX_PENDING_REQUESTS`      | 200     | queue full → "not accepting requests"         |
| `DENIAL_COOLDOWN_DAYS`      | 30      | wait after a denial                           |
| `MIN_FILL_SECONDS`          | 3       | minimum time from verification to submit      |
| `ACCESS_MESSAGE_MAX`        | 500     | message length                                |
| `PENDING_EXPIRY_DAYS`       | 30      | retention: PENDING → EXPIRED                  |
| `DECIDED_RETENTION_DAYS`    | 180     | retention: decided requests deleted           |
| `ATTEMPTS_RETENTION_DAYS`   | 2       | retention: counter rows deleted               |

## Emails

Templates rendered at send time (`renderAccessRequestEmail`), delivered by the 5-minute cron like every other notification:

- `access_request.approved` → requester: approved, sign in with this address.
- `access_request.denied` → requester: polite decline, the note only when shared, and the retry date.
- `access_request.digest` → each ACTIVE Founder/Co-Founder, at most once per UTC hour (event key `access_request.digest|<hour>|<email>`), with the current pending count; skipped if nothing is pending at send time.

The request code and the "you already have an account" note are sent directly (not queued), like sign-in codes.

## Turning on Cloudflare Turnstile (optional)

1. Cloudflare dashboard → Turnstile → add a widget for the site's hostname; copy the site key and the secret.
2. Set both on the Worker (never commit them):
   ```bash
   printf '%s' "$SITE_KEY" | npx wrangler secret put TURNSTILE_SITE_KEY --env staging
   printf '%s' "$SECRET"   | npx wrangler secret put TURNSTILE_SECRET --env staging
   ```
3. Allow the widget in the page CSP (`index.html`): add `https://challenges.cloudflare.com` to `script-src` and add `frame-src https://challenges.cloudflare.com`.
4. Deploy. `GET /auth/access-request/status` now returns `turnstileSiteKey`; the form shows the widget and the Worker verifies the token (`siteverify`) before storing anything. Without both values the check is skipped cleanly.

## Endpoints

Public (`/auth/access-request`, Origin check + `/auth` rate limit): `GET /status`, `POST /code {email}`, `POST /verify {email, code}`, `POST / {fullName, message, consent, website, turnstileToken?}`.
Admin (`/api/access-requests`, Founder/Co-Founder): `GET /?status=&search=&page=&pageSize=`, `GET /summary`, `POST /:id/approve {role}`, `POST /:id/deny {note, includeNote}`, `POST /bulk {ids, action, role?, note?, includeNote?}`.
