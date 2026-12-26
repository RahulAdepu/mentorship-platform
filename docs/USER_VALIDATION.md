# User validation and user management rules

One rule set, `shared/identity.ts`, is used by the Worker (authoritative) and the web app (instant feedback):
`validatePersonName`, `validateEmailAddress`, `validatePhone`, `parseBulkInvite` and the zod schemas built on them
(`personNameSchema`, `emailSchema`, `phoneSchema`, `inviteUserSchema`; `shared/profile.ts` uses the first three).
`api/src/lib/validate.ts` `normalizeEmail` / `isValidEmail` keep their signatures and delegate here. Tests:
`tests/unit/identity.test.ts` (table-driven), `api/src/routes/users-management.test.ts`, `tests/unit/users-page.test.tsx`,
`api-e2e/api.e2e.test.ts`, `e2e/full/01-users-rbac.spec.ts`.

## Names

Sources: [W3C, Personal names around the world](https://www.w3.org/International/questions/qa-personal-names);
[Falsehoods programmers believe about names](https://www.kalzumeus.com/2010/06/17/falsehoods-programmers-believe-about-names/);
[OWASP Input Validation Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html);
[Unicode UAX #15 normalization](https://unicode.org/reports/tr15/);
[UTS #39 security mechanisms](https://www.unicode.org/reports/tr39/); [Trojan Source (bidi controls)](https://trojansource.codes/).

What the sources say and what we do:

- One full-name field, no first/last split, no required family name (W3C). Mononyms (`Björk`) and single letters
  (`Q`) are accepted; W3C advises against rejecting one-letter names.
- Any script: Unicode letters `\p{L}` and combining marks `\p{M}` (`李小龙`, `محمد`, `Nguyễn Văn A`, `अनन्या`).
- Punctuation real names use: apostrophes `'` and `’`, hyphens `-` and `‐`, periods, commas (`King, Jr.`), middle
  dots `·` (Catalan) and `・` (Japanese). A name may start with an apostrophe (`Gerard 't Hooft`).
- Digits are allowed if the name also has letters. Decision on `X Æ A-12`: **accepted**. California refused it as a
  legal name, but we are not a civil registry and digits do no harm here. Digits-only (`12345`) is rejected.
- Normalised to NFC (UAX #15) so the same name typed two ways (`é` vs `e`+combining acute) is stored the same.
  Not NFKC, which folds meaningful distinctions (OWASP warns about compatibility normalisation).
- Whitespace (tabs, newlines, NBSP, ideographic space) is trimmed and collapsed to single spaces. A leading BOM is
  trimmed like whitespace.
- Rejected, with the offending character in the message: control characters, format characters `\p{Cf}`
  (zero-width space U+200B, word joiner, BOM inside text, soft hyphen, bidi overrides/isolates U+202A–202E,
  U+2066–2069, LRM/RLM; see Trojan Source), symbols and emoji, markup characters (`<`, `>`, `&`, `@`...),
  doubled punctuation (`--`, `..`), a leading/trailing hyphen or comma, and more than 100 characters (code points).
- ZWNJ/ZWJ (U+200C/U+200D) are spelling in Persian and Indic scripts, so they are kept only between two
  letters/marks after a non-Latin letter; anywhere else (e.g. `Ad‍min`) they are rejected as invisible.
- Mixed scripts and confusables (UTS #39) are not blocked: names are display text, never identifiers or login keys
  (the email is). React escapes output, so validation is not our XSS defence (OWASP).
- Display: names never wrap the layout; tables, the drawer and profile header use `truncate` with a `title` tooltip.
- `coercePersonName(raw, fallback)` salvages names from outside sources (Google profile, email local part) by
  dropping disallowed characters; it never throws.

## Emails

Sources: [RFC 5321 §4.5.3.1 (64/254 limits)](https://www.rfc-editor.org/rfc/rfc5321#section-4.5.3.1);
[RFC 5322 §3.4.1 addr-spec / dot-atom](https://www.rfc-editor.org/rfc/rfc5322#section-3.4.1);
[OWASP Email Validation and Verification Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Email_Validation_and_Verification_Cheat_Sheet.html);
[UTS #46 IDNA processing](https://www.unicode.org/reports/tr46/); [RFC 6531 (SMTPUTF8)](https://www.rfc-editor.org/rfc/rfc6531).

- Canonical form (stored and compared): trimmed, NFC, lower-cased, Unicode domain converted to punycode.
  Lower-casing the local part matches the existing `users.email ... UNIQUE COLLATE NOCASE` column (RFC 5321 says the
  local part may be case-sensitive; every mainstream provider ignores case, and we own the comparison policy).
  SQLite NOCASE folds ASCII only, which is safe because the stored form is ASCII.
- Local part: RFC 5322 dot-atom `atext`, at most 64 characters, no leading/trailing/consecutive dots. Quoted local
  parts and non-ASCII local parts (RFC 6531) are rejected: OWASP warns they compare inconsistently, and our mail
  provider path cannot be relied on for SMTPUTF8.
- Domain: at least two labels, each 1–63 of `a-z 0-9 -` without a leading/trailing hyphen, TLD alphabetic (2–63)
  or `xn--` punycode. IP literals are rejected. Whole address at most 254.
- IDN decision: **convert** a raw Unicode domain (`a@bücher.de`) to punycode (`a@xn--bcher-kva.de`) with the WHATWG
  URL parser (UTS #46), as OWASP recommends for comparison; punycode input is accepted as is. A homoglyph domain
  therefore shows as visibly different `xn--` text.
- Plus-addressing (`neha+interviews@gmail.com`) and subdomains are kept. Gmail dots and `+tags` are **not**
  stripped: that rule is Gmail-only, wrong for Google Workspace and other providers, and would merge distinct
  people's accounts (OWASP: avoid provider-specific transformations).
- Duplicate detection is on the canonical form, so `FOUNDER@Test.com` matches `founder@test.com`, including pending
  invites.
- Changing an email (admin) is treated as an identity change (OWASP): uniqueness checked, every session revoked,
  `email_verified` cleared, a pending invite moves to the new address, audited with before/after.

## Phone (profile)

Source: [ITU-T E.164](https://www.itu.int/rec/T-REC-E.164/) (summary:
[Wikipedia](https://en.wikipedia.org/wiki/E.164)): `+`, country code, at most 15 digits.

- Accepts spaces, `-`, `.`, `/`, `(`, `)` for readability; `00` is read as `+`; full-width digits are NFKC-folded.
- Must be international (start with `+` or `00`): a national number is ambiguous, so the message asks for the
  country code. 7–15 digits, country code not starting with 0.
- Stored as `+digits`; displayed grouped for +91 and +1 (`formatPhone`), other numbers as stored. Older stored
  values are shown unchanged until the owner saves the profile again.
- Timezone (profile and invites) must be an IANA zone accepted by `Intl.DateTimeFormat`.

## User management decisions (server-enforced, mirrored by the demo backend)

| Case                                       | Behaviour                                                                                                                                                                                                                                    |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invite an existing address (any case)      | 409 `<email> already has an account (active Candidate).`                                                                                                                                                                                     |
| Invite an address that is a pending invite | Re-sends that invite (200, `inviteResent: true`); role and name unchanged. A second email within 60 s is refused (429)                                                                                                                       |
| Resend invite                              | `POST /api/users/:id/resend-invite`, INVITED only, same 60 s cool-down                                                                                                                                                                       |
| Bulk invite                                | `POST /api/users/invite/bulk`, ≤ 200, one role; each line validated with the single-invite rules; outcome per line (INVITED / RESENT / EXISTS / INVALID)                                                                                     |
| Suspend                                    | Revokes every session in the same D1 batch; OTP and Google sign-in refuse suspended accounts; the auth middleware rejects non-ACTIVE users on every request                                                                                  |
| Suspended user with upcoming bookings      | **Kept**, not cancelled: the confirm dialog and drawer warn with the count, and the response reports `upcomingBookings`. Cancelling has slot-counter, waitlist and email side effects that an admin should choose deliberately from Bookings |
| Reactivate                                 | Back to ACTIVE; someone who never signed in goes back to INVITED                                                                                                                                                                             |
| Yourself                                   | Cannot change your own role, status or email, or remove yourself                                                                                                                                                                             |
| Last active Founder                        | Cannot be demoted, suspended or removed. The guard is inside the UPDATE (`... AND (SELECT COUNT(*) ...) >= 1`) so two admins acting at once cannot both succeed                                                                              |
| Co-Founder vs Founder                      | A Co-Founder cannot change, resend for, or promote to Founder                                                                                                                                                                                |
| Role change                                | Effective on the user's next request (role is read from `users` per request), so sessions need no revocation                                                                                                                                 |
| Delete                                     | No hard delete of real accounts. `DELETE /api/users/:id` only revokes a pending invite (INVITED, never signed in, no FK history); queued invite emails are cancelled. Otherwise 409 "Suspend it instead"                                     |
| Two admins editing                         | Last write wins; every response returns the fresh row and the UI refetches lists, drawer and audit                                                                                                                                           |
| Audit                                      | Invite, resend, bulk invite, role, status, details, revoke and self-profile changes record `before`/`after` in `audit_logs.diff_sanitized`; the drawer shows the account's history                                                           |

Search (`GET /api/users/search`): case-insensitive `LIKE` on email and name with `%`, `_`, `\` escaped; filters
by role and status; sort `newest | oldest | name | email | lastLogin`; pages of 1–100 (default 25); counts per role
and status for all users. Non-ASCII case folding in search is limited to what SQLite `LOWER` does (ASCII).
