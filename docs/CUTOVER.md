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
   npx wrangler d1 execute mentorship-prod --file=scripts/migration-final.sql --remote
   ```
2. **Verify row counts**
   ```bash
   wrangler d1 execute mentorship-prod --command "SELECT 'users' as t, count(*) as n FROM users UNION ALL SELECT 'bookings', count(*) FROM bookings UNION ALL SELECT 'evaluations', count(*) FROM evaluations UNION ALL SELECT 'slots', count(*) FROM interview_slots;" --remote
   ```
3. **Deploy Workers API** — Run the **Deploy Production** workflow (type `DEPLOY`), or:
   ```bash
   npx wrangler d1 migrations apply mentorship-prod --remote
   npx wrangler deploy
   ```
4. **Point the frontend at production** — The Vercel frontend deploys from `main`; its `vercel.json` rewrites currently target the staging Worker. TODO: switch them to the production Worker URL.
5. **Update DNS** — Point the custom domain (if any) to Vercel.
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

The GAS backend and its frontend adapter were removed from `main` after the migration. The last commit that contains them is tagged `sheets-rollback`.

1. **Re-enable GAS web app** — In Apps Script: Deploy → New deployment (or unarchive).
2. **Redeploy the GAS frontend** — In GitHub Actions, run the **Deploy to GitHub Pages (Legacy GAS)** workflow with "Use workflow from" set to the `sheets-rollback` tag. It builds with `VITE_API_MODE=gas` and the `VITE_GAS_WEB_APP_URL` repository secret (check that the secret still holds the `/exec` URL). The tag must be pushed to GitHub first (`git push origin sheets-rollback`).
   - GitHub only offers manual (`workflow_dispatch`) runs for workflows whose file exists on the default branch. If the workflow is not listed, restore the file on `main` first — `git checkout sheets-rollback -- .github/workflows/deploy-ghpages.yml`, commit and push — then run it from the tag. TODO: confirm this once on GitHub before relying on it.
3. **Announce reversal** — Email users: "We've reverted to the previous system while we resolve an issue. No data was lost."
4. **Data reconciliation** — Any writes made to D1 during the cutover window must be manually reconciled to the Sheet if needed.

## Post-Cutover

- **Monitor 48 hours** — Watch `npx wrangler tail` (production Worker) for errors.
- **Archive GAS project** — Don't delete it. Rename to "[ARCHIVED] Mentorship Platform" in Apps Script.
- **Keep the Google Sheet** — Read-only archive. Remove edit access from service accounts.
- **GAS code removed from `main`** — Done; it remains available at the `sheets-rollback` tag for the rollback above.
