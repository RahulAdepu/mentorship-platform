import { Hono, type Context } from 'hono';
import { and, asc, eq, ne, inArray, type SQL } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import type { Env, ActorInfo } from '../env';
import { AppError } from '../lib/errors';
import { readJsonObject } from '../lib/body';
import { generateId } from '../lib/crypto';
import { sanitize } from '../lib/validate';
import { ok } from '../lib/response';
import { appendAudit } from '../db/audit';
import { authorize } from '../middleware/rbac';
import { loadSettings } from '../services/settings';
import { getDb } from '../db/drizzle';
import * as schema from '../db/schema';
import type { PlatformSettings } from '../../../shared/types';
import { formatHandle } from '../../../shared/username';
import { SLOT_BOOKED_MESSAGE, formatIstRange, istMinuteOfDay, validateSlotTimeEdit } from '../../../shared/slot-edit';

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
  startUtc: string;
  endUtc: string;
  durationMin: number;
  bufferMin: number;
  capacity: number;
  slotType: string;
  label: string;
  status: string;
  bookingDeadlineUtc: string;
}

function buildTemplate(dateIst: string, settings: PlatformSettings): SlotTemplate[] {
  const startMin = settings.windowStartHourIst * 60;
  const endMin = settings.windowEndHourIst * 60;
  const dur = settings.defaultDurationMin === 45 ? 45 : 60;
  const buf = settings.bufferMinutes;

  const breaks = settings.defaultBreaks
    .filter((b) => b.endMinuteIst > b.startMinuteIst && b.endMinuteIst > startMin && b.startMinuteIst < endMin)
    .map((b) => ({
      id: b.id,
      label: b.label,
      start: Math.max(startMin, b.startMinuteIst),
      end: Math.min(endMin, b.endMinuteIst),
    }))
    .sort((a, b) => a.start - b.start);

  const out: SlotTemplate[] = [];
  const used: Record<string, boolean> = {};
  let cursor = startMin;
  let idx = 1;

  while (cursor < endMin) {
    const active = breaks.find((b) => !used[b.id] && b.start <= cursor && b.end > cursor);
    if (active) {
      used[active.id] = true;
      out.push({
        startUtc: istDateMinToUtcIso(dateIst, active.start),
        endUtc: istDateMinToUtcIso(dateIst, active.end),
        durationMin: dur,
        bufferMin: 0,
        capacity: 0,
        slotType: 'BREAK',
        label: active.label,
        status: 'BLOCKED',
        bookingDeadlineUtc: istDateMinToUtcIso(dateIst, active.start),
      });
      cursor = active.end;
      continue;
    }
    const slotEnd = cursor + dur;
    if (slotEnd > endMin) break;
    const overlapping = breaks.find((b) => !used[b.id] && b.start < slotEnd && b.end > cursor);
    if (overlapping) {
      cursor = overlapping.start;
      continue;
    }

    out.push({
      startUtc: istDateMinToUtcIso(dateIst, cursor),
      endUtc: istDateMinToUtcIso(dateIst, slotEnd),
      durationMin: dur,
      bufferMin: buf,
      capacity: 1, // one seat, whatever a restored or old stored setting says
      slotType: 'INTERVIEW',
      label: `Slot ${idx}`,
      status: 'OPEN',
      bookingDeadlineUtc: istDateMinToUtcIso(dateIst, cursor - settings.bookingDeadlineHours * 60),
    });
    idx++;
    cursor = slotEnd + buf;
  }
  return out;
}

type SlotRow = typeof schema.interviewSlots.$inferSelect;

function isDuplicateSlotStart(err: unknown): boolean {
  const text =
    err instanceof Error ? `${err.message} ${String((err as { cause?: unknown }).cause ?? '')}` : String(err);
  return /UNIQUE constraint failed: interview_slots\.date_ist, interview_slots\.start_utc|idx_slots_one_live_interview_per_start/.test(
    text,
  );
}

type SlotHolder = { holderName: string | null; heldByMe: boolean };
const NO_HOLDER: SlotHolder = { holderName: null, heldByMe: false };

/**
 * Slots with who holds them, read in one query. Only the holder's @username (or "Booked") leaves the server: never another
 * candidate's full name, email or id. A legacy two-seat slot names its earliest confirmed booking.
 */
async function listSlotDTOs(ddb: ReturnType<typeof getDb>, viewerId: string, where: SQL | undefined) {
  const rows = await ddb
    .select({
      slot: schema.interviewSlots,
      candidateId: schema.bookings.candidateId,
      username: schema.users.username,
    })
    .from(schema.interviewSlots)
    .leftJoin(
      schema.bookings,
      and(eq(schema.bookings.slotId, schema.interviewSlots.id), eq(schema.bookings.status, 'CONFIRMED')),
    )
    .leftJoin(schema.users, eq(schema.users.id, schema.bookings.candidateId))
    .where(where)
    .orderBy(asc(schema.interviewSlots.startUtc), asc(schema.bookings.createdAt), asc(schema.bookings.id))
    .all();

  const bySlot = new Map<string, { slot: SlotRow; holder: SlotHolder }>();
  for (const { slot, candidateId, username } of rows) {
    let entry = bySlot.get(slot.id);
    if (!entry) {
      const holderName = candidateId && slot.slotType !== 'BREAK' ? formatHandle(username) : null;
      entry = { slot, holder: { holderName, heldByMe: false } };
      bySlot.set(slot.id, entry);
    }
    if (candidateId === viewerId) entry.holder.heldByMe = true;
  }
  return Array.from(bySlot.values(), ({ slot, holder }) => toSlotDTO(slot, holder));
}

function toSlotDTO(s: SlotRow, holder: SlotHolder = NO_HOLDER) {
  const cap = Number(s.capacity ?? 0);
  const booked = Number(s.bookedCount ?? 0);
  return {
    id: s.id,
    dateIst: s.dateIst,
    startUtc: s.startUtc,
    endUtc: s.endUtc,
    durationMin: Number(s.durationMin) === 45 ? 45 : 60,
    bufferMin: Number(s.bufferMin ?? 0),
    capacity: cap,
    bookedCount: booked,
    availableSeats: Math.max(0, cap - booked),
    slotType: s.slotType as string,
    label: s.label,
    status: s.status as string,
    bookingDeadlineUtc: s.bookingDeadlineUtc,
    ...holder,
  };
}

/**
 * PATCH /api/slots/:id with startMinuteIst and/or durationMin: move or resize a slot or panel break.
 *
 * Rules (shared/slot-edit.ts holds the pure ones): nobody may have booked it, it must not be in the past,
 * it stays on its IST day, 5-minute marks, 15-180 min, and it may not overlap another live slot/break.
 * The booking check is the guarded UPDATE below (`booked_count = 0`, kept by DB triggers), so a booking
 * that lands between our read and our write makes the update change 0 rows and we answer CONFLICT.
 * The booking deadline is recomputed from the new start; the label stays.
 */
async function editSlotTime(
  c: Context<HonoEnv>,
  ddb: ReturnType<typeof getDb>,
  actor: ActorInfo,
  slot: SlotRow,
  body: Record<string, unknown>,
) {
  if (slot.status === 'CANCELLED') throw new AppError('CONFLICT', 'This slot was cancelled, so it cannot be edited.');
  if (Number(slot.bookedCount ?? 0) > 0) throw new AppError('CONFLICT', SLOT_BOOKED_MESSAGE);

  const others = await ddb
    .select()
    .from(schema.interviewSlots)
    .where(and(eq(schema.interviewSlots.dateIst, slot.dateIst), ne(schema.interviewSlots.status, 'CANCELLED')))
    .all();

  const result = validateSlotTimeEdit({
    slot,
    startMinuteIst: body.startMinuteIst,
    durationMin: body.durationMin,
    others,
  });
  if (!result.ok) throw new AppError(result.code, result.message);

  const settings = await loadSettings(ddb);
  // Breaks are never bookable, so their "deadline" is simply their start (as /generate does).
  const deadlineMs =
    slot.slotType === 'BREAK'
      ? new Date(result.startUtc).getTime()
      : new Date(result.startUtc).getTime() - settings.bookingDeadlineHours * 3_600_000;

  let changes = 0;
  try {
    const [updated] = await ddb.batch([
      ddb
        .update(schema.interviewSlots)
        .set({
          startUtc: result.startUtc,
          endUtc: result.endUtc,
          // A break's duration_min is the template's slot length, not its own length (and is CHECKed to 45/60).
          ...(slot.slotType === 'BREAK' ? {} : { durationMin: result.durationMin }),
          bookingDeadlineUtc: new Date(deadlineMs).toISOString(),
          updatedAt: new Date().toISOString(),
        })
        // The race guard: only an unbooked, still-live slot is written.
        .where(
          and(
            eq(schema.interviewSlots.id, slot.id),
            eq(schema.interviewSlots.bookedCount, 0),
            ne(schema.interviewSlots.status, 'CANCELLED'),
          ),
        ),
    ]);
    changes = updated.meta?.changes ?? 0;
  } catch (err) {
    if (isDuplicateSlotStart(err)) {
      throw new AppError('CONFLICT', 'Another live slot already starts at this time on this Saturday.');
    }
    throw err;
  }
  if (!changes) throw new AppError('CONFLICT', SLOT_BOOKED_MESSAGE);

  const from = formatIstRange(slot.startUtc, slot.endUtc);
  const to = formatIstRange(result.startUtc, result.endUtc);
  await appendAudit(ddb, actor, 'slots.update', 'interview_slots', slot.id, `Moved ${slot.label} to ${to}`, {
    from: { startUtc: slot.startUtc, endUtc: slot.endUtc, startMinuteIst: istMinuteOfDay(slot.startUtc), text: from },
    to: { startUtc: result.startUtc, endUtc: result.endUtc, startMinuteIst: result.startMinuteIst, text: to },
  });

  const fresh = await ddb.select().from(schema.interviewSlots).where(eq(schema.interviewSlots.id, slot.id)).get();
  return ok(c, toSlotDTO(fresh!));
}

export function slotsRoutes() {
  const app = new Hono<HonoEnv>();

  app.get('/', async (c) => {
    const ddb = getDb(c.env.DB);
    const dateIst = c.req.query('dateIst') || '';

    const where = and(
      ne(schema.interviewSlots.status, 'CANCELLED'),
      dateIst ? eq(schema.interviewSlots.dateIst, dateIst) : undefined,
    );
    return ok(c, await listSlotDTOs(ddb, c.get('actor').id, where));
  });

  app.post('/generate', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'slots.manage');
    const ddb = getDb(c.env.DB);
    const body = await readJsonObject(c);
    const dateIst = String(body.dateIst ?? '');

    if (!isSaturdayIst(dateIst))
      throw new AppError('VALIDATION_ERROR', 'Only Saturday dates are permitted for interview slots.');

    const existing = await ddb
      .select()
      .from(schema.interviewSlots)
      .where(and(eq(schema.interviewSlots.dateIst, dateIst), ne(schema.interviewSlots.status, 'CANCELLED')))
      .all();

    if (existing.some((s) => Number(s.bookedCount ?? 0) > 0)) {
      throw new AppError(
        'CONFLICT',
        'This Saturday already has booked interviews. Edit slots or block breaks individually.',
      );
    }
    if (existing.length > 0 && body.replaceOpenUnbooked !== true) {
      throw new AppError(
        'CONFLICT',
        'Slots already exist for this Saturday. Choose replace to regenerate from template.',
      );
    }

    // Any slot another row points at (bookings, waitlist preferences, switch-request targets)
    // must be cancelled rather than deleted, or the delete fails the foreign key.
    const slotsOfDay = ddb
      .select({ id: schema.interviewSlots.id })
      .from(schema.interviewSlots)
      .where(eq(schema.interviewSlots.dateIst, dateIst));
    const [bookingRefs, waitlistRefs, switchRefs] = await Promise.all([
      ddb
        .selectDistinct({ slotId: schema.bookings.slotId })
        .from(schema.bookings)
        .where(inArray(schema.bookings.slotId, slotsOfDay))
        .all(),
      ddb
        .selectDistinct({ slotId: schema.waitlists.preferredSlotId })
        .from(schema.waitlists)
        .where(inArray(schema.waitlists.preferredSlotId, slotsOfDay))
        .all(),
      ddb
        .selectDistinct({ slotId: schema.slotSwitchRequests.targetSlotId })
        .from(schema.slotSwitchRequests)
        .where(inArray(schema.slotSwitchRequests.targetSlotId, slotsOfDay))
        .all(),
    ]);
    const referenced = new Set([...bookingRefs, ...waitlistRefs, ...switchRefs].map((r) => r.slotId));

    // Deletes/cancels/inserts all go through one D1 batch (single implicit transaction).
    const stmts: BatchItem<'sqlite'>[] = [];
    for (const s of existing) {
      if (referenced.has(s.id)) {
        stmts.push(
          ddb
            .update(schema.interviewSlots)
            .set({ status: 'CANCELLED', updatedAt: new Date().toISOString() })
            .where(eq(schema.interviewSlots.id, s.id)),
        );
      } else {
        stmts.push(ddb.delete(schema.interviewSlots).where(eq(schema.interviewSlots.id, s.id)));
      }
    }

    const settings = await loadSettings(ddb);
    const template = buildTemplate(dateIst, settings);
    const now = new Date().toISOString();

    for (const slot of template) {
      stmts.push(
        ddb.insert(schema.interviewSlots).values({
          id: generateId('slt'),
          dateIst,
          startUtc: slot.startUtc,
          endUtc: slot.endUtc,
          durationMin: slot.durationMin,
          bufferMin: slot.bufferMin,
          capacity: slot.capacity,
          bookedCount: 0,
          slotType: slot.slotType as SlotRow['slotType'],
          label: slot.label,
          status: slot.status as SlotRow['status'],
          bookingDeadlineUtc: slot.bookingDeadlineUtc,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }

    try {
      if (stmts.length) await ddb.batch(stmts as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]);
    } catch (err) {
      // idx_slots_one_live_interview_per_start (migration 0004): a concurrent generate won.
      if (isDuplicateSlotStart(err)) {
        throw new AppError(
          'CONFLICT',
          'Slots for this Saturday were just changed by another request. Refresh and try again.',
        );
      }
      throw err;
    }

    await appendAudit(
      ddb,
      actor,
      'slots.generateSaturday',
      'interview_slots',
      dateIst,
      `Generated ${template.length} ${template.length === 1 ? 'slot' : 'slots'} for ${dateIst}`,
    );

    const created = await ddb
      .select()
      .from(schema.interviewSlots)
      .where(and(eq(schema.interviewSlots.dateIst, dateIst), ne(schema.interviewSlots.status, 'CANCELLED')))
      .orderBy(asc(schema.interviewSlots.startUtc))
      .all();
    return ok(
      c,
      created.map((s) => toSlotDTO(s)),
    );
  });

  app.patch('/:id', async (c) => {
    const actor = c.get('actor');
    authorize(actor.role, 'slots.manage');
    const ddb = getDb(c.env.DB);
    const slotId = c.req.param('id');
    const body = await readJsonObject(c);

    const slot = await ddb.select().from(schema.interviewSlots).where(eq(schema.interviewSlots.id, slotId)).get();
    if (!slot) throw new AppError('NOT_FOUND', 'Slot not found.');

    // Moving a slot in time is its own operation; it never mixes with status/capacity/label changes.
    if (body.startMinuteIst !== undefined || body.durationMin !== undefined) {
      if (body.status !== undefined || body.capacity !== undefined || body.label !== undefined) {
        throw new AppError('VALIDATION_ERROR', "Change a slot's time on its own, separately from other settings.");
      }
      return editSlotTime(c, ddb, actor, slot, body);
    }

    const isBreak = slot.slotType === 'BREAK';
    const booked = Number(slot.bookedCount ?? 0);
    let capacity = Number(slot.capacity ?? 0);

    if (body.status !== undefined && !['OPEN', 'BLOCKED', 'CANCELLED'].includes(body.status)) {
      throw new AppError('VALIDATION_ERROR', 'Choose a valid slot status.');
    }
    if (isBreak && body.status === 'OPEN')
      throw new AppError('VALIDATION_ERROR', 'Panel breaks cannot be opened for booking.');
    if (body.status === 'CANCELLED' && booked > 0)
      throw new AppError('CONFLICT', 'Cancel or move the bookings in this slot first.');

    if (body.capacity !== undefined && !isBreak) {
      if (body.capacity !== 1) throw new AppError('VALIDATION_ERROR', 'Each slot seats one candidate.');
      capacity = 1;
      if (capacity < booked) throw new AppError('CONFLICT', 'Capacity cannot be lower than current booked count.');
    }

    let status: string = body.status ?? slot.status;
    if (status === 'OPEN' || status === 'FULL') status = booked >= capacity ? 'FULL' : 'OPEN';

    const now = new Date().toISOString();
    const label = body.label !== undefined ? sanitize(body.label, 100) : slot.label;
    try {
      await ddb
        .update(schema.interviewSlots)
        .set({ capacity, status: status as SlotRow['status'], label, updatedAt: now })
        .where(eq(schema.interviewSlots.id, slotId))
        .run();
    } catch (err) {
      // Re-opening a cancelled slot whose start time has since been regenerated.
      if (isDuplicateSlotStart(err)) {
        throw new AppError('CONFLICT', 'Another live slot already starts at this time on this Saturday.');
      }
      throw err;
    }

    await appendAudit(ddb, actor, 'slots.update', 'interview_slots', slotId, `Updated ${label} (${status})`);

    const [updated] = await listSlotDTOs(ddb, actor.id, eq(schema.interviewSlots.id, slotId));
    return ok(c, updated!);
  });

  return app;
}
