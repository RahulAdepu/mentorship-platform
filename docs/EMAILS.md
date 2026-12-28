# Emails

Every email the platform sends, how they are written, and how to add or preview one. The sender is
`noreply@mail.arvostra.com` (set by `EMAIL_FROM`, see DEPLOYMENT.md). Emails are plain content changes only:
when they are sent, to whom, the template ids and the retry queue are described in
[ARCHITECTURE.md](ARCHITECTURE.md) and [ACCESS_REQUESTS.md](ACCESS_REQUESTS.md).

## Every email

| Template / trigger                                     | Recipient                         | Subject                                                            | Purpose                                           |
| ------------------------------------------------------ | --------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------- |
| Sign-in code (`POST /auth/request-otp`)                | The person signing in             | Your Mentorship Platform verification code                         | One-time 6-digit code, 10 minutes                 |
| Access-request code (`POST /auth/access-request/code`) | The person asking for access      | Confirm your email to request access                               | Proves the address; cannot sign in                |
| Already has an account (same endpoint)                 | That address                      | You already have an account                                        | Tells them to sign in; no code                    |
| `access_request.approved`                              | The requester                     | You're in! Your access to the Mentorship Platform was approved     | Approved, how to sign in                          |
| `access_request.denied`                                | The requester                     | An update on your request to join the Mentorship Platform          | Declined, optional shared note, retry date        |
| `access_request.digest` (hourly)                       | Founders and Co-Founders          | N access request(s) waiting for review                             | Pending count, link to review page                |
| `user.invited`                                         | An invited user                   | You have been invited to the Mentorship Platform                   | Account created, how to sign in                   |
| `booking.confirmed`                                    | Candidate; interviewer            | Interview confirmed: <time> (interviewer: with candidate name)     | Booking details, what to prepare, reschedule link |
| `booking.rescheduled`                                  | Candidate; interviewer            | Interview moved: <time>                                            | The new time                                      |
| `booking.cancelled`                                    | Candidate; interviewer (released) | Interview cancelled: <time> / Interview removed from your schedule | Cancelled or moved away; book again               |
| `booking.reminder` (about 2 hours before)              | Candidate; interviewer            | Reminder: your interview starts at <time>                          | Heads-up; skipped if the booking changed          |
| `interviewer.assigned` (manual or auto assignment)     | The interviewer                   | Interview assigned: <candidate>, <time>                            | A new interview on their schedule                 |
| `waitlist.offered`                                     | Waitlisted candidate              | An interview seat may be available                                 | Book the seat before it expires                   |
| `switch.rejected`                                      | The requesting candidate          | Your slot switch request was not approved                          | Original time stands                              |
| `swap.requested`                                       | The candidate asked to swap       | Another candidate asked to swap interview slots with you           | Accept or decline before the cut-off              |
| `swap.declined`                                        | The requesting candidate          | Your slot swap request was declined                                | Original time stands                              |
| `evaluation.published`                                 | The candidate                     | Your interview feedback is ready                                   | Feedback is available                             |
| `ops.backup_failed`                                    | Admins                            | Database backup failed                                             | Open Tech Ops > Backups                           |
| Any other template id                                  | The row's recipient               | Notification: <template>                                           | Fallback, so nothing is silently dropped          |

Booking emails show the time in IST and, when different, the recipient's own zone ("Your time"), the
duration, the interviewer (or "To be assigned") and a link to the app.

## Voice

- Warm, upbeat, a little playful ("You're in.", "Locked in", "No stress"), never sarcastic at the reader.
- Professional first: the subject and the first lines say what happened, when, and what to do.
- At most one or two emoji per email, never in place of meaning. No memes, no confusing slang.
- Security emails (codes, "someone used your address", invites): clarity first, light tone. The code is big,
  monospaced and near the top; the expiry and the "if this was not you, ignore this" line always stay.
- Never publish an email address. The footer is only the "why you got this" line and a link to the app (no credit line).
- Keep subject prefixes stable (`Interview confirmed`, `Reminder:`, ...): the e2e tests and inbox filters rely on them.
- Subject is the main point; the preheader is the next most useful fact, never a repeat. At most one exclamation mark. Humour lives in headings and sign-offs, never in facts or instructions.
- Booking emails: a one-line intro, then the bold details, a CTA with a specific verb, a "Reschedule or cancel" link and at most 3 "How to prepare" bullets, plus "Add to calendar" (see below).

## The layout helper

`api/src/services/email-layout.ts` is the only place that produces HTML. A template builds an
`EmailContent` (subject, preheader, heading, greeting, intro paragraphs, optional code, label/value rows,
callout note, tips list, one CTA button, outro, footer reason) and calls `renderEmail`, which returns
`{ subject, text, html }`.

- Single-column table layout, inline CSS, max width 560px, rounded card, pill button in the brand blue
  (`#1e71ac`, white text). Colours come from [THEME.md](THEME.md).
- A hidden preheader gives the inbox preview line.
- Dark mode via `prefers-color-scheme` in a `<style>` block; clients that ignore it show the light colours.
- Every value is escaped by the helper; links must be http(s) or they are dropped. Never build HTML in a template.
- The plain-text part is generated from the same content (`Label: value` rows, `Button label: url`).

Templates live in `booking-email.ts` (booking emails), `access-requests.ts` (approved, denied, digest) and
`system-emails.ts` (codes, already-has-account, generic notifications).

## Preview

```
EMAIL_PREVIEW_DIR=./tmp-emails npx vitest run api/src/services/email-templates.test.ts
```

writes every email as `<name>.html` and `<name>.txt` into that folder. Open the HTML files in a browser
(and in dark mode) to check them.

## Add a new email

1. Add a render function that returns `renderEmail({...})` in the right file above.
2. For a queued notification, add the template id to the switch in `renderNotification`
   (`routes/notifications.ts`) or to `genericContent` in `system-emails.ts`.
3. Add it to `allEmails()` in `email-templates.test.ts` (it then gets the escaping, link and text checks).
4. Add a row to the table above.

## Add to calendar

Emails about a confirmed interview (`booking.confirmed`, `booking.rescheduled`, `interviewer.assigned`) offer three ways to
save it, built in `api/src/services/calendar.ts` (pure functions, RFC 5545):

| Option                     | How                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| **Add to Google Calendar** | Link under the button: opens Google Calendar with title, time and app link filled in.         |
| **Add to Outlook**         | Link under the button: opens Outlook on the web (outlook.live.com) the same way.              |
| **invite.ics**             | Attached file for Apple Calendar, Outlook desktop and other apps; includes a 30-minute alert. |

- Candidates see the event as "Mentorship interview with <interviewer>" (or just "Mentorship interview" before one is
  assigned); interviewers see "Mentorship interview: <candidate>".
- The file's UID is the booking id. A `booking.cancelled` email attaches `cancel.ics` (METHOD:CANCEL, same UID), which
  removes the event in apps where it was added from our invite.
- An email about a booking that has since been moved or cancelled does not offer to add the old time.
- Attachments go to Resend as base64 (`attachments` on `sendEmail`); the plain-text part lists the links too.
- Tests: `api/src/services/calendar.test.ts`, `api/src/services/email-templates.test.ts`.

## Brand logo and sender picture

- Every HTML email starts with the logo and "Mentorship Platform". The logo is `public/brand/email-logo.png` (96 px PNG,
  shown at 32 px), loaded from the app site (`<APP_URL origin>/brand/email-logo.png`). Without an app URL only the name is
  shown. `public/brand/logo-512.png` is the same mark at 512 px.
- The round picture next to the sender in Gmail is **not** part of the email. Gmail shows the profile photo of the Google
  account that owns the sender address. To set it (free):
  1. Make `noreply@mail.arvostra.com` able to receive mail: Cloudflare dashboard → arvostra.com → Email → Email Routing →
     enable it for the `mail.arvostra.com` subdomain and add a rule forwarding `noreply@mail.arvostra.com` to your inbox.
     Resend's DNS records (DKIM `resend._domainkey.mail`, the `send.mail` MX/SPF) are separate and stay as they are.
  2. Create a Google account at accounts.google.com → Create account → "Use my current email address instead" →
     `noreply@mail.arvostra.com`, and confirm the code that arrives through the forward.
  3. In that account, set the profile picture to a square brand image (a 1024 px version without rounded corners works best,
     since Google crops it to a circle). Gmail recipients see it within a day or so.
- BIMI (the verified logo with a blue tick) needs DMARC enforcement and a paid VMC/CMC certificate, so it is not used.
