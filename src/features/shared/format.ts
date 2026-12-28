import type { BadgeTone } from '@/components/ui/Badge';
import { formatSlot } from '@/lib/datetime';
import { formatHandle } from '../../../shared/username';
import type { BookingDTO, SlotSwitchRequestDTO, UserDTO } from '@/types/domain';

/**
 * The "@username" in a holder or swap name from the API, or null when that person has none yet, so
 * the screen can use neutral words instead of "by Booked" or "Ask Booked" (docs/USERNAMES.md).
 */
export const handleOf = (name: string | null | undefined): string | null =>
  name && name !== formatHandle(null) ? name : null;

/** Staff text: "Ananya Verma (@ananya_v)", or the name alone without a username. */
export const withHandle = (name: string | null | undefined, username: string | null | undefined): string =>
  username ? `${name} (${formatHandle(username)})` : (name ?? '');

/** Codes whose glossary word is not just the code in sentence case (docs/GLOSSARY.md). */
const WORDS: Record<string, string> = {
  NO_SHOW: 'No-show',
  COUNTERPARTY_ACCEPTED: 'Accepted by other candidate',
  NEEDS_FOLLOWUP: 'Needs follow-up',
  CO_FOUNDER: 'Co-Founder',
  EXPIRED: 'Expired',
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

/** A switch request (swap or admin) still waiting for an answer. */
export const isOpenSwitch = (s: { status: string }): boolean =>
  s.status === 'PENDING' || s.status === 'COUNTERPARTY_ACCEPTED';

type SwitchRequestSlots = Pick<
  SlotSwitchRequestDTO,
  | 'currentSlotLabel'
  | 'currentSlotStartUtc'
  | 'currentSlotEndUtc'
  | 'targetSlotLabel'
  | 'targetSlotStartUtc'
  | 'targetSlotEndUtc'
>;

/** The requester's slot of a switch request as a time in `zone` ("Sat, Jan 2 · 8–9 AM EST"); the label if no time. */
export const switchCurrentSlotText = (r: SwitchRequestSlots, zone: string): string =>
  r.currentSlotStartUtc ? formatSlot(r.currentSlotStartUtc, r.currentSlotEndUtc, zone) : r.currentSlotLabel;

/** The target slot of a switch request as a time in `zone`; the label if no time; null if the slot is gone. */
export const switchTargetSlotText = (r: SwitchRequestSlots, zone: string): string | null =>
  r.targetSlotStartUtc ? formatSlot(r.targetSlotStartUtc, r.targetSlotEndUtc, zone) : r.targetSlotLabel;

export const hasStarted = (b: BookingDTO): boolean => Date.parse(b.slotStartUtc) <= Date.now();

/** Confirmed and not over yet. A past one still waiting for paperwork is not upcoming. */
export const isUpcoming = (b: BookingDTO): boolean => b.status === 'CONFIRMED' && Date.parse(b.slotEndUtc) > Date.now();

export const activeStaff = (users: UserDTO[]): UserDTO[] =>
  users.filter((u) => u.role !== 'CANDIDATE' && u.status === 'ACTIVE');
