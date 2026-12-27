# Cloudflare Free Tier Usage Estimates

Usage projections for a team of **30 users** (1 founder, 2 co-founders, 5 interviewers, 22 candidates) with ~5 Saturday interview sessions per month.

## Workers (Compute)

| Metric           | Estimated | Free Limit    | Usage    |
| ---------------- | --------- | ------------- | -------- |
| Requests/day     | ~500      | 100K/day      | **0.5%** |
| Requests/month   | ~15,000   | 100K/day × 30 | **0.5%** |
| CPU time/request | ~5ms avg  | 10ms/request  | **50%**  |

**Breakdown:** ~15 requests/user/session × 30 users × 1 session/day average. Saturdays peak at ~2,000 requests (bookings + evaluations).

## D1 (Database)

| Metric             | Estimated | Free Limit    | Usage     |
| ------------------ | --------- | ------------- | --------- |
| Rows read/day      | ~2,000    | 5M/day        | **0.04%** |
| Rows written/day   | ~200      | 100K/day      | **0.2%**  |
| Rows read/month    | ~60,000   | 5M/day × 30   | **<0.1%** |
| Rows written/month | ~6,000    | 100K/day × 30 | **<0.1%** |
| Storage            | ~5 MB     | 5 GB          | **0.1%**  |

**Storage breakdown:** ~30 users + ~200 bookings/year + ~200 evaluations + ~1,000 audit logs + ~500 notifications ≈ 2,000 rows at ~2 KB avg = ~4 MB.

## Pages (Frontend Hosting)

| Metric       | Estimated | Free Limit |
| ------------ | --------- | ---------- |
| Requests     | Unlimited | Unlimited  |
| Builds/month | ~20       | 500/month  |
| Sites        | 1         | 100        |

## Resend (Email)

| Metric       | Estimated | Free Limit  | Usage   |
| ------------ | --------- | ----------- | ------- |
| Emails/day   | ~10       | 100/day     | **10%** |
| Emails/month | ~300      | 3,000/month | **10%** |

**Breakdown:** ~5 OTP codes/day + ~5 notifications/day (booking confirmations, assignments, evaluation published).

## Headroom Summary

All resources are at **<15% utilization** on the free tier. The platform can handle **5–10× current load** (150–300 users) before approaching any limit.

## When to Upgrade

| Trigger                  | Symptom                                  | Action                               |
| ------------------------ | ---------------------------------------- | ------------------------------------ |
| >100 concurrent users    | Slower responses, approaching CPU limits | Upgrade to Workers Paid ($5/mo)      |
| >50K requests/day        | 429 errors from rate limits              | Workers Paid                         |
| >5GB D1 storage          | Write failures                           | Workers Paid (includes 10GB)         |
| >100 emails/day          | OTP delivery delays                      | Resend Pro ($20/mo) or switch to SES |
| Need custom domain email | Emails from noreply@yourdomain.com       | Resend + verified domain             |

## Workers Paid Plan ($5/month)

| Resource        | Free     | Paid      |
| --------------- | -------- | --------- |
| Requests        | 100K/day | 10M/month |
| CPU time        | 10ms     | 30s       |
| D1 rows read    | 5M/day   | 25B/month |
| D1 rows written | 100K/day | 50M/month |
| D1 storage      | 5 GB     | 10 GB     |
| R2 storage      | 10 GB    | 10 GB     |

The $5/mo plan supports **1,000+ users** comfortably.

**Weekly R2 backups** ([BACKUPS.md](BACKUPS.md)) stay inside the R2 free tier (10 GB-month storage, 1M Class A and 10M Class B operations a month): 12 backups of a few MB and about 25 writes a week. Each run is split into steps of at most 3,000 rows to stay within the Free plan's 10 ms CPU limit per invocation (not yet measured on Cloudflare: check the `backup_step` / `backup_done` log lines after the first run, and lower `BACKUP_MAX_ROWS_PER_STEP` if invocations hit the CPU limit).
