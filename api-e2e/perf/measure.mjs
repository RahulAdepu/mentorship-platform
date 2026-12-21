// API performance measurement against a realistically seeded local D1 (docs/PERFORMANCE.md).
//
//   node api-e2e/perf/measure.mjs [--runs 25] [--out results.json] [--keep-db]
//
// 1. Fresh local D1 in %TEMP%/perf-d1 (never remote), migrations applied, seeded with ~30 staff,
//    300 candidates, 8 Saturdays of slots, ~540 bookings, evaluations, demos, waitlists, switch
//    requests, notifications and audit history (deterministic: same data every run).
// 2. Starts the mail sink (8796) and `wrangler dev --local` (8795) with DB_STATS=1.
// 3. For each endpoint: 2 warm-up requests, then --runs timed requests (no instrumentation), then
//    one request with `x-db-stats: 1` whose response headers give D1 statements, round trips,
//    rows read and rows written. The cron run is fired through /__scheduled and its db_stats log
//    line is read from the Worker's stdout.
// 4. Prints a markdown table and writes the raw numbers as JSON; stops what it started.
/* global process, console, URL, fetch, setTimeout, performance -- plain Node script */
import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const RUNS = Number(arg('runs', '25'));
const WORKER_PORT = 8795;
const SINK_PORT = 8796;
const BASE = `http://127.0.0.1:${WORKER_PORT}`;
const ORIGIN = BASE;
const PERSIST = join(tmpdir(), 'perf-d1');
const OUT = arg('out', join(tmpdir(), 'perf-results.json'));
const SESSION_SECRET = 'perf-session-secret-0123456789abcdef0123456789';
const isWin = process.platform === 'win32';

// ── Deterministic seed ───────────────────────────────────────────────────────

let rng = 42;
const rand = () => (rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const q = (v) =>
  v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
const hash = (token) => createHmac('sha256', SESSION_SECRET).update(token).digest('hex');
const pad = (n, w = 3) => String(n).padStart(w, '0');

function saturdays() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7 || 7));
  const out = [];
  for (let w = -4; w < 4; w++) out.push(new Date(d.getTime() + w * 7 * 86400_000).toISOString().slice(0, 10));
  return out;
}

const istToUtc = (dateIst, minutes) => {
  const [y, m, dd] = dateIst.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd, 0, minutes - 330)).toISOString();
};

function buildSeed() {
  const sql = [];
  const ins = (table, row) =>
    sql.push(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.values(row).map(q).join(',')});`);
  const t0 = Date.now() - 70 * 86400_000;
  const ts = (i) => new Date(t0 + i * 60_000).toISOString();

  const founder = 'usr_founder';
  const staff = [founder, 'usr_cofounder'];
  for (let i = 1; i <= 28; i++) staff.push(`usr_intv${pad(i)}`);
  const candidates = [];
  for (let i = 1; i <= 300; i++) candidates.push(`usr_cand${pad(i)}`);
  const booker = 'usr_booker';

  ins('users', {
    id: founder,
    email: 'founder@perf.test',
    full_name: 'Perf Founder',
    role: 'FOUNDER',
    email_verified: 1,
    status: 'ACTIVE',
    created_at: ts(0),
    updated_at: ts(0),
  });
  ins('users', {
    id: 'usr_cofounder',
    email: 'cofounder@perf.test',
    full_name: 'Perf Cofounder',
    role: 'CO_FOUNDER',
    email_verified: 1,
    status: 'ACTIVE',
    created_at: ts(1),
    updated_at: ts(1),
  });
  staff.slice(2).forEach((id, i) =>
    ins('users', {
      id,
      email: `${id}@perf.test`,
      full_name: `Interviewer ${pad(i + 1)}`,
      role: 'INTERVIEWER',
      email_verified: 1,
      status: 'ACTIVE',
      created_at: ts(2 + i),
      updated_at: ts(2 + i),
    }),
  );
  [...candidates, booker].forEach((id, i) =>
    ins('users', {
      id,
      email: `${id}@perf.test`,
      full_name: `Candidate ${pad(i + 1)}`,
      role: 'CANDIDATE',
      email_verified: 1,
      status: 'ACTIVE',
      created_at: ts(40 + i),
      updated_at: ts(40 + i),
    }),
  );

  const interviewers = staff.slice(2);
  const sats = saturdays();
  const past = sats.slice(0, 4);
  const future = sats.slice(4);
  const slotsByDate = {};
  for (const date of sats) {
    slotsByDate[date] = [];
    for (let k = 0; k < 8; k++) {
      const start = 540 + k * 75;
      const id = `slt_${date.replace(/-/g, '')}_${k}`;
      const startUtc = istToUtc(date, start);
      ins('interview_slots', {
        id,
        date_ist: date,
        start_utc: startUtc,
        end_utc: istToUtc(date, start + 60),
        duration_min: 60,
        buffer_min: 15,
        capacity: 10,
        booked_count: 0,
        slot_type: 'INTERVIEW',
        label: `Slot ${k + 1}`,
        status: 'OPEN',
        booking_deadline_utc: new Date(new Date(startUtc).getTime() - 86400_000).toISOString(),
        created_at: ts(400),
        updated_at: ts(400),
      });
      slotsByDate[date].push(id);
    }
    ins('interview_slots', {
      id: `slt_${date.replace(/-/g, '')}_lunch`,
      date_ist: date,
      start_utc: istToUtc(date, 780),
      end_utc: istToUtc(date, 840),
      duration_min: 60,
      buffer_min: 0,
      capacity: 0,
      booked_count: 0,
      slot_type: 'BREAK',
      label: 'Lunch Break',
      status: 'BLOCKED',
      booking_deadline_utc: istToUtc(date, 780),
      created_at: ts(400),
      updated_at: ts(400),
    });
  }

  const bookings = [];
  let bi = 0;
  const seats = {};
  const addBooking = (candidateId, date, status, opts = {}) => {
    const live = status !== 'CANCELLED' && status !== 'RESCHEDULED';
    const slotId = slotsByDate[date].find((s) => !live || (seats[s] ?? 0) < 10);
    if (live) seats[slotId] = (seats[slotId] ?? 0) + 1;
    const id = `bkg_${pad(++bi, 4)}`;
    const interviewerId = opts.unassigned ? null : interviewers[bi % interviewers.length];
    ins('bookings', {
      id,
      slot_id: slotId,
      candidate_id: candidateId,
      interviewer_id: interviewerId,
      status,
      attendance:
        status === 'COMPLETED' ? pick(['PRESENT', 'PRESENT', 'LATE']) : status === 'NO_SHOW' ? 'NO_SHOW' : 'PENDING',
      topic_note: `Topic for ${id}`,
      cancel_reason: live ? '' : 'Seeded',
      calendar_sync_status: 'PENDING',
      idempotency_key: `seed_${id}`,
      created_at: ts(500 + bi * 7),
      updated_at: ts(500 + bi * 7),
    });
    bookings.push({ id, candidateId, interviewerId, status, slotId, date });
    return id;
  };
  // Past Saturdays: 260 held interviews, 20 cancellations.
  candidates.slice(0, 260).forEach((c, i) => addBooking(c, past[i % 4], i % 9 === 0 ? 'NO_SHOW' : 'COMPLETED'));
  candidates.slice(260, 280).forEach((c, i) => addBooking(c, past[i % 4], 'CANCELLED'));
  // Upcoming Saturdays: 200 confirmed (one active booking per candidate), 60 cancelled/rescheduled.
  candidates.slice(0, 40).forEach((c, i) => addBooking(c, future[i % 4], i % 3 ? 'CANCELLED' : 'RESCHEDULED'));
  candidates.slice(0, 200).forEach((c, i) => addBooking(c, future[i % 4], 'CONFIRMED', { unassigned: i % 5 === 0 }));
  candidates.slice(200, 220).forEach((c, i) => addBooking(c, future[(i + 1) % 4], 'CANCELLED'));

  // Scorecards for held interviews; ~60% published.
  let ei = 0;
  for (const b of bookings.filter((x) => x.status === 'COMPLETED' && x.interviewerId)) {
    ei++;
    const scores = [
      { criterionId: 'problem_solving', label: 'Problem Solving & Approach', score: 1 + (ei % 5), maxScore: 5 },
      { criterionId: 'communication', label: 'Communication & Clarity', score: 1 + ((ei + 2) % 5), maxScore: 5 },
    ];
    const published = ei % 5 < 3;
    ins('evaluations', {
      id: `evl_${pad(ei, 4)}`,
      booking_id: b.id,
      interviewer_id: b.interviewerId,
      criteria_scores: JSON.stringify(scores),
      overall_score: 1 + (ei % 5),
      outcome: pick(['STRONG_YES', 'YES', 'MAYBE', 'NO', 'NEEDS_FOLLOWUP']),
      private_notes: 'Private notes '.repeat(10),
      candidate_feedback: 'Feedback for the candidate, well done overall.',
      is_published: published ? 1 : 0,
      published_at: published ? ts(9000 + ei) : null,
      published_by: published ? founder : null,
      created_at: ts(9000 + ei),
      updated_at: ts(9000 + ei),
    });
  }

  // Waitlists on upcoming Saturdays.
  for (let i = 0; i < 120; i++) {
    const date = future[i % 4];
    ins('waitlists', {
      id: `wtl_${pad(i, 4)}`,
      candidate_id: candidates[(i * 7) % 300],
      target_date_ist: date,
      preferred_slot_id: i % 3 ? slotsByDate[date][i % 8] : null,
      status: pick(['WAITING', 'WAITING', 'OFFERED', 'CANCELLED', 'CONVERTED']),
      position: Math.floor(i / 4) + 1,
      offer_expires_at: null,
      created_at: ts(12000 + i),
      updated_at: ts(12000 + i),
    });
  }
  // Switch requests from confirmed upcoming bookings.
  const confirmed = bookings.filter((b) => b.status === 'CONFIRMED');
  for (let i = 0; i < 80; i++) {
    const b = confirmed[i % confirmed.length];
    const target = slotsByDate[b.date].find((s) => s !== b.slotId);
    ins('slot_switch_requests', {
      id: `swr_${pad(i, 4)}`,
      requester_booking_id: b.id,
      requester_id: b.candidateId,
      target_slot_id: target,
      reason: 'Seeded switch reason',
      status: i < 30 ? 'PENDING' : pick(['APPROVED', 'REJECTED', 'CANCELLED']),
      review_note: '',
      created_at: ts(13000 + i),
      updated_at: ts(13000 + i),
    });
  }
  // Technical demos with 5–10 attendees each.
  for (let i = 0; i < 40; i++) {
    const presenter = staff[i % staff.length];
    const attendees = new Set();
    while (attendees.size < 5 + (i % 6)) attendees.add(pick(staff.filter((s) => s !== presenter)));
    if (i % 4 === 0) attendees.add('usr_intv001');
    attendees.delete(presenter);
    const start = new Date(Date.now() + (i - 20) * 2 * 86400_000);
    ins('technical_demos', {
      id: `dmo_${pad(i)}`,
      title: `Demo ${i}`,
      presenter_id: presenter,
      start_utc: start.toISOString(),
      end_utc: new Date(start.getTime() + 3600_000).toISOString(),
      meeting_link: 'https://meet.example.com/x',
      attendee_ids: JSON.stringify([...attendees]),
      status: i < 20 ? 'COMPLETED' : 'SCHEDULED',
      summary_notes: '',
      calendar_sync_status: 'PENDING',
      created_at: ts(14000 + i),
      updated_at: ts(14000 + i),
    });
  }
  for (let i = 0; i < 30; i++) {
    ins('change_requests', {
      id: `crq_${pad(i)}`,
      title: `Change ${i}`,
      description: 'Seeded change request description',
      category: 'General',
      priority: pick(['P0', 'P1', 'P2', 'P3']),
      status: pick(['PROPOSED', 'TRIAGED', 'IN_PROGRESS']),
      requested_by: founder,
      assigned_to: i % 2 ? staff[i % staff.length] : null,
      created_at: ts(15000 + i),
      updated_at: ts(15000 + i),
    });
  }
  // Delivered notification history plus calendar rows that wait for a calendar integration.
  for (let i = 0; i < 2000; i++) {
    const b = bookings[i % bookings.length];
    const cal = i % 2 === 1;
    ins('notifications', {
      id: `ntf_${pad(i, 5)}`,
      event_key: `seed|${i}`,
      channel: cal ? 'CALENDAR' : 'EMAIL',
      recipient_email: `${b.candidateId}@perf.test`,
      template: cal ? 'calendar.upsert' : 'booking.confirmed',
      payload: JSON.stringify({ entityId: b.id }),
      status: cal && i % 10 === 1 ? 'PENDING' : 'SENT',
      attempts: cal ? 0 : 1,
      last_error: '',
      next_retry_at: null,
      sent_at: cal ? null : ts(16000 + i),
      created_at: ts(16000 + i),
      updated_at: ts(16000 + i),
    });
  }
  for (let i = 0; i < 3000; i++) {
    ins('audit_logs', {
      id: `aud_${pad(i, 5)}`,
      timestamp_utc: ts(20000 + i),
      actor_id: founder,
      actor_role: 'FOUNDER',
      action: pick(['bookings.create', 'bookings.cancel', 'slots.update', 'evaluations.publish']),
      entity_type: 'bookings',
      entity_id: bookings[i % bookings.length].id,
      summary: 'Seeded audit entry',
      diff_sanitized: '{}',
    });
  }

  const tokens = { founder: 'tok-founder', interviewer: 'tok-intv001', candidate: 'tok-cand001', booker: 'tok-booker' };
  const owners = { founder, interviewer: 'usr_intv001', candidate: 'usr_cand001', booker };
  const expires = new Date(Date.now() + 7 * 86400_000).toISOString();
  for (const [k, token] of Object.entries(tokens)) {
    ins('sessions', { token_hash: hash(token), user_id: owners[k], expires_at: expires, revoked_at: null });
  }

  return {
    sql: sql.join('\n'),
    tokens,
    sats,
    future,
    counts: { staff: staff.length, candidates: candidates.length + 1, bookings: bookings.length, evaluations: ei },
    // Late slots of later Saturdays: free seats, and still open (booking deadline is 24 h before).
    bookerSlots: future.slice(1).flatMap((d) => slotsByDate[d].slice(6)),
  };
}

// ── Processes ────────────────────────────────────────────────────────────────

function run(cmd, cmdArgs) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: isWin,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
  });
  if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs.join(' ')} failed (${r.status})`);
}

function stopTree(child) {
  if (!child || child.exitCode !== null) return;
  if (isWin) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Measurement ──────────────────────────────────────────────────────────────

let ipSeq = 0;
async function call(method, path, token, body, extraHeaders = {}) {
  ipSeq++;
  const headers = { Origin: ORIGIN, 'x-forwarded-for': `10.99.${(ipSeq >> 8) & 255}.${ipSeq & 255}`, ...extraHeaders };
  if (token) headers.Cookie = `session=${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const t = performance.now();
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const ms = performance.now() - t;
  if (res.status >= 400) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return { ms, res, json: JSON.parse(text), bytes: text.length };
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

async function measure(name, fn) {
  await fn({});
  await fn({});
  const times = [];
  for (let i = 0; i < RUNS; i++) times.push((await fn({})).ms);
  const stats = (await fn({ 'x-db-stats': '1' })).res.headers;
  times.sort((a, b) => a - b);
  const row = {
    name,
    median: +pct(times, 50).toFixed(1),
    p95: +pct(times, 95).toFixed(1),
    queries: Number(stats.get('x-db-queries')),
    roundTrips: Number(stats.get('x-db-round-trips')),
    rowsRead: Number(stats.get('x-db-rows-read')),
    rowsWritten: Number(stats.get('x-db-rows-written')),
  };
  console.log(JSON.stringify(row));
  return row;
}

async function main() {
  if (existsSync(PERSIST)) rmSync(PERSIST, { recursive: true, force: true });
  mkdirSync(PERSIST, { recursive: true });
  const seed = buildSeed();
  const seedFile = join(PERSIST, 'seed.sql');
  writeFileSync(seedFile, seed.sql);
  console.log(`Seed: ${JSON.stringify(seed.counts)}`);
  run('npx', [
    'wrangler',
    'd1',
    'migrations',
    'apply',
    'mentorship-dev',
    '--env',
    'dev',
    '--local',
    '--persist-to',
    PERSIST,
  ]);
  run('npx', [
    'wrangler',
    'd1',
    'execute',
    'mentorship-dev',
    '--env',
    'dev',
    '--local',
    '--persist-to',
    PERSIST,
    '--file',
    seedFile,
    '--yes',
  ]);

  const sink = spawn('node', ['api-e2e/mail-sink.mjs', String(SINK_PORT)], { cwd: ROOT, stdio: 'ignore' });
  let workerLog = '';
  const worker = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      '--env',
      'dev',
      '--local',
      '--persist-to',
      PERSIST,
      '--port',
      String(WORKER_PORT),
      '--ip',
      '127.0.0.1',
      '--show-interactive-dev-session=false',
      '--test-scheduled',
      '--var',
      'DB_STATS:1',
      '--var',
      `EMAIL_API_URL:http://127.0.0.1:${SINK_PORT}/emails`,
      '--var',
      'FOUNDER_EMAIL:founder@perf.test',
      '--var',
      `SESSION_SECRET:${SESSION_SECRET}`,
      '--var',
      'OTP_PEPPER:perf-pepper-0123456789',
      '--var',
      'RESEND_API_KEY:test-key',
      '--var',
      `CORS_ORIGIN:${ORIGIN}`,
    ],
    { cwd: ROOT, shell: isWin, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
  );
  worker.stdout.on('data', (d) => (workerLog += d));
  worker.stderr.on('data', (d) => (workerLog += d));

  const rows = [];
  try {
    const deadline = Date.now() + 90_000;
    for (;;) {
      try {
        if ((await fetch(`${BASE}/health`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`Worker did not start:\n${workerLog}`);
      await sleep(500);
    }

    const { founder, interviewer, candidate, booker } = seed.tokens;
    const nextSat = seed.future[0];
    const range = { fromDateIst: seed.sats[0], toDateIst: seed.sats[7] };
    const get = (path, token) => (h) => call('GET', path, token, undefined, h);
    const post = (path, token, body) => (h) => call('POST', path, token, body, h);

    const plan = [
      ['GET /auth/session', get('/auth/session', founder)],
      ['GET /api/settings', get('/api/settings', candidate)],
      ['GET /api/slots', get('/api/slots', candidate)],
      ['GET /api/slots?dateIst', get(`/api/slots?dateIst=${nextSat}`, candidate)],
      ['GET /api/bookings/mine', get('/api/bookings/mine', candidate)],
      ['GET /api/bookings/results', get('/api/bookings/results', candidate)],
      ['GET /api/bookings/waitlist', get('/api/bookings/waitlist', candidate)],
      ['GET /api/bookings/switch-requests', get('/api/bookings/switch-requests', candidate)],
      ['GET /api/bookings (admin, all)', get('/api/bookings', founder)],
      ['GET /api/bookings?dateIst (admin)', get(`/api/bookings?dateIst=${nextSat}`, founder)],
      ['GET /api/admin/waitlists', get('/api/admin/waitlists', founder)],
      ['GET /api/admin/switch-requests', get('/api/admin/switch-requests', founder)],
      ['GET /api/evaluations (admin)', get('/api/evaluations', founder)],
      ['GET /api/evaluations (interviewer)', get('/api/evaluations', interviewer)],
      ['GET /api/evaluations/assigned (interviewer)', get('/api/evaluations/assigned', interviewer)],
      ['GET /api/ops/demos (admin)', get('/api/ops/demos', founder)],
      ['GET /api/ops/demos (interviewer)', get('/api/ops/demos', interviewer)],
      ['GET /api/ops/change-requests', get('/api/ops/change-requests', founder)],
      ['GET /api/users', get('/api/users', founder)],
      ['GET /api/users/audit', get('/api/users/audit', founder)],
      ['GET /api/me/profile', get('/api/me/profile', candidate)],
      ['GET /api/notifications', get('/api/notifications', founder)],
      ['POST /api/notifications/process (idle)', post('/api/notifications/process', founder)],
      ['POST /api/reports', post('/api/reports', founder, range)],
      ['POST /api/reports/export (bookings)', post('/api/reports/export', founder, { ...range, kind: 'bookings' })],
    ];
    for (const [name, fn] of plan) rows.push(await measure(name, fn));

    // Booking flow: the spare candidate books an upcoming slot, then cancels it (seat released).
    let seq = 0;
    let lastBooking = null;
    rows.push(
      await measure('POST /api/bookings (create)', async (h) => {
        const slotId = seed.bookerSlots[seq % seed.bookerSlots.length];
        const r = await call(
          'POST',
          '/api/bookings',
          booker,
          { slotId, idempotencyKey: `perf-${Date.now()}-${seq++}` },
          h,
        );
        lastBooking = r.json.data.id;
        await call('DELETE', `/api/bookings/${lastBooking}`, booker, { reason: 'perf run' });
        return r;
      }),
    );
    rows.push(
      await measure('DELETE /api/bookings/:id (cancel)', async (h) => {
        const slotId = seed.bookerSlots[seq % seed.bookerSlots.length];
        const b = await call('POST', '/api/bookings', booker, {
          slotId,
          idempotencyKey: `perf-${Date.now()}-${seq++}`,
        });
        return call('DELETE', `/api/bookings/${b.json.data.id}`, booker, { reason: 'perf run' }, h);
      }),
    );

    // Cron: reminders + queue delivery, timed and counted by the run itself (db_stats log line,
    // instrumented, so its ms include the stats overhead). The booking flow above queued ~100
    // e-mails, so the first run delivers a full batch of 50; later runs drain the rest, then idle.
    const cronRun = async () => {
      const before = workerLog.length;
      await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent('*/5 * * * *')}`);
      const until = Date.now() + 15_000;
      for (;;) {
        const m = /\{"event":"db_stats"[^\n]*\}/.exec(workerLog.slice(before));
        if (m) return JSON.parse(m[0]);
        if (Date.now() > until) throw new Error('no db_stats line from the cron run');
        await sleep(50);
      }
    };
    const cronRow = (name, runs) => {
      const ms = runs.map((c) => c.ms).sort((a, b) => a - b);
      const last = runs[runs.length - 1];
      const row = {
        name,
        median: pct(ms, 50),
        p95: pct(ms, 95),
        queries: last.queries,
        roundTrips: last.roundTrips,
        rowsRead: last.rowsRead,
        rowsWritten: last.rowsWritten,
      };
      console.log(JSON.stringify(row));
      return row;
    };
    rows.push(cronRow('cron, delivering 50 queued e-mails *', [await cronRun()]));
    for (let i = 0; i < 10 && (await cronRun()).rowsWritten > 0; i++);
    const idle = [];
    for (let i = 0; i < Math.min(RUNS, 10); i++) idle.push(await cronRun());
    rows.push(cronRow('cron, idle (nothing due) *', idle));
  } finally {
    stopTree(worker);
    stopTree(sink);
  }

  writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), runs: RUNS, seed: seed.counts, rows }, null, 2));
  console.log(`\n| Endpoint | median ms | p95 ms | D1 statements | round trips | rows read | rows written |`);
  console.log(`|---|---:|---:|---:|---:|---:|---:|`);
  for (const r of rows)
    console.log(
      `| ${r.name} | ${r.median} | ${r.p95} | ${r.queries} | ${r.roundTrips} | ${r.rowsRead} | ${r.rowsWritten} |`,
    );
  console.log(`\nRaw results: ${OUT}`);
  if (!args.includes('--keep-db')) rmSync(PERSIST, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
