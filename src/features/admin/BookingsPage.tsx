import { useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarPlus } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { CollapsibleGroup } from '@/components/ui/CollapsibleGroup';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { useAuth } from '@/features/auth/AuthContext';
import {
  humanize,
  isOpenSwitch,
  isUpcoming,
  statusTone,
  switchCurrentSlotText,
  switchTargetSlotText,
  withHandle,
} from '@/features/shared/format';
import { IST_ZONE, dayKey, formatDateTime, formatSlot, formatTimeRange, groupByDay } from '@/lib/datetime';
import { defaultOpenKeys } from '@/lib/dateGroups';
import { plural } from '@/lib/plural';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { PageHeader } from '@/features/shared/PageHeader';
import { getErrorMessage } from '@/lib/errorMessages';
import { ViewProfileButton } from '@/features/profile/ViewProfileDialog';
import { useAllBookings } from '@/hooks/useBookings';
import { useSlots } from '@/hooks/useSlots';
import { useUsers } from '@/hooks/useUsers';
import { useSettings } from '@/hooks/useSettings';
import { interviewerOptions } from './interviewerOptions';
import {
  useAllWaitlists,
  useAllSwitchRequests,
  useManualBooking,
  useAssignInterviewer,
  useUpdateWaitlistStatus,
  useReviewSwitchRequest,
} from '@/hooks/useAdmin';
import { useCancelBooking } from '@/hooks/useBookings';
import type { BookingDTO, SlotSwitchRequestDTO, WaitlistDTO } from '@/types/domain';

type Tab = 'bookings' | 'waitlist' | 'switches';
type Dialog =
  | { kind: 'book'; candidateId: string; dateIst?: string }
  | { kind: 'cancel'; booking: BookingDTO }
  | { kind: 'approve'; request: SlotSwitchRequestDTO }
  | { kind: 'reject'; request: SlotSwitchRequestDTO };

/** Swaps are settled between the candidates, so only admin requests wait for review. */
const needsReview = (s: SlotSwitchRequestDTO) => s.kind === 'ADMIN' && isOpenSwitch(s);
const isActiveWait = (w: WaitlistDTO) => w.status === 'WAITING' || w.status === 'OFFERED';

export function BookingsPage() {
  const { token } = useAuth();
  const { zone } = useDisplayZone();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: Tab = requested === 'waitlist' || requested === 'switches' ? requested : 'bookings';

  const bookingsQuery = useAllBookings(token);
  const waitlistsQuery = useAllWaitlists(token);
  const switchesQuery = useAllSwitchRequests(token);
  const { data: bookingsData = [] } = bookingsQuery;
  const { data: waitlistsData = [] } = waitlistsQuery;
  const { data: switchesData = [] } = switchesQuery;
  const { data: usersData = [] } = useUsers(token);
  const { data: slotsData = [] } = useSlots(token);
  const { data: settings } = useSettings(token);

  // Each tab shows its own list's loading / error state; the page waits for the bookings list.
  const loading = bookingsQuery.isLoading;
  const error = bookingsQuery.error;

  const manualBooking = useManualBooking(token);
  const cancelBookingMut = useCancelBooking(token);
  const assignInterviewer = useAssignInterviewer(token);
  const updateWaitlistStatus = useUpdateWaitlistStatus(token);
  const reviewSwitchRequest = useReviewSwitchRequest(token);

  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [filter, setFilter] = useState('UPCOMING');
  const [candidateId, setCandidateId] = useState('');
  const [slotId, setSlotId] = useState('');
  const [text, setText] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<WaitlistDTO | null>(null);

  function open(next: Dialog) {
    setActionError(null);
    setNotice(null);
    setText('');
    // Approving starts on the slot the candidate asked for, when it is still free.
    const asked = next.kind === 'approve' ? next.request.targetSlotId : null;
    setSlotId(openSlots.find((s) => s.id === asked)?.id ?? '');
    setCandidateId(next.kind === 'book' ? next.candidateId : '');
    setDialog(next);
  }

  async function change(key: string, fn: () => Promise<unknown>, successMsg: string) {
    setActionError(null);
    setNotice(null);
    setBusy(key);
    try {
      await fn();
      setNotice(successMsg);
      setDialog(null);
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  function submitDialog(e: FormEvent) {
    e.preventDefault();
    if (!dialog) return;
    if (dialog.kind === 'book') {
      void change(
        'dialog',
        () => manualBooking.mutateAsync({ candidateId, slotId, topicNote: text }),
        'Interview booked.',
      );
    } else if (dialog.kind === 'approve') {
      void change(
        'dialog',
        () =>
          reviewSwitchRequest.mutateAsync({
            switchRequestId: dialog.request.id,
            decision: 'APPROVE',
            targetSlotId: slotId,
          }),
        'Approved. The booking has moved to the new slot.',
      );
    } else if (dialog.kind === 'cancel') {
      void change(
        'dialog',
        () => cancelBookingMut.mutateAsync({ bookingId: dialog.booking.id, reason: text }),
        'Booking cancelled.',
      );
    } else {
      void change(
        'dialog',
        () =>
          reviewSwitchRequest.mutateAsync({
            switchRequestId: dialog.request.id,
            decision: 'REJECT',
            reviewNote: text,
          }),
        'Request rejected. The original booking stands.',
      );
    }
  }

  const bookingDays = useMemo(() => {
    const list = bookingsData
      .filter((b) => (filter === 'ALL' ? true : filter === 'UPCOMING' ? isUpcoming(b) : b.status === filter))
      .sort((a, b) =>
        filter === 'UPCOMING'
          ? a.slotStartUtc.localeCompare(b.slotStartUtc)
          : b.slotStartUtc.localeCompare(a.slotStartUtc),
      );
    return groupByDay(list, (b) => b.slotStartUtc, zone);
  }, [bookingsData, filter, zone]);
  // Which date groups start open (past ones collapsed; see docs/BOOKINGS_VIEW.md).
  const today = dayKey(new Date(), zone);
  const openBookingDays = useMemo(
    () =>
      defaultOpenKeys(
        bookingDays.map((d) => d.key),
        today,
      ),
    [bookingDays, today],
  );
  // The waiting list is grouped by target Saturday (an India calendar date), soonest first.
  const waitDays = useMemo(() => {
    const list = [...waitlistsData].sort((a, b) => a.targetDateIst.localeCompare(b.targetDateIst));
    return groupByDay(list, (w) => `${w.targetDateIst}T12:00:00+05:30`, IST_ZONE);
  }, [waitlistsData]);
  const openWaitDays = useMemo(
    () =>
      defaultOpenKeys(
        waitDays.map((d) => d.key),
        dayKey(new Date(), IST_ZONE),
      ),
    [waitDays],
  );
  const candidates = usersData.filter((u) => u.role === 'CANDIDATE' && u.status !== 'SUSPENDED');
  const dialogDate = dialog?.kind === 'book' ? dialog.dateIst : undefined;
  const openSlots = slotsData.filter(
    (s) =>
      s.slotType === 'INTERVIEW' &&
      s.status === 'OPEN' &&
      Date.parse(s.startUtc) > Date.now() &&
      (!dialogDate || s.dateIst === dialogDate),
  );

  return (
    <div className="space-y-8">
      <PageHeader
        title="Bookings"
        description="Assign interviewers, book on a candidate's behalf, and handle waitlist and switch requests."
        action={
          <Button
            onClick={() => open({ kind: 'book', candidateId: '' })}
            disabled={loading}
            leftIcon={<CalendarPlus className="h-4 w-4" aria-hidden="true" />}
          >
            Book for a candidate
          </Button>
        }
      />

      {!dialog && actionError && <Alert tone="error">{actionError}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {error && (
        <ErrorState title="Couldn't load bookings" error={error} onRetry={() => void bookingsQuery.refetch()} />
      )}
      {loading && !error && <LoadingState label="Loading bookings..." />}

      {!loading && !error && (
        <>
          <Tabs<Tab>
            label="Booking sections"
            value={tab}
            onChange={(next) => setParams(next === 'bookings' ? {} : { tab: next }, { replace: true })}
            items={[
              { value: 'bookings', label: 'Bookings', count: bookingsData.filter(isUpcoming).length },
              { value: 'waitlist', label: 'Waiting list', count: waitlistsData.filter(isActiveWait).length },
              { value: 'switches', label: 'Switch requests', count: switchesData.filter(needsReview).length },
            ]}
          />

          {tab === 'bookings' && (
            <div className="space-y-3">
              <div className="max-w-xs">
                <Select
                  label="Show"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  options={[
                    { value: 'UPCOMING', label: 'Upcoming' },
                    { value: 'COMPLETED', label: 'Completed' },
                    { value: 'NO_SHOW', label: 'No-shows' },
                    { value: 'CANCELLED', label: 'Cancelled' },
                    { value: 'ALL', label: 'Everything' },
                  ]}
                />
              </div>
              {bookingDays.length === 0 ? (
                <EmptyState title="No bookings here" description="Try another filter, or book a candidate yourself." />
              ) : (
                bookingDays.map((day) => (
                  <CollapsibleGroup
                    key={`${filter}-${day.key}`}
                    title={day.label}
                    countLabel={plural(day.items.length, 'booking')}
                    defaultOpen={openBookingDays.has(day.key)}
                  >
                    {day.items.map((b) => (
                      <Card key={b.id} className="flex flex-wrap items-end justify-between gap-4 p-4">
                        <div className="min-w-0 space-y-1 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-ink">{b.candidateName}</span>
                            <ViewProfileButton userId={b.candidateId} name={b.candidateName ?? 'Candidate'} />
                            <Badge tone={statusTone(b.status)}>{humanize(b.status)}</Badge>
                            {b.calendarSyncStatus === 'FAILED' && <Badge tone="danger">Calendar sync failed</Badge>}
                          </div>
                          <p className="text-ink-muted">
                            {formatTimeRange(b.slotStartUtc, b.slotEndUtc, zone)} · {b.slotLabel}
                          </p>
                          {b.topicNote && <p className="break-words text-ink-muted">Topic: {b.topicNote}</p>}
                          {b.cancelReason && <p className="break-words text-ink-muted">Reason: {b.cancelReason}</p>}
                          {b.status !== 'CONFIRMED' && b.interviewerName && (
                            <p className="text-ink-muted">Interviewer: {b.interviewerName}</p>
                          )}
                        </div>
                        {b.status === 'CONFIRMED' && (
                          <div className="flex flex-wrap items-end gap-2">
                            <div className="w-52">
                              <Select
                                label="Interviewer"
                                aria-label={`Interviewer for ${b.candidateName}`}
                                value={b.interviewerId ?? ''}
                                disabled={busy !== null}
                                onChange={(e) => {
                                  const interviewerId = e.target.value || null;
                                  void change(
                                    b.id,
                                    () => assignInterviewer.mutateAsync({ bookingId: b.id, interviewerId }),
                                    interviewerId ? 'Interviewer assigned.' : 'Interviewer removed.',
                                  );
                                }}
                                options={interviewerOptions(
                                  b,
                                  usersData,
                                  bookingsData,
                                  settings?.foundersCanInterview,
                                  zone,
                                )}
                              />
                            </div>
                            <Button variant="secondary" onClick={() => open({ kind: 'cancel', booking: b })}>
                              Cancel
                            </Button>
                          </div>
                        )}
                      </Card>
                    ))}
                  </CollapsibleGroup>
                ))
              )}
            </div>
          )}

          {tab === 'waitlist' &&
            (waitlistsQuery.isLoading ? (
              <LoadingState label="Loading the waiting list..." />
            ) : waitlistsQuery.error ? (
              <ErrorState
                title="Couldn't load the waiting list"
                error={waitlistsQuery.error}
                onRetry={() => void waitlistsQuery.refetch()}
              />
            ) : waitlistsData.length === 0 ? (
              <EmptyState
                title="The waiting list is empty"
                description="Candidates can join it when a Saturday is full."
              />
            ) : (
              <div className="space-y-3">
                {waitDays.map((day) => (
                  <CollapsibleGroup
                    key={day.key}
                    title={day.label}
                    countLabel={plural(day.items.length, 'entry', 'entries')}
                    defaultOpen={openWaitDays.has(day.key)}
                  >
                    {day.items.map((w) => (
                      <Card key={w.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                        <div className="space-y-1 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-ink">{w.candidateName}</span>
                            <Badge tone={statusTone(w.status)}>{humanize(w.status)}</Badge>
                          </div>
                          <p className="text-ink-muted">
                            {w.targetDateIst}
                            {isActiveWait(w) && ` · number ${w.position} in line`}
                            {w.preferredSlotLabel && ` · prefers ${w.preferredSlotLabel}`}
                          </p>
                          {w.status === 'OFFERED' && w.offerExpiresAt && (
                            <p className="text-ink-muted">Offer ends {formatDateTime(w.offerExpiresAt, zone)}</p>
                          )}
                        </div>
                        {isActiveWait(w) && (
                          <div className="flex flex-wrap gap-2">
                            {w.status === 'WAITING' && (
                              <Button
                                size="sm"
                                isLoading={busy === w.id}
                                onClick={() =>
                                  void change(
                                    w.id,
                                    () => updateWaitlistStatus.mutateAsync({ waitlistId: w.id, status: 'OFFERED' }),
                                    'Seat offered. The candidate has 24 hours to book.',
                                  )
                                }
                              >
                                Offer a seat
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                open({ kind: 'book', candidateId: w.candidateId, dateIst: w.targetDateIst })
                              }
                            >
                              Book for them
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy !== null}
                              onClick={() => setRemoveTarget(w)}
                            >
                              Remove
                            </Button>
                          </div>
                        )}
                      </Card>
                    ))}
                  </CollapsibleGroup>
                ))}
              </div>
            ))}

          {tab === 'switches' &&
            (switchesQuery.isLoading ? (
              <LoadingState label="Loading switch requests..." />
            ) : switchesQuery.error ? (
              <ErrorState
                title="Couldn't load switch requests"
                error={switchesQuery.error}
                onRetry={() => void switchesQuery.refetch()}
              />
            ) : switchesData.length === 0 ? (
              <EmptyState title="No switch requests" description="Requests to move to another slot appear here." />
            ) : (
              <div className="space-y-3">
                {switchesData.map((s) => (
                  <Card key={s.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0 space-y-1 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">
                          {s.kind === 'SWAP'
                            ? `Swap between ${withHandle(s.requesterName, s.requesterUsername)} and ${withHandle(s.counterpartyName, s.counterpartyUsername)}`
                            : withHandle(s.requesterName, s.requesterUsername)}
                        </span>
                        <Badge tone={statusTone(s.status)}>{humanize(s.status)}</Badge>
                      </div>
                      <p className="text-ink-muted">
                        {switchCurrentSlotText(s, zone)} {s.kind === 'SWAP' ? '⇄' : '→'}{' '}
                        {switchTargetSlotText(s, zone) ?? 'slot no longer exists'}
                      </p>
                      <p className="break-words text-ink-muted">Reason: {s.reason}</p>
                      {s.reviewNote && <p className="break-words text-ink-muted">Our note: {s.reviewNote}</p>}
                    </div>
                    {needsReview(s) && (
                      <div className="flex gap-2">
                        <Button size="sm" onClick={() => open({ kind: 'approve', request: s })}>
                          Approve
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => open({ kind: 'reject', request: s })}>
                          Reject
                        </Button>
                      </div>
                    )}
                  </Card>
                ))}
              </div>
            ))}
        </>
      )}

      <Modal
        open={dialog !== null}
        title={
          dialog?.kind === 'book'
            ? 'Book for a candidate'
            : dialog?.kind === 'cancel'
              ? `Cancel ${dialog.booking.candidateName}'s interview?`
              : dialog?.kind === 'approve'
                ? 'Approve switch request'
                : 'Reject switch request'
        }
        description={
          dialog?.kind === 'book'
            ? 'This skips the booking deadline and works while bookings are closed.'
            : dialog?.kind === 'approve'
              ? `Move ${dialog.request.requesterName} from ${switchCurrentSlotText(dialog.request, zone)}. They asked for ${switchTargetSlotText(dialog.request, zone) ?? 'a slot that no longer exists'}.`
              : 'The candidate will be told the reason.'
        }
        onClose={() => setDialog(null)}
      >
        <form onSubmit={submitDialog} className="space-y-4">
          {actionError && <Alert tone="error">{actionError}</Alert>}
          {dialog?.kind === 'book' && (
            <>
              <Select
                label="Candidate"
                required
                value={candidateId}
                onChange={(e) => setCandidateId(e.target.value)}
                options={[
                  { value: '', label: 'Choose a candidate' },
                  ...candidates.map((c) => ({ value: c.id, label: `${c.fullName} (${c.email})` })),
                ]}
              />
              <Select
                label="Slot"
                required
                value={slotId}
                onChange={(e) => setSlotId(e.target.value)}
                hint={
                  openSlots.length === 0 ? 'No open seats. Add a Saturday or free up a slot in Schedule.' : undefined
                }
                options={[
                  { value: '', label: 'Choose a slot' },
                  ...openSlots.map((s) => ({
                    value: s.id,
                    label: `${formatSlot(s.startUtc, s.endUtc, zone)} (${s.availableSeats} ${s.availableSeats === 1 ? 'seat' : 'seats'} left)`,
                  })),
                ]}
              />
            </>
          )}
          {dialog?.kind === 'approve' ? (
            <Select
              label="Move to"
              required
              value={slotId}
              onChange={(e) => setSlotId(e.target.value)}
              hint={
                openSlots.length === 0
                  ? 'No free slots. Add a Saturday or free up a slot in Schedule.'
                  : openSlots.some((s) => s.id === dialog.request.targetSlotId)
                    ? undefined
                    : 'The requested slot is not free. Pick another one.'
              }
              options={[
                { value: '', label: 'Choose a slot' },
                ...openSlots.map((s) => ({
                  value: s.id,
                  label: `${formatSlot(s.startUtc, s.endUtc, zone)} · ${s.label}`,
                })),
              ]}
            />
          ) : (
            <Input
              label={dialog?.kind === 'book' ? 'Topic (optional)' : 'Reason'}
              value={text}
              maxLength={100}
              minLength={dialog?.kind === 'book' ? undefined : 3}
              required={dialog?.kind !== 'book'}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Go back
            </Button>
            <Button
              type="submit"
              variant={dialog?.kind === 'book' || dialog?.kind === 'approve' ? 'primary' : 'danger'}
              isLoading={busy === 'dialog'}
            >
              {dialog?.kind === 'book'
                ? 'Book interview'
                : dialog?.kind === 'cancel'
                  ? 'Cancel interview'
                  : dialog?.kind === 'approve'
                    ? 'Approve and move'
                    : 'Reject request'}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={removeTarget !== null}
        title={`Remove ${removeTarget?.candidateName ?? 'this candidate'} from the waiting list?`}
        description="They lose their place in line. They can join again later, at the back."
        confirmLabel="Remove from list"
        isLoading={busy === removeTarget?.id}
        onConfirm={() => {
          const w = removeTarget;
          setRemoveTarget(null);
          if (w)
            void change(
              w.id,
              () => updateWaitlistStatus.mutateAsync({ waitlistId: w.id, status: 'CANCELLED' }),
              'Removed from the waiting list.',
            );
        }}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}
