# Legal, licensing and policies

What legal material the platform has, where it lives, and how to keep it current.

> **Review required.** The Terms of Service, Privacy Policy, Cookie & Storage Notice, Acceptable Use Policy,
> Accessibility Statement, Copyright notice, LICENSE and security policy were drafted by an AI assistant as
> templates for this specific app. They are not legal advice. Have them reviewed by a qualified lawyer (ideally one
> familiar with Ontario/Canadian law, PIPEDA and India's DPDP Act 2023) before relying on them. This note is
> deliberately kept out of the public pages.

## Owner decisions

| Decision         | Value                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| Copyright holder | Rahul Adepu (GitHub [RahulAdepu](https://github.com/RahulAdepu))                               |
| License          | **All rights reserved** (proprietary). Public on GitHub for viewing only. Not for sale.        |
| Public contact   | GitHub profile only: "Rahul Adepu · github.com/RahulAdepu". **No email address is published.** |
| Governing law    | Ontario, Canada (default; **owner to confirm with counsel**)                                   |
| Minimum age      | 18 (avoids the DPDP Act's verifiable parental consent for under-18s)                           |
| Effective date   | 26 December 2026                                                                               |

## What exists and where

| Item                 | Location                                                                      | Notes                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| License              | [`LICENSE`](../LICENSE)                                                       | Viewing only; no right to use, copy, modify, distribute or sell; no warranty.                                                                   |
| Notice               | [`NOTICE`](../NOTICE)                                                         | Copyright line and pointer to third-party notices.                                                                                              |
| Third-party notices  | [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md)                         | Generated; every npm package, version and license, runtime vs tooling.                                                                          |
| package.json         | `"license": "UNLICENSED"`, `"private": true`, `"author"`                      | `UNLICENSED` is npm's value for "no license granted"; `private` blocks accidental publish.                                                      |
| Legal pages (public) | `src/features/legal/`                                                         | Routes `/#/legal`, `/#/legal/terms`, `privacy`, `cookies`, `acceptable-use`, `accessibility`, `copyright`.                                      |
| Shared facts         | `src/features/legal/legalInfo.ts`                                             | Owner, GitHub URL, dates, minimum age, governing law, document list.                                                                            |
| Page text            | `src/features/legal/documents.tsx`                                            | One array of sections per document.                                                                                                             |
| Footer               | `src/components/layout/SiteFooter.tsx`                                        | On the signed-in shell, the login page and the legal pages.                                                                                     |
| Consent              | `src/features/auth/LoginPage.tsx`, `src/features/auth/RequestAccessPanel.tsx` | Sign-in card: "By continuing you agree to the Terms of Service and Privacy Policy." Access-request consent checkbox links both pages (new tab). |
| security.txt         | [`public/.well-known/security.txt`](../public/.well-known/security.txt)       | RFC 9116; GitHub contact; **Expires 2027-12-25** — renew before then.                                                                           |
| Security policy      | [`docs/SECURITY.md`](SECURITY.md)                                             | How to report, scope, safe harbour, supported versions.                                                                                         |
| robots.txt           | [`public/robots.txt`](../public/robots.txt)                                   | Keeps `/api/` and `/auth/` out of crawlers.                                                                                                     |
| Glossary             | [`docs/GLOSSARY.md`](GLOSSARY.md)                                             | Standard terms and writing conventions.                                                                                                         |
| Tests                | `tests/unit/legal.test.tsx`, `e2e/full/10-responsive.spec.ts`                 | Routes render signed out, footer links, security.txt fields, Vercel rewrite, 390px layout.                                                      |

`vercel.json`'s SPA fallback excludes `.well-known` and `robots.txt`, so those are served as the static files from
`public/` (Vite copies `public/` into `dist/`).

## Page features

Every legal page has: an effective and last-updated date, a numbered table of contents (in-page links that do not
disturb the hash router), the list of the other documents, a "Print or save as PDF" button with print styles
(header, footer and navigation hidden; black text), light and dark themes, and a 390px-wide phone layout. The
policy text is a separate lazily loaded chunk, so the login page and signed-in pages do not download it.

## What the Privacy Policy states (keep in sync with the code)

| Topic               | Source of truth                                                                                                                                                                                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data collected      | `api/src/db/schema.ts`, `shared/profile.ts`                                                                                                                                                                                                                           |
| Cookies and storage | `api/src/routes/auth.ts` (session), `api/src/services/oauth-google.ts` (`oauth_state`), `api/src/services/access-requests.ts` (`access_proof`); `src/lib/theme.ts`, `src/hooks/useDisplayZone.ts`, `ScheduleManagerPage` (hour cycle), `AuthContext` (sessionStorage) |
| Session lifetimes   | `SESSION_TTL_*` in `api/src/routes/auth.ts` (24 h users, 72 h admins)                                                                                                                                                                                                 |
| Retention           | [Runbook › Audit log and data retention](RUNBOOK.md) and `shared/access-requests.ts`                                                                                                                                                                                  |
| Sub-processors      | Cloudflare (Workers, D1), Vercel (hosting), Resend (email), Google (optional sign-in)                                                                                                                                                                                 |
| No analytics/ads    | `index.html` CSP (`script-src 'self'`), no tracking packages in `package.json`                                                                                                                                                                                        |

If any of these change (a new cookie, a new provider, a new data field, a different retention period), update
`documents.tsx` in the same change and bump the dates below.

## How to update a policy

1. Edit the text in `src/features/legal/documents.tsx` (or a fact in `legalInfo.ts`).
2. Set `lastUpdated` in `legalInfo.ts` to today's date. Change `effectiveDate` only for a new version that takes
   effect on a new date; for material changes, set it at least 30 days ahead and tell users (in-app notice or email)
   before it takes effect.
3. Update this file's tables if anything moved.
4. Run `npm test -- tests/unit/legal.test.tsx` and commit.

Yearly checklist: renew `Expires` in `security.txt` (the unit test fails once it has passed), update the copyright
year in `legalInfo.ts` and `LICENSE`, regenerate third-party notices, and re-read the sub-processor list.

## Third-party notices

Run `npm run notices` after adding, removing or upgrading packages. It reads `package-lock.json` (no new
dependencies), writes `THIRD_PARTY_NOTICES.md`, and formats it with Prettier. The current tree is mostly MIT,
Apache-2.0 and ISC; the LGPL-3.0 entries are image libraries pulled in by `wrangler` (build tooling only, not shipped
to users).

## License summary

- **All rights reserved.** The code is visible on GitHub; GitHub's terms let people view and fork it on GitHub, and
  nothing more is granted.
- No use, copying, modification, redistribution, hosting, sublicensing or sale without written permission from
  Rahul Adepu. Requests through GitHub.
- No warranty and no liability.
- Third-party packages stay under their own licenses.

## Recommendations for the owner

- Have a lawyer review the documents above, in particular governing law, the liability cap and the DPDP consent
  wording.
- Turn on GitHub **private vulnerability reporting** (repository Settings › Code security) so the link in
  `SECURITY.md` works.
- If you want a monitored contact without exposing your Gmail, consider a dedicated alias (for example on
  `arvostra.com`) later; today the decision is GitHub only.
- If the platform ever processes data at larger scale, publish a named grievance-officer channel as required for
  Significant Data Fiduciaries under the DPDP Act.
