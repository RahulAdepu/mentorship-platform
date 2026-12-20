import { eq, sql } from 'drizzle-orm';
import type { DrizzleDb } from './drizzle';
import * as schema from './schema';

const slots = schema.interviewSlots;

// Counters are computed in SQL from the current row, never from a value read earlier,
// so concurrent batches can't overwrite each other. Capacity is enforced by the
// trg_slot_capacity_update trigger (migration 0002), which aborts the whole batch.
export function incrementSlotStmt(db: DrizzleDb, slotId: string, now: string) {
  return db.update(slots)
    .set({
      bookedCount: sql`${slots.bookedCount} + 1`,
      status: sql`CASE WHEN ${slots.bookedCount} + 1 >= ${slots.capacity} THEN 'FULL' ELSE ${slots.status} END`,
      updatedAt: now,
    })
    .where(eq(slots.id, slotId));
}

export function decrementSlotStmt(db: DrizzleDb, slotId: string, now: string) {
  return db.update(slots)
    .set({
      bookedCount: sql`MAX(0, ${slots.bookedCount} - 1)`,
      status: sql`CASE WHEN ${slots.status} = 'FULL' THEN 'OPEN' ELSE ${slots.status} END`,
      updatedAt: now,
    })
    .where(eq(slots.id, slotId));
}
