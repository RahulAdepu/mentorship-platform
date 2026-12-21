# Cutover Plan: Google Sheets → Cloudflare D1

## Timeline

| Phase           | When         | Duration |
| --------------- | ------------ | -------- |
| Announce freeze | T-48h        | —        |
| Final data sync | T-2h         | ~30 min  |
| Deploy & switch | T-0          | ~15 min  |
| Smoke tests     | T+0          | ~30 min  |
| Monitoring      | T+0 to T+48h | passive  |
| Confirm stable  | T+48h        | —        |

## Pre-Cutover

1. **Announce freeze** — 48 hours before cutover, email all users: "No new bookings or evaluations from [datetime]. The platform will be briefly offline for a backend upgrade."
2. **Verify staging** — Run the full smoke test suite against `staging` and confirm all features work.
3. **Back up the Google Sheet** — File → Make a copy. Keep the original untouched.
4. **Prepare secrets** — Ensure all `wrangler secret` values are set in production:
   - `SESSION_SECRET`, `OTP_PEPPER`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
   - `RESEND_API_KEY`, `FOUNDER_EMAIL`

## Cutover Steps

1. **Final data sync**
   ```bash
   npx tsx scripts/migrate-sheets-to-d1.ts \
     --credentials service-account.json \
     --spreadsheet-id <SHEET_ID> \
     --output scripts/migration-final.sql
   # Review the validation report
   wrangler d1 execute mentorship-prod --file=scripts/migration-final.sql --env production
   ```
2. **Verify row counts**
   ```bash
   wrangler d1 execute mentorship-prod --command "SELECT 'users' as t, count(*) as n FROM users UNION ALL SELECT 'bookings', count(*) FROM bookings UNION ALL SELECT 'evaluations', count(*) FROM evaluations UNION ALL SELECT 'slots', count(*) FROM interview_slots;" --env production
   ```
3. **Deploy Workers API**
   ```bash
   wrangler deploy --env production
   ```
4. **Deploy Pages frontend** — Merge to `main` and let GitHub Actions deploy, or:
   ```bash
   npm run build
   npx wrangler pages deploy dist --project-name mentorship-platform
   ```
5. **Update DNS** — Point the custom domain (if any) to Cloudflare Pages.
6. **Disable GAS web app** — In Apps Script: Deploy → Manage deployments → Archive the web app deployment.

## Smoke Tests

Run each within 15 minutes of cutover:

- [ ] Sign in with founder email (OTP flow)
- [ ] Sign in with Google (if enabled)
- [ ] View admin dashboard — users list loads
- [ ] Generate Saturday slots for next week
- [ ] Book an interview as a candidate
- [ ] Cancel the booking
- [ ] Assign an interviewer to a booking (admin)
- [ ] Submit an evaluation scorecard
- [ ] Publish the evaluation
- [ ] Run a date-range report
- [ ] Export bookings CSV
- [ ] Check email delivery (booking confirmation)

## Rollback Plan

If critical issues are found within 48 hours:

1. **Re-enable GAS web app** — In Apps Script: Deploy → New deployment (or unarchive).
2. **Switch frontend env** — Set `VITE_API_MODE=gas` and `VITE_GAS_WEB_APP_URL` back to the GAS URL. Rebuild and deploy Pages.
3. **Announce reversal** — Email users: "We've reverted to the previous system while we resolve an issue. No data was lost."
4. **Data reconciliation** — Any writes made to D1 during the cutover window must be manually reconciled to the Sheet if needed.

## Post-Cutover

- **Monitor 48 hours** — Watch `wrangler tail --env production` for errors.
- **Archive GAS project** — Don't delete it. Rename to "[ARCHIVED] Mentorship Platform" in Apps Script.
- **Keep the Google Sheet** — Read-only archive. Remove edit access from service accounts.
- **Remove old GitHub Pages workflow** — Delete `.github/workflows/deploy.yml` for the GAS-based frontend if present.
