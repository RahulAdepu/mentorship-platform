import type { SelectOption } from '@/components/ui/Select';
import type { BookingDTO, UserDTO } from '@/types/domain';
import { busyReason, canInterview, interviewerOptionLabel, rangesOverlap } from '../../../shared/interviewers';

/**
 * The interviewer picker for one booking on the Bookings page (docs/INTERVIEWER_ASSIGNMENT.md):
 * - only ACTIVE accounts that may interview (INTERVIEWER; founders too when foundersCanInterview is on);
 * - anyone with another CONFIRMED interview at an overlapping time is listed but disabled, with the
 *   reason ("Busy 10–11 AM"), so the API's busy error is rarely hit. This includes the other seats of
 *   the same slot: a 2-seat slot needs two different interviewers;
 * - the current assignee always stays in the list (also a founder after the setting was turned off, or
 *   a suspended account), so the page shows who it is and the admin can reassign away.
 */
export function interviewerOptions(
  booking: Pick<BookingDTO, 'id' | 'slotStartUtc' | 'slotEndUtc' | 'interviewerId' | 'interviewerName'>,
  users: readonly UserDTO[],
  bookings: readonly BookingDTO[],
  foundersCanInterview: boolean | undefined,
  zone: string,
): SelectOption[] {
  const eligible = users.filter((u) => u.status === 'ACTIVE' && canInterview(u.role, foundersCanInterview));
  const options: SelectOption[] = [{ value: '', label: 'Not assigned' }];

  for (const u of eligible) {
    const label = interviewerOptionLabel(u);
    const clash =
      u.id === booking.interviewerId
        ? undefined
        : bookings.find(
            (o) =>
              o.id !== booking.id &&
              o.status === 'CONFIRMED' &&
              o.interviewerId === u.id &&
              rangesOverlap(o.slotStartUtc, o.slotEndUtc, booking.slotStartUtc, booking.slotEndUtc),
          );
    if (clash) {
      const reason = busyReason(clash.slotStartUtc, clash.slotEndUtc, zone);
      options.push({
        value: u.id,
        label: `${label} · ${reason}`,
        disabled: true,
        title: clash.candidateName ? `${reason} (with ${clash.candidateName})` : reason,
      });
    } else {
      options.push({ value: u.id, label });
    }
  }

  if (booking.interviewerId && !eligible.some((u) => u.id === booking.interviewerId)) {
    const current = users.find((u) => u.id === booking.interviewerId);
    const name = current?.fullName ?? booking.interviewerName ?? 'Unknown';
    const inactive = !current || current.status !== 'ACTIVE';
    options.push({
      value: booking.interviewerId,
      label: inactive ? `${name} (inactive)` : `${interviewerOptionLabel(current)} · not an interviewer`,
      title: inactive
        ? 'This account is not active. Choose someone else to reassign.'
        : 'Assigned before founders were taken off the interviewer list. Choose an interviewer to reassign.',
    });
  }
  return options;
}
