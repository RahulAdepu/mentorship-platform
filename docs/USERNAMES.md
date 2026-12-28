# Usernames

Candidates see each other only by a username each person chooses, shown as `@tony_dev`. Real names are never shown to
other candidates.

Code: `shared/username.ts` (rules and messages), `api/src/routes/me.ts`, `requireUsername` in
`api/src/routes/bookings.ts`, `src/features/profile/` and `src/features/auth/ProtectedRoute.tsx`. The in-browser
local adapter (`src/services/adapters/`) mirrors the server rules.

## Rules

- 3–15 characters (short, like X/Twitter's limit): letters a–z, digits and `_` only, starting with a letter. Plain
  ASCII keeps look-alike letters from other alphabets out. Surrounding spaces are ignored. A name chosen before the
  limit dropped from 20 to 15 stays valid and can be saved again; a new one must fit 15.
- Unique, ignoring case: `Tony_Dev` and `tony_dev` are the same name. The casing you type is stored and shown.
- Reserved: `admin`, `administrator`, `support`, `staff`, `founder`, `cofounder`, `co_founder`, `interviewer`,
  `mentor`, `system`, `root`, `null`, `undefined`, `me`, `you`, `anonymous`, `another_candidate`, and anything that
  starts with `admin` or `support`. One list, in `shared/username.ts`.
- No bare brand names: a name that, without underscores and trailing digits, is only `github`, `gitlab`, `bitbucket`,
  `kubernetes`, `k8s`, `docker`, `terraform`, `hashicorp`, `helm`, `ansible`, `jenkins`, `argocd`, `prometheus`,
  `grafana`, `datadog`, `openshift`, `redhat`, `linux`, `aws`, `amazon`, `azure`, `microsoft`, `gcp`, `google`,
  `cloudflare`, `vercel`, `oracle` or `ibm` is refused ("A brand name on its own can't be a username. Add your own
  touch, like k8s_ram."), so no one looks like an official account. Inside a longer name they are fine: `k8s_ram`,
  `github_ram`.

## Suggestions

The username field (on **Choose your username** and in My profile while a change is allowed) shows six ideas as chips,
with **More ideas** for a fresh set. A tap fills the field; the person can edit it or type their own, then saves as
usual.

- Up to three use the first name: the first word of the full name, accents removed, letters a–z only, at most 8
  letters (`devops_ram`, `ram_on_k8s`, `kube_ram`, `ram_the_pilot`, `ram_helm42`). With fewer than 2 usable letters
  (a name in another script, an initial) all six are random.
- The rest are random DevOps and cloud words: `calm_pipeline`, `yaml_ninja`, `zen_infra`. The words are nicknames and
  general terms (k8s, kube, helm, pod, yaml, cloud, infra, pipeline, sre, terraform, gitops, cicd and more), always
  as part of a name.
- All lowercase, 15 characters at most, and every one passes the rules above.
- The server leaves out names already taken in any casing, so a picked idea saves unless someone takes it at the same
  moment.
- Word lists and the generator: `shared/username-suggestions.ts`.

## When it is required

Every **candidate** must choose one: right after sign-up, or at the next sign-in for accounts that existed before
usernames. Staff (Founder, Co-Founder, Interviewer) are not required to have one and are never asked.

**The screen.** Until a candidate has a username, every signed-in page shows only **Choose your username**, with the
format hint, the server's answer and **Sign out**. The public legal pages stay available. After saving, the candidate
lands on their home page.

**On the server.** Creating a booking, rescheduling, joining the waiting list and creating a switch request (swap or
admin) without a username are refused with `USERNAME_REQUIRED`. Cancelling is never blocked, and staff acting for a
candidate are not stopped.

## Changing it

**My profile › Username**, at most once every 30 days. The first choice does not count, and neither does changing only
the casing (the API allows that at any time). While locked, the page shows "You can change your username again on
{date}." (date in IST) and the field is disabled.

## What others see

| Viewer    | Sees                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------- |
| Candidate | `@username` on a booked slot ("Booked by @tony_dev") and in swap requests. Never a name or email.    |
| Staff     | Real names. The Users list has a **Username** column; every switch request row shows "Name (@user)". |

A holder who has not chosen a username yet (an existing account that has not signed in since) shows as **Booked**.
Screens then use neutral words: "Ask the holder to swap", "Swap request sent.", "Another candidate wants to swap…",
"Swap with another candidate".

## Clearing a username

A Founder can remove a username that should not be shown (offensive, a real name, someone else's name): **Users and
access › Details › Clear username**, after a confirmation. Co-founders cannot.

- The person has no username again. Their next visit shows "Choose your username", and they cannot book, reschedule,
  join a waitlist or ask for a swap until they choose one.
- Their 30-day date is kept, so clearing never gives them an extra early change. Their first new choice is allowed
  at once; changing it again waits for that date.
- The old name is free for anyone, including them. If they pick it again, clear it again.
- Bookings and open swap requests are not changed. Until a new name is chosen, other candidates see **Booked**.
- No email is sent. The change is audited as `users.clearUsername` (CRITICAL) with the old name.

## Account merge

The kept account's username survives. If it has none and the duplicate has one, the kept account takes it, with its
30-day date. The duplicate's username is cleared, which frees it. See [Account merge](ACCOUNT_MERGE.md).

## API

| Route                                | Who       | Body / result                               |
| ------------------------------------ | --------- | ------------------------------------------- |
| `PUT /api/me/username`               | Signed in | `{ username }`, returns your account        |
| `GET /api/me/username/suggestions`   | Signed in | `{ suggestions: string[] }`, six free ideas |
| `POST /api/users/:id/clear-username` | Founder   | none, returns the account                   |

Your own `username` and `usernameChangeableAt` (`null` = it can change now) come with your account from
`GET /auth/session` and `POST /auth/verify-otp`. The admin user list and search include them too.

| Error               | Status | When                                                                                                                                            |
| ------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR`  | 400    | "Choose a username.", "Usernames are 3–15 characters.", "… must start with a letter.", "… only letters, digits and \_.", reserved or bare brand |
| `CONFLICT`          | 409    | "That username is taken."; "You can change your username again on {date}."; "Your username just changed. Refresh and try again." (a race)       |
| `USERNAME_REQUIRED` | 409    | "Choose a username before booking."                                                                                                             |

Every set or change is audited as `profile.usernameSet`; a Founder clearing one as `users.clearUsername`. Clearing
refuses: `FORBIDDEN` (not a Founder), `NOT_FOUND`, `CONFLICT` ("This account has no username to clear.", a merged account,
or "The username just changed. Refresh and try again.").

## Data

Migration `0014_usernames.sql` adds `users.username` and `users.username_changed_at`, both `TEXT NULL`, and a unique
index on `username COLLATE NOCASE` where it is set. The index, not a pre-check, decides duplicates, so two people
asking for one name at the same moment cannot both get it.
