#!/usr/bin/env npx tsx
/**
 * Migrate Google Sheets data → Cloudflare D1 SQL.
 *
 * Usage:
 *   npx tsx scripts/migrate-sheets-to-d1.ts \
 *     --credentials path/to/service-account.json \
 *     --spreadsheet-id 1abc...xyz \
 *     [--output scripts/migration.sql] \
 *     [--dry-run]
 *
 * Then apply:
 *   wrangler d1 execute mentorship-dev --file=scripts/migration.sql
 */

import { google, sheets_v4 } from 'googleapis';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ---------------------------------------------------------------------------
// CLI args
// ---------------------------------------------------------------------------

interface Args {
  credentials: string;
  spreadsheetId: string;
  output: string;
  dryRun: boolean;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const args: Args = {
    credentials: '',
    spreadsheetId: '',
    output: path.resolve('scripts/migration.sql'),
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--credentials':
        args.credentials = argv[++i];
        break;
      case '--spreadsheet-id':
        args.spreadsheetId = argv[++i];
        break;
      case '--output':
        args.output = argv[++i];
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      default:
        console.error(`Unknown argument: ${argv[i]}`);
        process.exit(1);
    }
  }
  if (!args.credentials || !args.spreadsheetId) {
    console.error(
      'Usage: npx tsx scripts/migrate-sheets-to-d1.ts --credentials <path> --spreadsheet-id <id> [--output <path>] [--dry-run]',
    );
    process.exit(1);
  }
  return args;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface ValidationEntry {
  table: string;
  row: number;
  reason: string;
  data: Record<string, string>;
}

const rejected: ValidationEntry[] = [];
const counts: Record<string, { read: number; inserted: number }> = {};

function reject(table: string, row: number, reason: string, data: Record<string, string>) {
  rejected.push({ table, row, reason, data });
}

function sqlStr(v: string | null): string {
  if (v === null) return 'NULL';
  return "'" + v.replace(/'/g, "''") + "'";
}

function sqlInt(v: number | null): string {
  if (v === null) return 'NULL';
  return String(v);
}

function clean(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  let s = String(v).trim();
  // Strip Sheets' formula-prevention apostrophe prefix
  if (s.startsWith("'")) s = s.slice(1);
  if (s === '' || s === 'undefined' || s === 'null') return null;
  return s;
}

function toBool(v: unknown): number {
  const s = clean(v);
  if (s === null) return 0;
  return s.toUpperCase() === 'TRUE' || s === '1' ? 1 : 0;
}

function toIntOrNull(v: unknown): number | null {
  const s = clean(v);
  if (s === null) return null;
  const n = parseInt(s, 10);
  return isNaN(n) ? null : n;
}

function toFloatOrNull(v: unknown): number | null {
  const s = clean(v);
  if (s === null) return null;
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidEmail(e: string | null): boolean {
  return e !== null && EMAIL_RE.test(e);
}

// Loose ISO-8601 check: accepts 2024-01-15 and 2024-01-15T10:30:00.000Z
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;

function isValidIsoDate(d: string | null): boolean {
  if (d === null) return true; // nullable dates are fine
  return ISO_DATE_RE.test(d);
}

// ---------------------------------------------------------------------------
// Sheet tab → row objects
// ---------------------------------------------------------------------------

type SheetRow = Record<string, string>;

async function readTab(sheets: sheets_v4.Sheets, spreadsheetId: string, tabName: string): Promise<SheetRow[]> {
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${tabName}!A:ZZ`,
    });
    const rows = res.data.values;
    if (!rows || rows.length < 2) return [];
    const headers = rows[0].map((h: string) => h.trim());
    return rows.slice(1).map((row) => {
      const obj: SheetRow = {};
      headers.forEach((h: string, i: number) => {
        obj[h] = row[i] ?? '';
      });
      return obj;
    });
  } catch (e) {
    const err = e as { code?: unknown; message?: string } | null;
    if (err?.code === 400 || err?.message?.includes('Unable to parse range')) {
      console.log(`  ⚠ Tab "${tabName}" not found, skipping.`);
      return [];
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Per-table migration logic
// ---------------------------------------------------------------------------

function migrateUsers(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.users = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    const email = clean(r.email)?.toLowerCase() ?? null;

    if (!id) {
      reject('users', i + 2, 'missing id', r);
      continue;
    }
    if (!email || !isValidEmail(email)) {
      reject('users', i + 2, `invalid email: ${email}`, r);
      continue;
    }
    if (seen.has(id)) {
      reject('users', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    sql.push(
      `INSERT OR IGNORE INTO users (id, email, full_name, role, email_verified, status, timezone, last_login_at, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(email)}, ${sqlStr(clean(r.fullName) ?? 'Unknown')}, ${sqlStr(clean(r.role) ?? 'CANDIDATE')}, ${sqlInt(toBool(r.emailVerified))}, ${sqlStr(clean(r.status) ?? 'INVITED')}, ${sqlStr(clean(r.timezone) ?? 'Asia/Kolkata')}, ${sqlStr(clean(r.lastLoginAt))}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.users.inserted++;
  }
  return sql;
}

/**
 * Seats per slot: one for an interview, none for a break (interviews are one-to-one). A legacy slot
 * whose imported bookings already hold more seats keeps exactly that many, so the capacity trigger
 * (migration 0002) does not reject the import and no free seat is left over.
 */
function importedCapacity(slotType: string, seatsHeld: number): number {
  if (slotType === 'BREAK') return 0;
  return Math.max(1, seatsHeld);
}

/** Seat-holding bookings per slot id (every status except CANCELLED / RESCHEDULED, as in migration 0004). */
function seatsHeldBySlot(bookings: SheetRow[] | undefined): Map<string, number> {
  const held = new Map<string, number>();
  for (const b of bookings ?? []) {
    const slotId = clean(b.slotId);
    const status = clean(b.status) ?? 'CONFIRMED';
    if (!slotId || status === 'CANCELLED' || status === 'RESCHEDULED') continue;
    held.set(slotId, (held.get(slotId) ?? 0) + 1);
  }
  return held;
}

function migrateSlots(rows: SheetRow[], bookings?: SheetRow[]): { slotSql: string[]; siSql: string[] } {
  const seatsHeld = seatsHeldBySlot(bookings);
  const slotSql: string[] = [];
  const siSql: string[] = [];
  const seen = new Set<string>();
  counts.interview_slots = { read: rows.length, inserted: 0 };
  counts.slot_interviewers = { read: 0, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('interview_slots', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('interview_slots', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    const startUtc = clean(r.startUtc);
    const endUtc = clean(r.endUtc);
    if (startUtc && !isValidIsoDate(startUtc)) {
      reject('interview_slots', i + 2, `invalid startUtc: ${startUtc}`, r);
      continue;
    }

    const slotType = clean(r.slotType) ?? 'INTERVIEW';
    const capacity = importedCapacity(slotType, seatsHeld.get(id) ?? 0);
    slotSql.push(
      // booked_count and FULL status are derived by the slot-counter triggers (migration 0004) as bookings are imported.
      `INSERT OR IGNORE INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(clean(r.dateIst) ?? '')}, ${sqlStr(startUtc)}, ${sqlStr(endUtc)}, ${sqlInt(toIntOrNull(r.durationMin) ?? 60)}, ${sqlInt(toIntOrNull(r.bufferMin) ?? 15)}, ${sqlInt(capacity)}, 0, ${sqlStr(slotType)}, ${sqlStr(clean(r.label) ?? '')}, ${sqlStr(clean(r.status) === 'FULL' ? 'OPEN' : (clean(r.status) ?? 'OPEN'))}, ${sqlStr(clean(r.bookingDeadlineUtc) ?? '')}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.interview_slots.inserted++;

    // Extract slot_interviewers from JSON column
    const idsJson = clean(r.assignedInterviewerIdsJson);
    if (idsJson) {
      try {
        const ids: string[] = JSON.parse(idsJson);
        counts.slot_interviewers.read += ids.length;
        for (const uid of ids) {
          const cleanUid = clean(uid);
          if (cleanUid) {
            siSql.push(
              `INSERT OR IGNORE INTO slot_interviewers (slot_id, interviewer_id) VALUES (${sqlStr(id)}, ${sqlStr(cleanUid)});`,
            );
            counts.slot_interviewers.inserted++;
          }
        }
      } catch {
        reject('slot_interviewers', i + 2, `invalid JSON in assignedInterviewerIdsJson: ${idsJson}`, r);
      }
    }
  }
  return { slotSql, siSql };
}

function migrateBookings(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.bookings = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('bookings', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('bookings', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    const slotId = clean(r.slotId);
    const candidateId = clean(r.candidateId);
    if (!slotId || !candidateId) {
      reject('bookings', i + 2, 'missing slotId or candidateId', r);
      continue;
    }

    sql.push(
      `INSERT OR IGNORE INTO bookings (id, slot_id, candidate_id, interviewer_id, status, attendance, topic_note, cancel_reason, calendar_event_id, calendar_sync_status, rescheduled_from_id, idempotency_key, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(slotId)}, ${sqlStr(candidateId)}, ${sqlStr(clean(r.interviewerId))}, ${sqlStr(clean(r.status) ?? 'CONFIRMED')}, ${sqlStr(clean(r.attendance) ?? 'PENDING')}, ${sqlStr(clean(r.topicNote) ?? '')}, ${sqlStr(clean(r.cancelReason) ?? '')}, ${sqlStr(clean(r.calendarEventId))}, ${sqlStr(clean(r.calendarSyncStatus) ?? 'NOT_STARTED')}, ${sqlStr(clean(r.rescheduledFromId))}, ${sqlStr(clean(r.idempotencyKey) ?? id)}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.bookings.inserted++;
  }
  return sql;
}

function migrateEvaluations(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.evaluations = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('evaluations', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('evaluations', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    const bookingId = clean(r.bookingId);
    const interviewerId = clean(r.interviewerId);
    if (!bookingId || !interviewerId) {
      reject('evaluations', i + 2, 'missing bookingId or interviewerId', r);
      continue;
    }

    const outcome = clean(r.outcome) ?? 'MAYBE';
    const validOutcomes = ['STRONG_YES', 'YES', 'MAYBE', 'NO', 'NEEDS_FOLLOWUP'];
    const safeOutcome = validOutcomes.includes(outcome) ? outcome : 'MAYBE';

    sql.push(
      `INSERT OR IGNORE INTO evaluations (id, booking_id, interviewer_id, criteria_scores, overall_score, outcome, private_notes, candidate_feedback, is_published, published_at, published_by, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(bookingId)}, ${sqlStr(interviewerId)}, ${sqlStr(clean(r.criteriaScoresJson) ?? '[]')}, ${sqlInt(toFloatOrNull(r.overallScore) ?? 0)}, ${sqlStr(safeOutcome)}, ${sqlStr(clean(r.privateNotes) ?? '')}, ${sqlStr(clean(r.candidateFeedback) ?? '')}, ${sqlInt(toBool(r.isPublished))}, ${sqlStr(clean(r.publishedAt))}, ${sqlStr(clean(r.publishedBy))}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.evaluations.inserted++;
  }
  return sql;
}

function migrateWaitlists(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.waitlists = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('waitlists', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('waitlists', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    sql.push(
      `INSERT OR IGNORE INTO waitlists (id, candidate_id, target_date_ist, preferred_slot_id, status, position, offer_expires_at, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(clean(r.candidateId) ?? '')}, ${sqlStr(clean(r.targetDateIst) ?? '')}, ${sqlStr(clean(r.preferredSlotId))}, ${sqlStr(clean(r.status) ?? 'WAITING')}, ${sqlInt(toIntOrNull(r.position) ?? 0)}, ${sqlStr(clean(r.offerExpiresAt))}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.waitlists.inserted++;
  }
  return sql;
}

function migrateSwitchRequests(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.slot_switch_requests = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('slot_switch_requests', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('slot_switch_requests', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    sql.push(
      `INSERT OR IGNORE INTO slot_switch_requests (id, requester_booking_id, requester_id, target_slot_id, counterparty_booking_id, reason, status, reviewed_by, review_note, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(clean(r.requesterBookingId) ?? '')}, ${sqlStr(clean(r.requesterId) ?? '')}, ${sqlStr(clean(r.targetSlotId))}, ${sqlStr(clean(r.counterpartyBookingId))}, ${sqlStr(clean(r.reason) ?? '')}, ${sqlStr(clean(r.status) ?? 'PENDING')}, ${sqlStr(clean(r.reviewedBy))}, ${sqlStr(clean(r.reviewNote) ?? '')}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.slot_switch_requests.inserted++;
  }
  return sql;
}

function migrateChangeRequests(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.change_requests = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('change_requests', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('change_requests', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    const priority = clean(r.priority) ?? 'P2';
    const validPriorities = ['P0', 'P1', 'P2', 'P3'];
    const safePriority = validPriorities.includes(priority) ? priority : 'P2';

    sql.push(
      `INSERT OR IGNORE INTO change_requests (id, title, description, category, priority, status, requested_by, assigned_to, dev_notes, qa_notes, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(clean(r.title) ?? 'Untitled')}, ${sqlStr(clean(r.description) ?? '')}, ${sqlStr(clean(r.category) ?? '')}, ${sqlStr(safePriority)}, ${sqlStr(clean(r.status) ?? 'PROPOSED')}, ${sqlStr(clean(r.requestedBy) ?? '')}, ${sqlStr(clean(r.assignedTo))}, ${sqlStr(clean(r.devNotes) ?? '')}, ${sqlStr(clean(r.qaNotes) ?? '')}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.change_requests.inserted++;
  }
  return sql;
}

function migrateDemos(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.technical_demos = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('technical_demos', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('technical_demos', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    sql.push(
      `INSERT OR IGNORE INTO technical_demos (id, title, presenter_id, start_utc, end_utc, meeting_link, attendee_ids, status, summary_notes, calendar_event_id, calendar_sync_status, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(clean(r.title) ?? 'Untitled')}, ${sqlStr(clean(r.presenterId) ?? '')}, ${sqlStr(clean(r.startUtc) ?? '')}, ${sqlStr(clean(r.endUtc) ?? '')}, ${sqlStr(clean(r.meetingLink) ?? '')}, ${sqlStr(clean(r.attendeeIdsJson) ?? '[]')}, ${sqlStr(clean(r.status) ?? 'SCHEDULED')}, ${sqlStr(clean(r.summaryNotes) ?? '')}, ${sqlStr(clean(r.calendarEventId))}, ${sqlStr(clean(r.calendarSyncStatus) ?? 'NOT_STARTED')}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.technical_demos.inserted++;
  }
  return sql;
}

function migrateNotifications(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.notifications = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('notifications', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('notifications', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    const eventKey = clean(r.eventKey);
    if (!eventKey) {
      reject('notifications', i + 2, 'missing eventKey', r);
      continue;
    }

    sql.push(
      `INSERT OR IGNORE INTO notifications (id, event_key, channel, recipient_email, template, payload, status, attempts, last_error, next_retry_at, sent_at, created_at, updated_at) VALUES (${sqlStr(id)}, ${sqlStr(eventKey)}, ${sqlStr(clean(r.channel) ?? 'EMAIL')}, ${sqlStr(clean(r.recipientEmail) ?? '')}, ${sqlStr(clean(r.template) ?? '')}, ${sqlStr(clean(r.payloadJson) ?? '{}')}, ${sqlStr(clean(r.status) ?? 'PENDING')}, ${sqlInt(toIntOrNull(r.attempts) ?? 0)}, ${sqlStr(clean(r.lastError) ?? '')}, ${sqlStr(clean(r.nextRetryAt))}, ${sqlStr(clean(r.sentAt))}, ${sqlStr(clean(r.createdAt) ?? new Date().toISOString())}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.notifications.inserted++;
  }
  return sql;
}

function migrateAuditLogs(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.audit_logs = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const id = clean(r.id);
    if (!id) {
      reject('audit_logs', i + 2, 'missing id', r);
      continue;
    }
    if (seen.has(id)) {
      reject('audit_logs', i + 2, `duplicate id: ${id}`, r);
      continue;
    }
    seen.add(id);

    sql.push(
      `INSERT OR IGNORE INTO audit_logs (id, timestamp_utc, actor_id, actor_role, action, entity_type, entity_id, summary, diff_sanitized) VALUES (${sqlStr(id)}, ${sqlStr(clean(r.timestampUtc) ?? new Date().toISOString())}, ${sqlStr(clean(r.actorId) ?? '')}, ${sqlStr(clean(r.actorRole) ?? '')}, ${sqlStr(clean(r.action) ?? '')}, ${sqlStr(clean(r.entityType) ?? '')}, ${sqlStr(clean(r.entityId) ?? '')}, ${sqlStr(clean(r.summary) ?? '')}, ${sqlStr(clean(r.diffSanitizedJson) ?? '{}')});`,
    );
    counts.audit_logs.inserted++;
  }
  return sql;
}

function migrateSettings(rows: SheetRow[]): string[] {
  const sql: string[] = [];
  const seen = new Set<string>();
  counts.system_settings = { read: rows.length, inserted: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const key = clean(r.key);
    if (!key) {
      reject('system_settings', i + 2, 'missing key', r);
      continue;
    }
    if (seen.has(key)) {
      reject('system_settings', i + 2, `duplicate key: ${key}`, r);
      continue;
    }
    seen.add(key);

    sql.push(
      `INSERT OR REPLACE INTO system_settings (key, value, updated_by, updated_at) VALUES (${sqlStr(key)}, ${sqlStr(clean(r.valueJson) ?? '{}')}, ${sqlStr(clean(r.updatedBy) ?? 'migration')}, ${sqlStr(clean(r.updatedAt) ?? new Date().toISOString())});`,
    );
    counts.system_settings.inserted++;
  }
  return sql;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs();
  console.log('=== Google Sheets → D1 Migration ===\n');

  if (args.dryRun) console.log('🔍 DRY RUN — no files will be written\n');

  // Authenticate
  const keyFile = JSON.parse(fs.readFileSync(args.credentials, 'utf-8'));
  const auth = new google.auth.GoogleAuth({
    credentials: keyFile,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
  });
  const sheets = google.sheets({ version: 'v4', auth });

  console.log(`📊 Reading spreadsheet: ${args.spreadsheetId}\n`);

  // Tabs to skip
  const SKIP_TABS = new Set(['sessions', 'auth_challenges', 'candidates', 'interviewers']);

  // Read all tabs in FK-safe order
  const tabOrder = [
    'users',
    'interview_slots',
    'bookings',
    'evaluations',
    'waitlists',
    'slot_switch_requests',
    'change_requests',
    'technical_demos',
    'notifications',
    'audit_logs',
    'system_settings',
  ];

  const tabData: Record<string, SheetRow[]> = {};
  for (const tab of tabOrder) {
    if (SKIP_TABS.has(tab)) continue;
    process.stdout.write(`  Reading "${tab}"...`);
    tabData[tab] = await readTab(sheets, args.spreadsheetId, tab);
    console.log(` ${tabData[tab].length} rows`);
  }

  // Also try to read the skipped tabs just to report their size
  for (const tab of SKIP_TABS) {
    const rows = await readTab(sheets, args.spreadsheetId, tab);
    if (rows.length > 0) {
      console.log(`  ⏭ Skipping "${tab}" (${rows.length} rows — ephemeral/extension data)`);
    }
  }

  console.log('\n📝 Generating SQL...\n');

  // Generate SQL in FK-safe order
  const allSql: string[] = [
    '-- Auto-generated by migrate-sheets-to-d1.ts',
    `-- Generated at: ${new Date().toISOString()}`,
    `-- Source: ${args.spreadsheetId}`,
    '',
    'PRAGMA foreign_keys = OFF;',
    '-- FK off during bulk load, re-enabled after',
    '',
  ];

  // 1. Users
  if (tabData.users?.length) {
    allSql.push('-- users');
    allSql.push(...migrateUsers(tabData.users));
    allSql.push('');
  }

  // 2. Interview slots + slot_interviewers
  if (tabData.interview_slots?.length) {
    const { slotSql, siSql } = migrateSlots(tabData.interview_slots, tabData.bookings);
    allSql.push('-- interview_slots');
    allSql.push(...slotSql);
    allSql.push('');
    if (siSql.length) {
      allSql.push('-- slot_interviewers (extracted from assignedInterviewerIdsJson)');
      allSql.push(...siSql);
      allSql.push('');
    }
  }

  // 3. Bookings
  if (tabData.bookings?.length) {
    allSql.push('-- bookings');
    allSql.push(...migrateBookings(tabData.bookings));
    allSql.push('');
  }

  // 4. Evaluations
  if (tabData.evaluations?.length) {
    allSql.push('-- evaluations');
    allSql.push(...migrateEvaluations(tabData.evaluations));
    allSql.push('');
  }

  // 5. Waitlists
  if (tabData.waitlists?.length) {
    allSql.push('-- waitlists');
    allSql.push(...migrateWaitlists(tabData.waitlists));
    allSql.push('');
  }

  // 6. Switch requests
  if (tabData.slot_switch_requests?.length) {
    allSql.push('-- slot_switch_requests');
    allSql.push(...migrateSwitchRequests(tabData.slot_switch_requests));
    allSql.push('');
  }

  // 7. Change requests
  if (tabData.change_requests?.length) {
    allSql.push('-- change_requests');
    allSql.push(...migrateChangeRequests(tabData.change_requests));
    allSql.push('');
  }

  // 8. Technical demos
  if (tabData.technical_demos?.length) {
    allSql.push('-- technical_demos');
    allSql.push(...migrateDemos(tabData.technical_demos));
    allSql.push('');
  }

  // 9. Notifications
  if (tabData.notifications?.length) {
    allSql.push('-- notifications');
    allSql.push(...migrateNotifications(tabData.notifications));
    allSql.push('');
  }

  // 10. Audit logs
  if (tabData.audit_logs?.length) {
    allSql.push('-- audit_logs');
    allSql.push(...migrateAuditLogs(tabData.audit_logs));
    allSql.push('');
  }

  // 11. System settings
  if (tabData.system_settings?.length) {
    allSql.push('-- system_settings');
    allSql.push(...migrateSettings(tabData.system_settings));
    allSql.push('');
  }

  allSql.push('PRAGMA foreign_keys = ON;');
  allSql.push('-- Verify FK integrity');
  allSql.push('PRAGMA foreign_key_check;');
  allSql.push('');

  // Write output
  const sqlContent = allSql.join('\n');
  if (!args.dryRun) {
    fs.writeFileSync(args.output, sqlContent, 'utf-8');
    console.log(`✅ SQL written to: ${args.output}`);
  }

  // Validation report
  console.log('\n=== Validation Report ===\n');

  console.log('Table                   | Read | Inserted | Skipped');
  console.log('------------------------|------|----------|--------');
  let totalRead = 0;
  let totalInserted = 0;
  for (const [table, c] of Object.entries(counts)) {
    const skipped = c.read - c.inserted;
    console.log(
      `${table.padEnd(24)}| ${String(c.read).padStart(4)} | ${String(c.inserted).padStart(8)} | ${String(skipped).padStart(7)}`,
    );
    totalRead += c.read;
    totalInserted += c.inserted;
  }
  console.log('------------------------|------|----------|--------');
  console.log(
    `${'TOTAL'.padEnd(24)}| ${String(totalRead).padStart(4)} | ${String(totalInserted).padStart(8)} | ${String(totalRead - totalInserted).padStart(7)}`,
  );

  if (rejected.length > 0) {
    console.log(`\n⚠ ${rejected.length} rejected rows:\n`);
    for (const r of rejected) {
      console.log(`  [${r.table}] row ${r.row}: ${r.reason}`);
    }
  } else {
    console.log('\n✅ No rejected rows.');
  }

  console.log(`\nTotal SQL statements: ${allSql.filter((l) => l.startsWith('INSERT')).length}`);
  console.log(`Output size: ${(sqlContent.length / 1024).toFixed(1)} KB`);

  if (!args.dryRun) {
    console.log(`\nApply with:\n  wrangler d1 execute mentorship-dev --file=${args.output}`);
  }
}

main().catch((e) => {
  console.error('Fatal error:', e);
  process.exit(1);
});
