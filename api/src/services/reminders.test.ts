import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, seedTestData, TEST_IDS } from '../test-helpers';
import { getDb } from '../db/drizzle';
import { processNotificationQueue } from '../routes/notifications';
import { enqueueDueReminders, reminderEventKey } from './reminders';
import { formatInterviewTime } from './booking-email';
import { runScheduled } from '../scheduled';
import type { Env } from '../env';

const sent: Array<{ to: string; subject: string; text: string; html?: string }> = [];
vi.stubGlobal(
  'fetch',
  vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    sent.push({ to: body.to[0], subject: body.subject, text: body.text, html: body.html });
    return new Response(JSON.stringify({ id: 'mock' }), { status: 200 });
  }),
);

// Real time: the queue checks "already started" against Date.now().
const NOW = Math.floor(Date.now() / 60_000) * 60_000;
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const DAY_AGO = iso(NOW - 24 * 60 * MIN);

type TestDb = Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
let seq = 0;

async function slotAt(startMs: number): Promise<string> {
  const id = `slt_rem${++seq}`;
  await db.db
    .prepare(
      `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count,
         slot_type, label, status, booking_deadline_utc)
       VALUES (?, '2026-12-21', ?, ?, 60, 15, 5, 0, 'INTERVIEW', ?, 'OPEN', ?)`,
    )
    .bind(id, iso(startMs), iso(startMs + 60 * MIN), `Rem ${seq}`, iso(startMs))
    .run();
  return id;
}

async function bookingOn(
  slotId: string,
  opts: { createdAt?: string; status?: string; interviewerId?: string | null; candidateId?: string } = {},
): Promise<string> {
  const id = `bkg_rem${++seq}`;
  await db.db
    .prepare(
      `INSERT INTO bookings (id, slot_id, candidate_id, interviewer_id, status, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      slotId,
      opts.candidateId ?? TEST_IDS.CANDIDATE_ID,
      opts.interviewerId ?? null,
      opts.status ?? 'CONFIRMED',
      `idem-${id}`,
      opts.createdAt ?? DAY_AGO,
      opts.createdAt ?? DAY_AGO,
    )
    .run();
  return id;
}

async function reminderRows() {
  const r = await db.db
    .prepare(
      "SELECT event_key, recipient_email, payload, status, last_error, sent_at FROM notifications WHERE template = 'booking.reminder' ORDER BY event_key",
    )
    .all<{
      event_key: string;
      recipient_email: string;
      payload: string;
      status: string;
      last_error: string;
      sent_at: string | null;
    }>();
  return r.results;
}

async function addCandidate(n: number): Promise<string> {
  const id = `usr_remcand${n}`;
  await db.db
    .prepare(
      "INSERT INTO users (id, email, full_name, role, status, timezone) VALUES (?, ?, ?, 'CANDIDATE', 'ACTIVE', 'America/New_York')",
    )
    .bind(id, `remcand${n}@test.com`, `Rem Cand ${n}`)
    .run();
  return id;
}

describe('enqueueDueReminders', () => {
  beforeEach(async () => {
    db = await createTestDb();
    await seedTestData(db.db);
    sent.length = 0;
    // The seed's candidate may hold only one active booking (migration 0003 trigger): raise it.
    await db.db
      .prepare(
        "INSERT INTO system_settings (key, value, updated_by) VALUES ('maxActiveBookingsPerCandidate', '10', 't')",
      )
      .run();
  });
  afterEach(() => db.close());

  it('queues bookings starting within the lead time, not later and not already started', async () => {
    const inside = await bookingOn(await slotAt(NOW + 119 * MIN));
    const edge = await bookingOn(await slotAt(NOW + 120 * MIN), { candidateId: await addCandidate(1) });
    await bookingOn(await slotAt(NOW + 121 * MIN), { candidateId: await addCandidate(2) });
    await bookingOn(await slotAt(NOW - MIN), { candidateId: await addCandidate(3) });

    const r = await enqueueDueReminders(getDb(db.db), NOW);
    expect(r).toMatchObject({ leadMinutes: 120, due: 2, enqueued: 2, recent: 0 });
    const rows = await reminderRows();
    const keys = rows.map((x) => x.event_key);
    expect(keys).toContain(reminderEventKey(inside, iso(NOW + 119 * MIN), 'candidate@test.com'));
    expect(keys).toContain(reminderEventKey(edge, iso(NOW + 120 * MIN), 'remcand1@test.com'));
    expect(JSON.parse(rows[0]!.payload)).toMatchObject({ recipientRole: 'CANDIDATE' });
  });

  it('is idempotent across overlapping runs', async () => {
    await bookingOn(await slotAt(NOW + 60 * MIN), { interviewerId: TEST_IDS.INTERVIEWER_ID });
    const [a, b] = await Promise.all([
      enqueueDueReminders(getDb(db.db), NOW),
      enqueueDueReminders(getDb(db.db), NOW + 5 * MIN),
    ]);
    expect(a.enqueued + b.enqueued).toBe(2);
    expect((await enqueueDueReminders(getDb(db.db), NOW + 10 * MIN)).enqueued).toBe(0);
    expect(await reminderRows()).toHaveLength(2);
  });

  it('includes the assigned interviewer, and skips them at send time if reassigned', async () => {
    const bk = await bookingOn(await slotAt(NOW + 90 * MIN), { interviewerId: TEST_IDS.INTERVIEWER_ID });
    await enqueueDueReminders(getDb(db.db), NOW);
    const rows = await reminderRows();
    expect(rows.map((r) => r.recipient_email).sort()).toEqual(['candidate@test.com', 'interviewer@test.com']);
    expect(JSON.parse(rows.find((r) => r.recipient_email === 'interviewer@test.com')!.payload)).toMatchObject({
      recipientRole: 'INTERVIEWER',
      entityId: bk,
    });

    // Reassigned to the founder before the queue ran: the old interviewer gets nothing.
    await db.db.prepare('UPDATE bookings SET interviewer_id = ? WHERE id = ?').bind(TEST_IDS.FOUNDER_ID, bk).run();
    const res = await processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'k' });
    expect(res).toMatchObject({ sent: 1, obsolete: 1 });
    expect(sent.map((s) => s.to)).toEqual(['candidate@test.com']);
    const skipped = (await reminderRows()).find((r) => r.recipient_email === 'interviewer@test.com')!;
    expect(skipped).toMatchObject({ status: 'SENT', sent_at: null });
    expect(skipped.last_error).toMatch(/^SKIPPED: interviewer changed/);
  });

  it('does not queue cancelled bookings, and skips a reminder cancelled before it is sent', async () => {
    await bookingOn(await slotAt(NOW + 30 * MIN), { status: 'CANCELLED' });
    expect((await enqueueDueReminders(getDb(db.db), NOW)).due).toBe(0);

    const bk = await bookingOn(await slotAt(NOW + 45 * MIN));
    expect((await enqueueDueReminders(getDb(db.db), NOW)).enqueued).toBe(1);
    await db.db.prepare("UPDATE bookings SET status = 'CANCELLED' WHERE id = ?").bind(bk).run();
    const res = await processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'k' });
    expect(res).toMatchObject({ sent: 0, obsolete: 1 });
    expect(sent).toHaveLength(0);
    expect((await reminderRows())[0]!.last_error).toMatch(/SKIPPED: booking is CANCELLED/);
  });

  it('a rescheduled booking gets a fresh reminder for its new time; the old one is skipped', async () => {
    const oldBk = await bookingOn(await slotAt(NOW + 100 * MIN));
    await enqueueDueReminders(getDb(db.db), NOW);
    // Reschedule = old booking RESCHEDULED + new booking on another slot (created earlier, e.g. yesterday).
    await db.db.prepare("UPDATE bookings SET status = 'RESCHEDULED' WHERE id = ?").bind(oldBk).run();
    const newBk = await bookingOn(await slotAt(NOW + 110 * MIN));
    expect((await enqueueDueReminders(getDb(db.db), NOW + 5 * MIN)).enqueued).toBe(1);

    const res = await processNotificationQueue(getDb(db.db), { RESEND_API_KEY: 'k' });
    expect(res).toMatchObject({ sent: 1, obsolete: 1 });
    const keys = (await reminderRows()).map((r) => r.event_key);
    expect(keys.some((k) => k.includes(newBk))).toBe(true);
    const short = formatInterviewTime(iso(NOW + 110 * MIN), iso(NOW + 170 * MIN)).short;
    expect(sent[0]!.subject).toBe(`Reminder: your interview starts at ${short}`);
  });

  it('skips bookings made less than 30 minutes before the reminder would fire', async () => {
    const start = NOW + 100 * MIN; // reminder fires at start - 120 min = NOW - 20 min
    await bookingOn(await slotAt(start), { createdAt: iso(start - 150 * MIN + MIN) });
    await bookingOn(await slotAt(start + 5 * MIN), {
      createdAt: iso(start + 5 * MIN - 150 * MIN - MIN),
      candidateId: await addCandidate(4),
    });
    const r = await enqueueDueReminders(getDb(db.db), NOW);
    expect(r).toMatchObject({ due: 2, enqueued: 1, recent: 1 });
    expect((await reminderRows())[0]!.recipient_email).toBe('remcand4@test.com');
  });

  it('honours reminderLeadMinutes (0 turns reminders off)', async () => {
    await bookingOn(await slotAt(NOW + 40 * MIN));
    await db.db
      .prepare("INSERT INTO system_settings (key, value, updated_by) VALUES ('reminderLeadMinutes', '0', 't')")
      .run();
    expect(await enqueueDueReminders(getDb(db.db), NOW)).toMatchObject({ leadMinutes: 0, enqueued: 0 });
    await db.db.prepare("UPDATE system_settings SET value = '30' WHERE key = 'reminderLeadMinutes'").run();
    expect(await enqueueDueReminders(getDb(db.db), NOW)).toMatchObject({ leadMinutes: 30, due: 0 });
    await db.db.prepare("UPDATE system_settings SET value = '45' WHERE key = 'reminderLeadMinutes'").run();
    expect(await enqueueDueReminders(getDb(db.db), NOW)).toMatchObject({ leadMinutes: 45, enqueued: 1 });
  });
});

describe('scheduled handler', () => {
  beforeEach(async () => {
    db = await createTestDb();
    await seedTestData(db.db);
    sent.length = 0;
  });
  afterEach(() => db.close());

  it('queues reminders before delivering, so they go out in the same run', async () => {
    await bookingOn(await slotAt(Date.now() + 60 * MIN), { interviewerId: TEST_IDS.INTERVIEWER_ID });
    await runScheduled({ DB: db.db, RESEND_API_KEY: 'k' } as unknown as Env);
    expect(sent.map((s) => s.to).sort()).toEqual(['candidate@test.com', 'interviewer@test.com']);
    expect(sent.every((s) => s.subject.startsWith('Reminder:'))).toBe(true);
    await runScheduled({ DB: db.db, RESEND_API_KEY: 'k' } as unknown as Env);
    expect(sent).toHaveLength(2);
  });
});
