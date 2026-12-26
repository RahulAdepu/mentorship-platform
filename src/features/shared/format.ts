import type { BadgeTone } from '@/components/ui/Badge';
import type { BookingDTO, UserDTO } from '@/types/domain';

/** Codes whose glossary word is not just the code in sentence case (docs/GLOSSARY.md). */
const WORDS: Record<string, string> = {
  NO_SHOW: 'No-show',
  COUNTERPARTY_ACCEPTED: 'Accepted by other candidate',
  NEEDS_FOLLOWUP: 'Needs follow-up',
  CO_FOUNDER: 'Co-Founder',
};

/**
 * The one way to show a status or other enum code as a word: "IN_PROGRESS" → "In progress",
 * "NO_SHOW" → "No-show". Never render the raw code in the UI.
 */
export function humanize(value: string): string {
  const word = WORDS[value];
  if (word) return word;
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

export const hasStarted = (b: BookingDTO): boolean => Date.parse(b.slotStartUtc) <= Date.now();

/** Confirmed and not over yet. A past one still waiting for paperwork is not upcoming. */
export const isUpcoming = (b: BookingDTO): boolean => b.status === 'CONFIRMED' && Date.parse(b.slotEndUtc) > Date.now();

export const activeStaff = (users: UserDTO[]): UserDTO[] =>
  users.filter((u) => u.role !== 'CANDIDATE' && u.status === 'ACTIVE');
