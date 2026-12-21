# Deployment Guide

## 1. Backend (Private Google Sheet + Google Apps Script)

1. Create a **new private Google Sheet** (do **NOT** enable link sharing / "Anyone with the link"). Copy its Spreadsheet ID from the URL.
2. Open [script.google.com](https://script.google.com) → **New project**.
3. Copy all files from `backend/gas/` into the project:
   - `appsscript.json` (enable _Show "appsscript.json" manifest file_ in Project Settings)
   - every `.gs` file: `Config`, `Security`, `Rbac`, `SheetsRepo`, `BookingService`, `AdminService`, `EvaluationService`, `OpsService`, `NotificationService`, `ReportService`, `Setup`, `Code`
4. Open **Project Settings → Script Properties** and add:
   - `SPREADSHEET_ID`: your private Sheet ID
   - `OTP_PEPPER`: random 32+ char secret string
   - `FOUNDER_EMAIL`: primary Founder's verified email address
   - `APP_ENV`: `production`
   - `APP_URL` (optional): the frontend address, added to emails
   - `CALENDAR_ID` (optional): a calendar to use instead of your main one
5. In the Apps Script editor, select `initializeDatabase` (`Setup.gs`) and click **Run** once. Approve the permissions Google asks for (Sheets, email, calendar, triggers). This creates all 15 tabs, default settings, the Founder account, and two triggers: notification delivery every 5 minutes and a daily cleanup of expired sign-in data. Running it again is safe.
6. Click **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone** (application-layer auth enforces tokens + RBAC on every protected route)
7. Copy the deployed `/exec` URL.

To update the backend later, replace the changed files, then use **Deploy → Manage deployments → Edit → New version** so the URL stays the same. Run `initializeDatabase` again if `Setup.gs` changed.

## 2. Frontend Static Hosting

### Vercel

1. Import repository with root `mentorship-platform`.
2. `vercel.json` is preconfigured with SPA rewrites and security headers (`CSP`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`).
3. Add **public** Environment Variables only:
   - `VITE_API_MODE=gas`
   - `VITE_GAS_WEB_APP_URL=<your deployed GAS /exec URL>`
   - `VITE_APP_ENV=production`

### GitHub Pages

1. `vite.config.ts` uses `base: './'` and `HashRouter`, so subpath hosting works cleanly.
2. Build with `npm run build` and publish `dist/`.
3. Meta CSP and referrer tags in `index.html` cover browsers where custom HTTP headers cannot be set on GitHub Pages.

## 3. Smoke Checks After Deployment

Use real inboxes you control.

1. Sign in as the Founder. The code should arrive by email, and the yellow "Local Dev Adapter" banner should be gone.
2. Invite one interviewer and one candidate, and sign in as each.
3. Generate a Saturday, book a slot as the candidate, and assign the interviewer.
4. In **Tech Ops → Notifications**, press **Deliver now**. Check that the emails arrive and the calendar invite lists both people.
5. Reschedule the booking and deliver again. The old event should disappear and a new one appear.
6. Cancel the booking and confirm the seat is free again.
7. Close bookings in **Settings**, then confirm the candidate cannot book.
8. Open **Apps Script → Triggers** and confirm both triggers are listed without errors.

> **Never** place Spreadsheet IDs, peppers, tokens, or credentials in `.env` or frontend code.
