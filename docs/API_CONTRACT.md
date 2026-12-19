# API Contract

Transport: HTTPS `POST` to GAS Web App `/exec` with `Content-Type: text/plain;charset=utf-8` (avoids CORS preflight issues on GAS).

## Request Envelope

```json
{
  "action": "auth.requestOtp",
  "token": "optional-session-token",
  "requestId": "client-uuid",
  "payload": {}
}
```

## Response Envelope

Success:
```json
{
  "ok": true,
  "requestId": "client-uuid",
  "data": {}
}
```

Error:
```json
{
  "ok": false,
  "requestId": "client-uuid",
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Safe user-facing message"
  }
}
```

## Standard Error Codes

`UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `CONFLICT`, `DUPLICATE_BOOKING`, `SLOT_FULL`, `CUTOFF_PASSED`, `RATE_LIMITED`, `BUSY_RETRY`, `INTEGRATION_FAILED`, `INTERNAL_ERROR`.

## Phase 1 Implemented Endpoints

| Action | Auth Required | Purpose |
| :--- | :---: | :--- |
| `system.health` | No | Verify API reachability & adapter mode |
| `auth.requestOtp` | No | Issue SHA-256 hashed 6-digit OTP to email (rate-limited). Production GAS returns generic `sent: true` response regardless of invite status to prevent user enumeration. |
| `auth.verifyOtp` | No | Verify OTP, create opaque session token, return user DTO |
| `auth.getSession` | Yes | Restore active session and return sanitized user DTO |
| `auth.logout` | Yes | Revoke session token server-side |

## Phase 2 Implemented Endpoints (Identity & RBAC)

| Action | Allowed Roles | Ownership / Security Rule |
| :--- | :--- | :--- |
| `users.list` | `FOUNDER`, `CO_FOUNDER` | Filtered sanitized `UserDTO[]` |
| `users.invite` | `FOUNDER`, `CO_FOUNDER` | Co-Founder cannot invite `FOUNDER` |
| `users.updateRole` | `FOUNDER`, `CO_FOUNDER` | Co-Founder cannot modify Founder or grant `FOUNDER`; cannot demote last active Founder |
| `users.updateStatus` | `FOUNDER`, `CO_FOUNDER` | Immediate session revocation on `SUSPENDED`; cannot suspend last active Founder |
| `users.transferOwnership` | `FOUNDER` only | Requires exact confirmation email match; demotes previous owner to `CO_FOUNDER` |
| `profile.updateSelf` | Any authenticated | Allowlists `fullName` & `timezone` only (blocks mass-assignment) |
| `audit.listIdentity` | `FOUNDER`, `CO_FOUNDER` | Returns sanitized identity audit events |

## Phase 4 Implemented Endpoints (Booking & Schedule Controls)

| Action | Allowed Roles | Security / Integrity Rule |
| :--- | :--- | :--- |
| `settings.get` | Any authenticated | Reads runtime window, breaks, cutoffs, open/close flag |
| `settings.update` | `FOUNDER`, `CO_FOUNDER` | Allowlisted keys, validates hours/duration/buffer |
| `slots.list` | Any authenticated | Anonymized seat counts only (no other candidate info) |
| `slots.generateSaturday` | `FOUNDER`, `CO_FOUNDER` | Saturday-only validation, refuses regenerating booked days |
| `slots.update` | `FOUNDER`, `CO_FOUNDER` | Block/unblock/capacity (`capacity >= bookedCount`); breaks stay blocked |
| `bookings.create` | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Locked, idempotencyKey dedupe, open-flag, deadline, capacity, max-active |
| `bookings.cancel` | Own / Admin | Mandatory reason, cutoff enforcement for candidates, seat released |
| `bookings.reschedule` | Own / Admin | Atomic release + book with cutoff & lock (TS + GAS complete) |
| `bookings.listMine` | Any authenticated | Own bookings only |
| `bookings.listAll` | `FOUNDER`, `CO_FOUNDER` | Admin-only with candidate details |

## Phase 5 Implemented Endpoints (Candidate Portal)

| Action | Allowed Roles | Security / Privacy Rule |
| :--- | :--- | :--- |
| `results.listMine` | Any authenticated | Own published evaluations only (`privateNotes` & drafts stripped, TS + GAS) |
| `waitlist.listMine` | Any authenticated | Own waitlist entries only |
| `waitlist.join` | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Saturday-only, duplicate prevented, FIFO position (TS + GAS) |
| `waitlist.leave` | Own / Admin | Cancels active waitlist entry |
| `switchRequests.listMine` | Any authenticated | Own switch requests only |
| `switchRequests.create` | `FOUNDER`, `CO_FOUNDER`, `CANDIDATE` | Must own confirmed booking, no duplicate pending request |
| `switchRequests.cancel` | Own / Admin | Cancels pending switch request |

Additional endpoints will be added phase by phase starting in Phase 2.
