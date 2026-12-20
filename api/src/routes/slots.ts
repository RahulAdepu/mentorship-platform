import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize } from '../middleware/rbac';
import { loadSettings } from '../services/settings';
import type { PlatformSettings } from '../../../shared/types';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo } };

const IST_OFFSET_MIN = 330;

function isValidDateIst(dateIst: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIst)) return false;
  const p = dateIst.split('-').map(Number);
  return new Date(Date.UTC(p[0]!, p[1]! - 1, p[2]!)).toISOString().slice(0, 10) === dateIst;
}

function isSaturdayIst(dateIst: string): boolean {
  return isValidDateIst(dateIst) && new Date(dateIst + 'T00:00:00Z').getUTCDay() === 6;
}

function istDateMinToUtcIso(dateIst: string, minutesFromMidnight: number): string {
  const p = dateIst.split('-').map(Number);
  return new Date(Date.UTC(p[0]!, p[1]! - 1, p[2]!, 0, minutesFromMidnight - IST_OFFSET_MIN)).toISOString();
}

interface SlotTemplate {
  startUtc: string; endUtc: string; durationMin: number; bufferMin: number;
  capacity: number; slotType: string; label: string; status: string; bookingDeadlineUtc: string;
}

function buildTemplate(dateIst: string, settings: PlatformSettings): SlotTemplate[] {
  const startMin = settings.windowStartHourIst * 60;
  const endMin = settings.windowEndHourIst * 60;
  const dur = settings.defaultDurationMin === 45 ? 45 : 60;
  const buf = settings.bufferMinutes;

  const breaks = settings.defaultBreaks
    .filter(b => b.endMinuteIst > b.startMinuteIst && b.endMinuteIst > startMin && b.startMinuteIst < endMin)
    .map(b => ({ id: b.id, label: b.label, start: Math.max(startMin, b.startMinuteIst), end: Math.min(endMin, b.endMinuteIst) }))
    .sort((a, b) => a.start - b.start);

  const out: SlotTemplate[] = [];
  const used: Record<string, boolean> = {};
  let cursor = startMin;
  let idx = 1;

  while (cursor < endMin) {
    const active = breaks.find(b => !used[b.id] && b.start <= cursor && b.end > cursor);
    if (active) {
      used[active.id] = true;
      out.push({
        startUtc: istDateMinToUtcIso(dateIst, active.start),
        endUtc: istDateMinToUtcIso(dateIst, active.end),
        durationMin: dur, bufferMin: 0, capacity: 0,
        slotType: 'BREAK', label: active.label, status: 'BLOCKED',
        bookingDeadlineUtc: istDateMinToUtcIso(dateIst, active.start),
      });
      cursor = active.end;
      continue;
    }
    const slotEnd = cursor + dur;
    if (slotEnd > endMin) break;
    const overlapping = breaks.find(b => !used[b.id] && b.start < slotEnd && b.end > cursor);
    if (overlapping) { cursor = overlapping.start; continue; }

    out.push({
      startUtc: istDateMinToUtcIso(dateIst, cursor),
      endUtc: istDateMinToUtcIso(dateIst, slotEnd),
      durationMin: dur, bufferMin: buf,
      capacity: settings.defaultCapacityPerSlot,
      slotType: 'INTERVIEW', label: `Slot ${idx}`, status: 'OPEN',
      bookingDeadlineUtc: istDateMinToUtcIso(dateIst, cursor - settings.bookingDeadlineHours * 60),
    });
    idx++;
    cursor = slotEnd + buf;
  }
  return out;
}

function toSlotDTO(s: Record<string, unknown>) {
  const cap = Number(s.capacity ?? 0);
  const booked = Number(s.booked_count ?? 0);
  return {
    id: s.id as string,
    dateIst: s.date_ist as string,
    startUtc: s.start_utc as string,
    endUtc: s.end_utc as string,
    durationMin: Number(s.duration_min) === 45 ? 45 : 60,
    bufferMin: Number(s.buffer_min ?? 0),
    capacity: cap,
    bookedCount: booked,
    availableSeats: Math.max(0, cap - booked),
    slotType: s.slot_type as string,
    label: s.label as string,
    status: s.status as string,
    bookingDeadlineUtc: s.booking_deadline_utc as string,
  };
}

export function slotsRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    const db = c.env.DB;
    const dateIst = c.req.query('dateIst') || '';

    let sql = "SELECT * FROM interview_slots WHERE status != 'CANCELLED'";
    const binds: string[] = [];
    if (dateIst) { sql += ' AND date_ist = ?'; binds.push(dateIst); }
    sql += ' ORDER BY start_utc ASC';

    const rows = await db.prepare(sql).bind(...binds).all();
    return ok(c, rows.results.map(toSlotDTO));
  });

  app.post('/generate', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'slots.manage');
    const db = c.env.DB;
    const body = await c.req.json();
    const dateIst = String(body.dateIst ?? '');

    if (!isSaturdayIst(dateIst)) throw new AppError('VALIDATION_ERROR', 'Only Saturday dates are permitted for interview slots.');

    const existing = await db.prepare(
      "SELECT * FROM interview_slots WHERE date_ist = ? AND status != 'CANCELLED'"
    ).bind(dateIst).all();

    if (existing.results.some(s => Number(s.booked_count ?? 0) > 0)) {
      throw new AppError('CONFLICT', 'This Saturday already has booked interviews. Edit slots or block breaks individually.');
    }
    if (existing.results.length > 0 && body.replaceOpenUnbooked !== true) {
      throw new AppError('CONFLICT', 'Slots already exist for this Saturday. Choose replace to regenerate from template.');
    }

    const bookingsWithSlots = await db.prepare(
      "SELECT DISTINCT slot_id FROM bookings WHERE slot_id IN (SELECT id FROM interview_slots WHERE date_ist = ?)"
    ).bind(dateIst).all();
    const referenced = new Set(bookingsWithSlots.results.map(r => r.slot_id as string));

    const stmts: D1PreparedStatement[] = [];
    for (const s of existing.results) {
      if (referenced.has(s.id as string)) {
        stmts.push(db.prepare("UPDATE interview_slots SET status = 'CANCELLED', updated_at = ? WHERE id = ?").bind(new Date().toISOString(), s.id));
      } else {
        stmts.push(db.prepare('DELETE FROM interview_slots WHERE id = ?').bind(s.id));
      }
    }

    const settings = await loadSettings(db);
    const template = buildTemplate(dateIst, settings);
    const now = new Date().toISOString();

    for (const slot of template) {
      const id = generateId('slt');
      stmts.push(db.prepare(
        `INSERT INTO interview_slots (id, date_ist, start_utc, end_utc, duration_min, buffer_min, capacity, booked_count, slot_type, label, status, booking_deadline_utc, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`
      ).bind(id, dateIst, slot.startUtc, slot.endUtc, slot.durationMin, slot.bufferMin, slot.capacity, slot.slotType, slot.label, slot.status, slot.bookingDeadlineUtc, now, now));
    }

    if (stmts.length) await db.batch(stmts);

    await appendAudit(db, actor, 'slots.generateSaturday', 'interview_slots', dateIst, `Generated ${template.length} slots for ${dateIst}`);

    const created = await db.prepare(
      "SELECT * FROM interview_slots WHERE date_ist = ? AND status != 'CANCELLED' ORDER BY start_utc ASC"
    ).bind(dateIst).all();
    return ok(c, created.results.map(toSlotDTO));
  });

  app.patch('/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'slots.manage');
    const db = c.env.DB;
    const slotId = c.req.param('id');
    const body = await c.req.json();

    const slot = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(slotId).first();
    if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');

    const isBreak = slot.slot_type === 'BREAK';
    let booked = Number(slot.booked_count ?? 0);
    let capacity = Number(slot.capacity ?? 0);

    if (body.status !== undefined && !['OPEN', 'BLOCKED', 'CANCELLED'].includes(body.status)) {
      throw new AppError('VALIDATION_ERROR', 'Choose a valid slot status.');
    }
    if (isBreak && body.status === 'OPEN') throw new AppError('VALIDATION_ERROR', 'Panel breaks cannot be opened for booking.');
    if (body.status === 'CANCELLED' && booked > 0) throw new AppError('CONFLICT', 'Cancel or move the bookings in this slot first.');

    if (body.capacity !== undefined && !isBreak) {
      capacity = Math.round(Number(body.capacity));
      if (capacity < 1 || capacity > 100) throw new AppError('VALIDATION_ERROR', 'Capacity per slot must be at least 1.');
      if (capacity < booked) throw new AppError('CONFLICT', 'Capacity cannot be lower than current booked count.');
    }

    let status = body.status ?? slot.status as string;
    if (status === 'OPEN' || status === 'FULL') status = booked >= capacity ? 'FULL' : 'OPEN';

    const now = new Date().toISOString();
    const label = body.label !== undefined ? sanitize(body.label, 100) : slot.label as string;
    await db.prepare(
      'UPDATE interview_slots SET capacity = ?, status = ?, label = ?, updated_at = ? WHERE id = ?'
    ).bind(capacity, status, label, now, slotId).run();

    await appendAudit(db, actor, 'slots.update', 'interview_slots', slotId, `Updated ${label} (${status})`);

    const updated = await db.prepare('SELECT * FROM interview_slots WHERE id = ?').bind(slotId).first();
    return ok(c, toSlotDTO(updated!));
  });

  return app;
}
