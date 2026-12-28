# Account merge

When one person ends up with two accounts (invited twice, or signed in once with a personal and once with a work address), the Founder can merge them: pick the account to **keep** and the **duplicate** to remove. Everything the duplicate owns moves to the kept account in one atomic step, the duplicate can no longer sign in, and its old email keeps working as a second sign-in address for the kept account.

Code: `api/src/services/merge.ts` (plan + execution), `api/src/routes/merge.ts` (endpoints), `shared/merge.ts` (shared types and rules), `migrations/0012_account_merge.sql`, `src/features/admin/users/MergeAccountsDialog.tsx` (wizard), `src/services/adapters/localMerge.ts` (demo backend).

## Admin guide

Only the **Founder** sees this (Users and access page).

1. Open **Users and access** and click **Merge accounts** (toolbar), or open a user's details and click **Merge into…** (that user becomes the duplicate).
2. **Choose accounts.** Search for the account to keep (green, labelled _Keep_) and the duplicate to remove (red, labelled _Remove_). Each card shows name, email, role, status, last sign-in, created date and number of bookings. Picked the wrong way round? Click **Swap**. Usually you keep the account the person uses now (most recent sign-in, the address they want).
3. **Review.** Side by side: what stays and what is suspended, the number of records that move per kind, every clash and how it will be resolved, warnings, and the addresses the person will sign in with afterwards. If both accounts have a profile, choose per field which value to keep (pre-selected by the default rule below). If a red box says the accounts _can't be merged yet_, fix that first (e.g. change one account's role) and come back.
4. **Confirm.** Type the duplicate's email exactly (case does not matter) and click **Merge accounts**. If someone changed either account in the meantime, the wizard shows the updated review and asks you to confirm again.
5. **Done.** The success screen lists what moved and the sign-in addresses; **Open …** shows the kept account, whose history now has a _users.merge_ entry and an "Also signs in with" line.

Merged accounts disappear from the Users list, counts and search. Tick **Show merged accounts** to see them (status badge _MERGED_). They cannot be edited, reactivated or merged again.

## What moves

Every column that references `users(id)` has a rule in `USER_FK_RULES` (`api/src/services/merge.ts`). A test (`api/src/services/merge-fk-coverage.test.ts`) reads the schema (`pragma_foreign_key_list`) and fails if a migration adds a users foreign key without a rule, so a new table cannot silently keep data on a merged-away account.

| Data                                                                                 | What happens                                                                                     |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Bookings (as candidate and as interviewer), including past and cancelled ones        | Moved (after clashes are resolved, see below)                                                    |
| Scorecards written / published (`evaluations.interviewer_id`, `published_by`)        | Moved                                                                                            |
| Waitlist entries, slot switch requests (requester, reviewer)                         | Moved                                                                                            |
| Slot assignments (`slot_interviewers`)                                               | Moved; a slot both accounts were assigned to keeps one assignment                                |
| Change requests (requested by / assigned to), demos presented, demo attendee lists   | Moved (attendee lists are de-duplicated)                                                         |
| Access requests (the account a request created, who decided it)                      | Moved                                                                                            |
| Profile                                                                              | Moved if only the duplicate has one; merged field by field if both have one                      |
| Username ([USERNAMES.md](USERNAMES.md))                                              | The kept account's survives; if it has none it takes the duplicate's. The duplicate's is cleared |
| Sign-in aliases the duplicate already had (from an earlier merge)                    | Moved                                                                                            |
| Duplicate's sessions                                                                 | Revoked (signed out everywhere); the rows stay on the duplicate as history                       |
| Duplicate's pending sign-in codes                                                    | Deleted                                                                                          |
| Kept account's sessions, name, role, status, time zone                               | Unchanged                                                                                        |
| Audit entries, `system_settings.updated_by`, queued notifications to the old address | Unchanged (history is never rewritten; queued emails still go to the person's old mailbox)       |

The duplicate row itself is **never deleted** (history still points at it). It is retired: `status = SUSPENDED`, `merged_into_id = <kept id>`, `merged_at`, and its email is replaced by the tombstone `merged+<id>@invalid.local`, which frees the real address.

## Clash rules (applied automatically, shown in the review)

| Clash                                                                             | Resolution                                                                                                                       |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Both hold a confirmed booking in the **same slot**                                | The duplicate's booking is cancelled                                                                                             |
| Both hold confirmed, upcoming bookings at **overlapping times** (different slots) | The duplicate's booking is cancelled                                                                                             |
| Moving would exceed **Max active bookings per candidate** (Settings)              | The kept account's bookings stay; the duplicate's earliest ones fill the remaining room; the rest are cancelled                  |
| An open **slot switch request** involves a booking the merge cancels              | A request made from that booking is cancelled; a swap asked of it expires                                                        |
| Both are **on the waitlist** for the same Saturday                                | The duplicate's entry is cancelled                                                                                               |
| Both are **assigned to the same slot**                                            | The duplicate's assignment is dropped                                                                                            |
| A booking has one account as candidate and the other as interviewer               | Warning only; kept as is (assign another interviewer from Bookings)                                                              |
| Both have a **profile**                                                           | Per field: the kept account's value, unless it is empty and the duplicate's is not. The admin can choose per field in the review |

Cancellations are status changes (`CONFIRMED → CANCELLED`, reason "Duplicate account merged into …"), so the database triggers release the seats and keep `interview_slots.booked_count` right; the merge never writes `booked_count`. No cancellation email is sent (the person is the same, and they keep the other booking).

**Blockers** (the merge is refused until resolved): the same account twice; the duplicate is a Founder; the duplicate is the signed-in admin; the roles differ; either account was already merged; both accounts wrote a scorecard for the same interview (scorecards are never merged automatically).

## Sign-in with the old email (aliases)

The duplicate's old address is stored in `user_email_aliases` for the kept account. Email-code (OTP) and Google sign-in look an address up in `users.email` first, then in the aliases (`api/src/services/email-aliases.ts`), so signing in with the old address lands on the kept account. The code is sent to the address typed (the person's old mailbox).

An address is unique across `users.email` and the aliases, case-insensitively: database triggers refuse an alias that is some account's email and an account email that is an alias (`EMAIL_IS_ALIAS`), and the API answers invites or email changes to an alias with a clear 409 ("… is a sign-in address of … (from an account merge)"). To give the address to someone else, the alias has to be removed by hand (Runbook).

Every place that asks "does this address already have an account?" treats an alias as one: invites (single and bulk), email changes in the user drawer, and the access-request flow (the code step, submit and approve; see [ACCESS_REQUESTS.md](ACCESS_REQUESTS.md)). Someone using an alias address on the access-request form is told they already have an account, and approving a request whose address became an alias after it was filed closes it without creating an account.

## Security and permissions

- **Founder only** (`users.merge`), server-enforced; Co-Founders, Interviewers and Candidates get 403 and do not see the button. Decision: merging moves another person's records and cannot be undone, so it sits with ownership-level permissions, even for two Candidate accounts.
- **Same role required.** Decision: rather than picking a resulting role inside the merge, the admin first changes one account's role with the normal (audited) role change, then merges. This keeps role changes in one place with their own rules.
- A Founder account is never merged away, and nobody can merge away the account they are signed in with.
- Typed confirmation of the duplicate's email; the server checks it too.
- **Optimistic concurrency:** the preview returns each account's `version` (`updated_at`); the merge must send both back. If either account changed (a sign-in, a rename, a status change) the merge answers **409** with a fresh preview. Inside the batch, the first statement inserts the `account_merges` row only if both versions still match and neither account is merged (otherwise it violates NOT NULL and the whole batch rolls back), and `UNIQUE(account_merges.remove_id)` makes a double merge impossible. Two merges involving the same account at once: exactly one succeeds.
- **Atomic:** all changes run in one D1 batch (one transaction): all or nothing.
- Audit: one **CRITICAL** `users.merge` entry on each account (kept and removed) with before/after, counts per kind, the ids of every moved row, cancelled bookings / waitlist entries / switch requests, the profile choices and the aliases. The same summary is stored in `account_merges.summary`, which is not subject to audit retention.
- Ids are validated; table and column names in the generated SQL come only from the fixed rule list.

## Limits and notes

- No email is sent to the person about the merge (optional in the brief; not implemented to keep the notification templates unchanged). Tell them directly if useful.
- Calendar events of bookings cancelled by the merge are not deleted automatically.
- The demo backend (local mode) seeds a duplicate pair to try it: **Ananya Verma** `candidate@example.com` and `ananya.verma.work@example.com`.

## Why there is no undo, and manual recovery

An automatic undo would have to split records that are now indistinguishable (new bookings or scorecards made after the merge belong to the kept account) and restore cancelled bookings whose seats may be taken. So the merge is final and asks for typed confirmation. If a merge was a mistake, recover by hand from the record (staging shown; take a backup first: `npx wrangler d1 export mentorship-staging --env staging --remote --output backup.sql`):

1. Find the merge: `SELECT id, keep_id, remove_id, removed_email, summary FROM account_merges ORDER BY created_at DESC LIMIT 5;` (the `users.merge` audit entries carry the same summary).
2. Remove the alias and restore the duplicate's address and status (the alias must go first, or the trigger refuses the email):
   `DELETE FROM user_email_aliases WHERE email = '<removed_email>';`
   `UPDATE users SET email = '<removed_email>', status = 'ACTIVE', merged_into_id = NULL, merged_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = '<remove_id>';`
3. Move rows back using `summary.movedIds` (per `table.column`), e.g. for bookings:
   `UPDATE bookings SET candidate_id = '<remove_id>' WHERE id IN (SELECT value FROM json_each('<json array from movedIds["bookings.candidate_id"]>'));` — repeat for each key. For `slot_interviewers` the ids are slot ids (`UPDATE slot_interviewers SET interviewer_id = '<remove_id>' WHERE interviewer_id = '<keep_id>' AND slot_id IN (...)`).
4. A moved profile: `UPDATE user_profiles SET user_id = '<remove_id>' WHERE user_id = '<keep_id>';` only if `summary.profile.mode` is `move`; a field-merged profile cannot be split (the duplicate's original values are gone; re-enter them).
5. Cancelled bookings (`summary.cancelledBookingIds`) stay cancelled; re-book from Bookings if the seats are still free (never edit `booked_count`).
6. Record what you did: `DELETE FROM account_merges WHERE id = '<merge id>';` and note it in the change log. The duplicate signs in again with its own address.

## API

| Method & path                                                                                                  | Body / query                                                                      | Result                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/users/merge/preview?keep=<id>&remove=<id>` (also `POST /api/users/merge/preview {keepId, removeId}`) | —                                                                                 | `MergePreviewDTO`: both accounts (with `version`), `canMerge`, `blockers`, `conflicts`, `moves`, `profile.fields`, `signInEmailsAfter`, `sessionsToRevoke`, `warnings` |
| `POST /api/users/merge`                                                                                        | `{ keepId, removeId, confirmEmail, keepVersion, removeVersion, profileChoices? }` | `MergeResultDTO`; 409 `CONFLICT` with `error.details.preview` when an account changed; 409 when a blocker applies; 400 when the email does not match                   |

`GET /api/users` and `GET /api/users/search` skip merged accounts unless `showMerged=1`; their DTOs carry `mergedIntoId` / `mergedAt` only for merged accounts. `GET /api/users/:id/detail` returns `aliases`.
