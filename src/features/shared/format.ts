import type { BadgeTone } from '@/components/ui/Badge';
import { CANONICAL_TIMEZONE, formatTimeInZone } from '@/lib/timezone';
import type { BookingDTO, UserDTO } from '@/types/domain';

/** "IN_PROGRESS" → "In progress" */
export function humanize(value: string): string {
  const text = value.replace(/_/g, ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const TONES: Record<string, BadgeTone> = {
  CONFIRMED: 'brand',
  COMPLETED: 'success',
  CANCELLED: 'neutral',
  RESCHEDULED: 'neutral',
  NO_SHOW: 'danger',
  PRESENT: 'success',
  LATE: 'warning',
  WAITING: 'brand',
  OFFERED: 'warning',
  CONVERTED: 'success',
  EXPIRED: 'neutral',
  PENDING: 'warning',
  APPROVED: 'success',
  REJECTED: 'danger',
  DEPLOYED: 'success',
  IN_PROGRESS: 'brand',
  IN_REVIEW: 'warning',
  SCHEDULED: 'brand',
  SENT: 'success',
  FAILED: 'warning',
  DEAD_LETTER: 'danger',
  STRONG_YES: 'success',
  YES: 'success',
  MAYBE: 'warning',
  NO: 'danger',
};

export const statusTone = (status: string): BadgeTone => TONES[status] ?? 'neutral';

/** Browsers label this zone "GMT+5:30"; people here say IST. */
export const formatIst = (iso: string): string =>
  formatTimeInZone(iso, CANONICAL_TIMEZONE).replace(/GMT\+5:30$/, 'IST');

export const hasStarted = (b: BookingDTO): boolean => Date.parse(b.slotStartUtc) <= Date.now();

/** Confirmed and not over yet. A past one still waiting for paperwork is not upcoming. */
export const isUpcoming = (b: BookingDTO): boolean =>
  b.status === 'CONFIRMED' && Date.parse(b.slotEndUtc) > Date.now();

export const activeStaff = (users: UserDTO[]): UserDTO[] =>
  users.filter((u) => u.role !== 'CANDIDATE' && u.status === 'ACTIVE');
