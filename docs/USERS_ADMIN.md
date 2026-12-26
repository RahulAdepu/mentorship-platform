# Users page (admin)

**Users & RBAC Management** (`/admin/users`, Founder and Co-Founder) has two tabs at the top. The selected tab is
kept in the address (`/#/admin/users?tab=audit`), so it can be linked or bookmarked and stays selected after a
reload. The tabs are keyboard accessible: Tab moves into the tab list, the left and right arrow keys switch tabs.

| Tab                | Address                  | What it shows                                                                          |
| :----------------- | :----------------------- | :------------------------------------------------------------------------------------- |
| **Users**          | `/admin/users` (default) | The people list: counts, filters, invite, bulk invite, merge, details, role and status |
| **Identity audit** | `/admin/users?tab=audit` | The audit trail narrowed to identity and access events                                 |

The **Identity audit** tab is shown only to roles with `audit.view` (Founder, Co-Founder; see
[RBAC_MATRIX.md](RBAC_MATRIX.md)). Anyone else opening `?tab=audit` sees the Users tab.

## Users tab

Unchanged behaviour: status and role count chips, search, role, status and sort filters, "Show merged accounts",
the paged list (table on desktop, cards on phones), Details drawer, Resend invite, Transfer ownership,
Suspend / Reactivate, role changes with confirmation, **Invite user**, **Bulk invite**
([USER_VALIDATION.md](USER_VALIDATION.md)) and **Merge accounts** ([ACCOUNT_MERGE.md](ACCOUNT_MERGE.md)). The
Refresh, Merge, Bulk invite and Invite buttons appear only on this tab.

The old "Recent Identity Audit Events" card at the bottom of the page was replaced by the Identity audit tab.

## Identity audit tab

The same audit panel as **Operations > Audit** (`src/features/ops/AuditLogPanel.tsx`), limited to these action
areas (`IDENTITY_AUDIT_SCOPE` in `src/features/admin/users/userUi.ts`):

| Area         | Examples                                                                                      |
| :----------- | :-------------------------------------------------------------------------------------------- |
| `auth.`      | Sign-in, sign-out                                                                             |
| `users.`     | Invite, resend or revoke invite, role change, suspend / reactivate, name or email edit, merge |
| `user.`      | First Founder bootstrap                                                                       |
| `ownership.` | Primary ownership transfer                                                                    |
| `profile.`   | Profile edits by the person, automatic time zone updates                                      |
| `request.`   | Access requests submitted, approved, denied ([ACCESS_REQUESTS.md](ACCESS_REQUESTS.md))        |

Bookings, evaluations, settings, slots, emails and the rest are not shown here; they stay on Operations > Audit.

Each row shows the importance badge (Critical, High, Medium; levels in
[RUNBOOK.md](RUNBOOK.md#audit-log-and-data-retention)), when (in your display zone), who, the action code and the
summary. On phones each row stacks into a card.

Filters:

- **Importance** chips: All, Critical, High, Medium.
- **Action**: "All actions" (the whole identity scope), an area ("People: any") or one action. Only identity
  actions are offered.
- **From / To (UTC day)**: inclusive dates; a reversed range is refused without querying.
- **Clear filters** resets everything to the whole scope.

There is no Record filter on this tab: the scope already decides which records appear. Pages of 50, newest first,
with **Newer** / **Older**. Loading, empty ("No audit entries yet" / "No matching entries") and error (with Retry)
states come from the shared panel.

## API

The tab calls `GET /api/users/audit?action=auth.,users.,user.,ownership.,profile.,request.&limit=50`. `action`
accepts a comma list of up to 10 exact actions or prefixes ending in a dot and matches any of them; each item is
validated like a single action, and the list combines with `severity`, `from`, `to` and the keyset cursor. See
[API_CONTRACT.md](API_CONTRACT.md) (`api/src/services/audit-query.ts`). The local demo backend filters the same way.

## Tests

- `tests/unit/users-page.test.tsx`: tabs, `?tab=audit` in the URL, reload, keyboard, only identity events, card gone.
- `tests/unit/audit-log-panel.test.tsx`: `actionScope`, hidden Record filter, local adapter comma lists.
- `api/src/routes/users-audit-filters.test.ts`: comma lists, paging with a list, malformed lists (400).
- `e2e/full/01-users-rbac.spec.ts` and `e2e/full/10-responsive.spec.ts` (`/admin/users?tab=audit` at 1280 and 390px).
