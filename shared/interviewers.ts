// Who may be assigned to interview a candidate, and the "already busy" message.
// Shared by the Worker (api/src/routes/admin.ts), the local demo adapter and the Bookings page, so
// the rule and the wording are the same everywhere. Rules: docs/INTERVIEWER_ASSIGNMENT.md.

import { IST_ZONE, formatTimeRange } from './datetime';
import type { Role } from './types';

type DateInput = string | number | Date;

/** Roles that run the platform. They are not interviewers unless `foundersCanInterview` is on. */
export const FOUNDER_ROLES: readonly Role[] = ['FOUNDER', 'CO_FOUNDER'];

/**
 * True when a user with this role may be assigned to a new interview. By default only INTERVIEWER;
 * with the `foundersCanInterview` setting on, FOUNDER and CO_FOUNDER as well. Candidates never.
 * (Status is checked separately: only ACTIVE accounts can be assigned.)
 */
export function canInterview(role: Role, foundersCanInterview: boolean | undefined): boolean {
  if (role === 'INTERVIEWER') return true;
  return Boolean(foundersCanInterview) && FOUNDER_ROLES.includes(role);
}

/** Two time ranges overlap when each starts before the other ends (touching ends do not overlap). */
export function rangesOverlap(aStart: DateInput, aEnd: DateInput, bStart: DateInput, bEnd: DateInput): boolean {
  return new Date(aStart).getTime() < new Date(bEnd).getTime() && new Date(bStart).getTime() < new Date(aEnd).getTime();
}

/** Picker label: "Asha Rao", or "Rahul Adepu (Founder)" for a founder or co-founder. */
export function interviewerOptionLabel(user: { fullName: string; role: Role }): string {
  if (user.role === 'FOUNDER') return `${user.fullName} (Founder)`;
  if (user.role === 'CO_FOUNDER') return `${user.fullName} (Co-founder)`;
  return user.fullName;
}

/** Why an interviewer cannot be assigned: "Busy 10–11 AM" (in the viewer's zone). */
export function busyReason(startUtc: DateInput, endUtc: DateInput, timeZone: string): string {
  return `Busy ${formatTimeRange(startUtc, endUtc, timeZone)}`;
}

/**
 * The CONFLICT message when an interviewer already has an overlapping interview:
 * "Asha Rao already has an interview 10–11 AM IST (with Ravi Kumar). Choose another interviewer or time."
 */
export function interviewerBusyMessage(
  interviewerName: string,
  clash: { startUtc: DateInput; endUtc: DateInput; candidateName?: string | null },
): string {
  const range = formatTimeRange(clash.startUtc, clash.endUtc, IST_ZONE);
  const withWhom = clash.candidateName ? ` (with ${clash.candidateName})` : '';
  return `${interviewerName || 'This interviewer'} already has an interview ${range} IST${withWhom}. Choose another interviewer or time.`;
}

/** The VALIDATION_ERROR message when the chosen person may not interview. */
export function notAnInterviewerMessage(foundersCanInterview: boolean | undefined): string {
  return foundersCanInterview
    ? 'Choose an active interviewer, founder or co-founder.'
    : 'Choose an active interviewer. Founders are not interviewers unless "Founders can interview" is on in Settings.';
}
