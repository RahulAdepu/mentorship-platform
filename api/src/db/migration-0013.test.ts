import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import initSqlJs from 'sql.js';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

type SqlJsDatabase = InstanceType<Awaited<ReturnType<typeof initSqlJs>>['Database']>;

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../migrations/', import.meta.url));
const TARGET = '0013_one_seat_per_slot.sql';

const HOUR = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** [id, slot_type, capacity, booked_count, status, starts in (hours from now)] */
const SEED: Array<[string, 'INTERVIEW' | 'BREAK', number, number, string, number]> = [
  ['cap2_empty', 'INTERVIEW', 2, 0, 'OPEN', 48],
  ['cap2_one', 'INTERVIEW', 2, 1, 'OPEN', 48],
  ['cap2_two', 'INTERVIEW', 2, 2, 'FULL', 48],
  ['cap3_two', 'INTERVIEW', 3, 2, 'OPEN', 48],
  ['cap1_one', 'INTERVIEW', 1, 1, 'FULL', 48],
  ['past_cap2_one', 'INTERVIEW', 2, 1, 'OPEN', -48],
  ['break_cap2', 'BREAK', 2, 0, 'OPEN', 48],
  ['blocked_cap2_empty', 'INTERVIEW', 2, 0, 'BLOCKED', 48],
  ['blocked_cap2_one', 'INTERVIEW', 2, 1, 'BLOCKED', 48],
];

describe('migration 0013 (one seat per slot)', () => {
  let db: SqlJsDatabase;

  beforeAll(async () => {
    const SQL = await initSqlJs();
    db = new SQL.Database();
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files.filter((f) => f < TARGET)) db.run(readFileSync(MIGRATIONS_DIR + file, 'utf-8'));

    // booked_count is written directly (the 0004 triggers only react to booking rows).
    const now = Date.now();
    for (const [i, [id, type, capacity, booked, status, hours]] of SEED.entries()) {
      const start = now + hours * HOUR + i * 2 * HOUR; // distinct (date, start) per slot
      db.run(
        `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc)
         VALUES (?, ?, ?, ?, 60, 15, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          iso(start).slice(0, 10),
          iso(start),
          iso(start + HOUR),
          capacity,
          booked,
          type,
          id,
          status,
          iso(start - 24 * HOUR),
        ],
      );
    }

    db.run("INSERT INTO system_settings (key, value, updated_by) VALUES ('defaultCapacityPerSlot', '2', 'system')");

    db.run(readFileSync(MIGRATIONS_DIR + TARGET, 'utf-8'));
  });
  afterAll(() => db.close());

  function slot(id: string) {
    const res = db.exec('SELECT capacity, booked_count, status FROM interview_slots WHERE id = ?', [id]);
    const [capacity, booked, status] = res[0]!.values[0]!;
    return { capacity, booked, status };
  }

  it('an empty upcoming slot keeps one open seat', () => {
    expect(slot('cap2_empty')).toEqual({ capacity: 1, booked: 0, status: 'OPEN' });
  });

  it('an upcoming slot with one booking becomes a full one-seat slot', () => {
    expect(slot('cap2_one')).toEqual({ capacity: 1, booked: 1, status: 'FULL' });
  });

  it('a legacy slot with two bookings keeps exactly two seats and stays full', () => {
    expect(slot('cap2_two')).toEqual({ capacity: 2, booked: 2, status: 'FULL' });
  });

  it('a three-seat slot with two bookings loses its free seat and becomes full', () => {
    expect(slot('cap3_two')).toEqual({ capacity: 2, booked: 2, status: 'FULL' });
  });

  it('a one-seat slot is untouched', () => {
    expect(slot('cap1_one')).toEqual({ capacity: 1, booked: 1, status: 'FULL' });
  });

  it('past slots are left as they are', () => {
    expect(slot('past_cap2_one')).toEqual({ capacity: 2, booked: 1, status: 'OPEN' });
  });

  it('breaks are left as they are', () => {
    expect(slot('break_cap2')).toEqual({ capacity: 2, booked: 0, status: 'OPEN' });
  });

  it('blocked slots shrink but stay BLOCKED', () => {
    expect(slot('blocked_cap2_empty')).toEqual({ capacity: 1, booked: 0, status: 'BLOCKED' });
    expect(slot('blocked_cap2_one')).toEqual({ capacity: 1, booked: 1, status: 'BLOCKED' });
  });

  it('sets the default capacity setting to one seat', () => {
    const res = db.exec("SELECT value FROM system_settings WHERE key = 'defaultCapacityPerSlot'");
    expect(res[0]!.values[0]![0]).toBe('1');
  });
});
