# Security policy

The Mentorship Interview Platform is a personal project by Rahul Adepu. Security reports are welcome and are
handled personally by the developer.

## Reporting a vulnerability

**Please report privately. Do not open a public issue with exploit details.**

1. Preferred: open a private report with GitHub's **Report a vulnerability** button on the repository's
   **Security** tab (private vulnerability reporting), at
   <https://github.com/RahulAdepu/mentorship-platform/security/advisories/new>.
2. If that is not available, contact Rahul Adepu through <https://github.com/RahulAdepu> and ask for a private
   channel; send the details only once one is arranged.

No email address is published on purpose. The machine-readable contact is
[`/.well-known/security.txt`](../public/.well-known/security.txt) (RFC 9116), served at
<https://mentorship-platform-gilt.vercel.app/.well-known/security.txt>.

Please include: what you found, the affected URL or API route, steps to reproduce, the impact you expect, and
your GitHub handle if you would like credit.

### What to expect

| Step                                    | Target                             |
| --------------------------------------- | ---------------------------------- |
| Acknowledgement                         | within 5 working days              |
| First assessment                        | within 10 working days             |
| Fix for a confirmed high/critical issue | as soon as practical, aim 30 days  |
| Credit (if you want it)                 | in the fix commit or release notes |

This is an unpaid project: there is no bug bounty.

## Supported versions

Only the version currently deployed (the `main` branch, production at
<https://mentorship-platform-gilt.vercel.app> and its API on Cloudflare Workers) receives security fixes. Older
commits and forks are not supported.

## Scope

In scope:

- The web app at `mentorship-platform-gilt.vercel.app` and its `/api` and `/auth` routes (Cloudflare Worker).
- Authentication (one-time codes, Google sign-in, sessions), access requests, role-based access control, and
  any way to read or change another user's data.
- Secrets or personal data exposed in this repository.

Out of scope:

- Denial-of-service or load testing, spam, and social engineering of users or the developer.
- Findings that need a compromised device, browser or email account.
- Rate-limit thresholds, missing best-practice headers without a demonstrated impact, and self-XSS.
- Third-party services themselves (Cloudflare, Vercel, Resend, Google): report those to the vendor.

## Safe harbour

If you act in good faith, stay in scope, use only accounts you own or test accounts, do not access, keep, change
or delete other people's data (stop and report as soon as you see any), and give reasonable time to fix before
any disclosure, the developer will not pursue or support legal action against you for your research. This is a
statement of intent by the developer and does not grant any license to the code (see [LICENSE](../LICENSE)).

## Security measures (summary)

Passwordless sign-in with hashed, short-lived codes; HttpOnly/Secure/SameSite session cookies with server-side
expiry; role checks on every API route; rate limits and keyed abuse counters; audit log with secrets redacted;
strict Content Security Policy with no third-party scripts; HSTS. Details: [RBAC matrix](RBAC_MATRIX.md),
[Runbook](RUNBOOK.md), [Access requests](ACCESS_REQUESTS.md) and the [Privacy Policy](LEGAL.md).
