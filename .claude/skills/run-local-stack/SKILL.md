---
name: run-local-stack
description: Start the mentorship platform locally against the real API - Cloudflare Worker on a local D1 database, the mail sink that stands in for Resend, and Vite proxying /api, /auth and /health - then sign in by reading the one-time code from the sink and stop only what you started. Use when asked to run, start, try or debug the app end to end on this machine, or to read login codes and notification emails locally.
---

# Run the local stack

Three processes, same wiring as `playwright.full.config.ts` (the full e2e suite):

| Process   | Port | Command                                                      |
| --------- | ---- | ------------------------------------------------------------ |
| Mail sink | 8794 | `node e2e/full/mail-sink.mjs`                                |
| Worker    | 8793 | `node e2e/full/start-worker.mjs`                             |
| Vite      | 5173 | `npx vite --config vite.e2e.config.ts` (with env vars below) |

The Worker's inspector uses port 9293. The `api-e2e/run.ps1` suite uses different ports (Worker 8791, sink 8792), so the two can run side by side.

## Before you start

- **Node >= 22** (`node -v`). Wrangler fails on older versions.
- **Windows: work in `R:\Website\mentorship-platform` with an uppercase `R`**, from PowerShell. Git Bash's `/r/...` gives a lowercase `r:` path, Vite/Vitest load modules twice and tests fail with "No test suite found".
- Check the ports are free: `Get-NetTCPConnection -LocalPort 8793,8794,5173 -State Listen -ErrorAction SilentlyContinue`. If something already listens there, it is not yours: don't kill it, ask or use other ports.

## Start

Start each one as a background process and keep its process id. From PowerShell in the repo root:

```powershell
$sink   = Start-Process node -ArgumentList 'e2e/full/mail-sink.mjs' -PassThru -NoNewWindow
$worker = Start-Process node -ArgumentList 'e2e/full/start-worker.mjs' -PassThru -NoNewWindow
$env:VITE_API_MODE = 'd1'; $env:VITE_API_URL = ''; $env:VITE_APP_ENV = 'development'
$vite   = Start-Process npx.cmd -ArgumentList 'vite','--config','vite.e2e.config.ts' -PassThru -NoNewWindow
```

What `start-worker.mjs` does: **wipes** the D1 persist dir (`%TEMP%\ui-e2e-d1`, override with `E2E_PERSIST_DIR`), applies `migrations/` to it with `wrangler d1 migrations apply mentorship-dev --env dev --local`, then runs `wrangler dev --env dev --local` on 127.0.0.1:8793 with random `SESSION_SECRET`/`OTP_PEPPER`, `FOUNDER_EMAIL=founder@e2e.test` and `EMAIL_API_URL=http://127.0.0.1:8794/emails`. It never touches remote databases. Ports and founder email can be overridden with `E2E_WORKER_PORT`, `E2E_MAIL_SINK_URL`, `E2E_FOUNDER_EMAIL`, `E2E_INSPECTOR_PORT` (sink: `MAIL_SINK_PORT`; Vite's proxy target: `E2E_WORKER_URL`).

Wait until all three answer: `http://127.0.0.1:8794/health`, `http://127.0.0.1:8793/health`, `http://localhost:5173`. The Worker takes the longest (migrations first).

Open `http://localhost:5173`. Vite proxies `/api`, `/auth`, `/health` to the Worker, so the browser sees one origin as it does behind Vercel; the session cookie is `SameSite=Lax` and would not be sent cross-site.

## Sign in (read the code from the sink)

The Worker only uses `EMAIL_API_URL` when `APP_ENV` is `development` or `test` (`api/src/services/email.ts`); the dev env sets `APP_ENV=development`. Every email it sends lands in the sink instead of Resend.

1. On the login page enter `founder@e2e.test` and press **Send verification code**.
2. Read the newest message for that address:
   ```powershell
   (Invoke-RestMethod http://127.0.0.1:8794/emails) | Where-Object { $_.to -contains 'founder@e2e.test' } | Select-Object -Last 1 -ExpandProperty text
   ```
   The code matches `verification code is: (\d{6})`.
3. Enter it. Invite other users from **Users** and sign them in the same way.

The sink keeps messages in memory only (`GET /emails` returns all, oldest first). Notification emails (bookings etc.) are queued and delivered by the cron trigger; locally, press **Deliver now** under Tech Ops → Notifications to send them to the sink.

## Stop only what you started

Stop the three process trees by the ids you kept, nothing else (wrangler/workerd and Vite run as children):

```powershell
foreach ($p in $vite, $worker, $sink) { if ($p -and -not $p.HasExited) { taskkill.exe /PID $p.Id /T /F | Out-Null } }
```

Never kill processes by name (`node`, `workerd`) or by port: other agents or the user may be running their own servers.

## Alternatives

- Demo mode without a backend: `npm run dev` (in-browser `local` adapter, in-memory data, login page shows the code).
- Worker with your own `.dev.vars` secrets on the default port 8787: see "Local Development Setup" in `README.md`.
- Automated runs: `npm run test:e2e:full` starts and stops this whole stack itself (`E2E_REUSE=1` reuses servers you already started); `powershell -ExecutionPolicy Bypass -File api-e2e/run.ps1` does the same for the HTTP API suite.
