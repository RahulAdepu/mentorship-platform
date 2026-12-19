# Deployment Guide

## 1. Backend (Private Google Sheet + Google Apps Script)

1. Create a **new private Google Sheet** (do **NOT** enable link sharing / "Anyone with the link"). Copy its Spreadsheet ID from the URL.
2. Open [script.google.com](https://script.google.com) → **New project**.
3. Copy all files from `backend/gas/` into the project:
   - `appsscript.json` (enable *Show "appsscript.json" manifest file* in Project Settings)
   - `Config.gs`, `Security.gs`, `Rbac.gs`, `SheetsRepo.gs`, `BookingService.gs`, `Setup.gs`, `Code.gs`
4. Open **Project Settings → Script Properties** and add:
   - `SPREADSHEET_ID`: your private Sheet ID
   - `OTP_PEPPER`: random 32+ char secret string
   - `FOUNDER_EMAIL`: primary Founder's verified email address
   - `APP_ENV`: `production`
5. In the Apps Script editor, select `initializeDatabase` (`Setup.gs`) and click **Run** once to create all 15 tabs, default settings, and bootstrap the Founder account.
6. Click **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone** (application-layer auth enforces tokens + RBAC on every protected route)
7. Copy the deployed `/exec` URL.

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

> **Never** place Spreadsheet IDs, peppers, tokens, or credentials in `.env` or frontend code.
