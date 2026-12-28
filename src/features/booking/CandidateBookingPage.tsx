import { useMemo, useState, type FormEvent } from 'react';
import { CalendarCheck2, CalendarClock, Coffee, RefreshCw } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Textarea } from '@/components/ui/Textarea';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import { handleOf, humanize, isOpenSwitch, isUpcoming } from '@/features/shared/format';
import { getErrorMessage } from '@/lib/errorMessages';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import {
  IST_ZONE,
  dayDifferenceHint,
  formatDay,
  formatSlot,
  formatTimeRange,
  groupByDay,
  zoneAbbr,
} from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { createRequestId } from '@/lib/validators';
import { useSettings } from '@/hooks/useSettings';
import { useSlots } from '@/hooks/useSlots';
import {
  useMyBookings,
  useMySwitchRequests,
  useCreateBooking,
  useCancelBooking,
  useRescheduleBooking,
  useCreateSwitchRequest,
} from '@/hooks/useBookings';
import type { BookingDTO, SlotDTO } from '@/types/domain';

export function CandidateBookingPage() {
  const { token } = useAuth();
  const { zone } = useDisplayZone();
  const saturdays = useMemo(() => getUpcomingSaturdaysIst(4), []);

  const [selectedDate, setSelectedDate] = useState<string>(saturdays[1] ?? saturdays[0] ?? '');
  const { data: settings } = useSettings(token);
  const {
    data: slots = [],
    isLoading: slotsLoading,
    error: slotsError,
    refetch: refetchSlots,
  } = useSlots(token, selectedDate);
  const { data: myBookings = [], refetch: refetchBookings } = useMyBookings(token);
  // Every slot: the viewer's own may be on a Saturday that is not on screen.
  const { data: allSlots = [], refetch: refetchAllSlots } = useSlots(token);

  const { data: mySwitches = [], refetch: refetchSwitches } = useMySwitchRequests(token);

  // One Saturday in India can be two days elsewhere (Fri evening + Sat morning in Toronto).
  const dayGroups = useMemo(() => groupByDay(slots, (s) => s.startUtc, zone), [slots, zone]);
  const loading = slotsLoading;
  const loadError = slotsError;

  const createBookingMut = useCreateBooking(token);
  const cancelBookingMut = useCancelBooking(token);
  const rescheduleMut = useRescheduleBooking(token);
  const createSwitchMut = useCreateSwitchRequest(token);

  // Book modal
  const [bookTarget, setBookTarget] = useState<SlotDTO | null>(null);
  const [topicNote, setTopicNote] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Cancel modal
  const [cancelTarget, setCancelTarget] = useState<BookingDTO | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  // Reschedule mode
  const [rescheduleBooking, setRescheduleBooking] = useState<BookingDTO | null>(null);
  const [rescheduleReason, setRescheduleReason] = useState('');

  // Swap modal: asking the holder of a booked slot.
  const [swapTarget, setSwapTarget] = useState<SlotDTO | null>(null);
  const [swapNote, setSwapNote] = useState('');
  const [swapError, setSwapError] = useState<string | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  function reload() {
    void refetchSlots();
    void refetchAllSlots();
    void refetchBookings();
    void refetchSwitches();
  }

  const activeBooking = myBookings.find(isUpcoming) ?? null;

  // One open request (swap or admin) per booking.
  const requestPending = mySwitches.some((s) => s.requesterBookingId === activeBooking?.id && isOpenSwitch(s));
  // A swap also closes at the cut-off of the viewer's own slot.
  const ownDeadline = allSlots.find((s) => s.id === activeBooking?.slotId)?.bookingDeadlineUtc;
  const ownCutoffPassed = Boolean(ownDeadline) && Date.now() > Date.parse(ownDeadline!);

  function openSwapModal(slot: SlotDTO) {
    setActionError(null);
    setActionSuccess(null);
    setSwapError(null);
    setSwapNote('');
    setSwapTarget(slot);
  }

  async function handleRequestSwap(e: FormEvent) {
    e.preventDefault();
    if (!swapTarget || !activeBooking) return;
    setSwapError(null);
    try {
      await createSwitchMut.mutateAsync({
        requesterBookingId: activeBooking.id,
        targetSlotId: swapTarget.id,
        reason: swapNote,
        kind: 'SWAP',
      });
      const name = handleOf(swapTarget.holderName);
      setSwapTarget(null);
      setActionSuccess(name ? `Swap request sent to ${name}.` : 'Swap request sent.');
    } catch (err) {
      setSwapError(getErrorMessage(err));
      reload();
    }
  }

  function openBookModal(slot: SlotDTO) {
    setActionError(null);
    setTopicNote('');
    setIdempotencyKey(createRequestId());
    setBookTarget(slot);
  }

  async function handleConfirmBooking(e: FormEvent) {
    e.preventDefault();
    if (!bookTarget) return;
    setActionError(null);
    setSubmitting(true);

    try {
      if (rescheduleBooking) {
        const data = await rescheduleMut.mutateAsync({
          bookingId: rescheduleBooking.id,
          newSlotId: bookTarget.id,
          reason: rescheduleReason || 'Preferred a different time slot',
          idempotencyKey,
        });
        setBookTarget(null);
        setRescheduleBooking(null);
        setRescheduleReason('');
        setActionSuccess(`Rescheduled to ${data.slotLabel} · ${formatSlot(data.slotStartUtc, data.slotEndUtc, zone)}.`);
      } else {
        const data = await createBookingMut.mutateAsync({
          slotId: bookTarget.id,
          topicNote,
          idempotencyKey,
        });
        setBookTarget(null);
        setActionSuccess(
          `Interview confirmed for ${data.slotLabel} · ${formatSlot(data.slotStartUtc, data.slotEndUtc, zone)}.`,
        );
      }
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmCancel(e: FormEvent) {
    e.preventDefault();
    if (!cancelTarget) return;
    setActionError(null);
    setSubmitting(true);
    try {
      await cancelBookingMut.mutateAsync({
        bookingId: cancelTarget.id,
        reason: cancelReason,
      });
      setCancelTarget(null);
      setCancelReason('');
      setActionSuccess('Your booking has been cancelled and the seat released.');
    } catch (err) {
      setActionError(getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-ink md:text-4xl">Book a Saturday interview</h1>
          <p className="mt-2 text-base text-ink-muted">Interviews run on Saturdays, India time.</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={reload}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Refresh
        </Button>
      </div>

      {actionError && <Alert tone="error">{actionError}</Alert>}
      {actionSuccess && <Alert tone="success">{actionSuccess}</Alert>}

      {settings && !settings.bookingsOpen && (
        <Alert tone="warning" title="Bookings temporarily closed">
          Administrators have paused self-service booking right now. Please check back when the next Saturday window
          opens.
        </Alert>
      )}

      {rescheduleBooking && (
        <Alert tone="info" title="Rescheduling mode active">
          Pick a new open slot below to move your booking from{' '}
          <strong>{formatSlot(rescheduleBooking.slotStartUtc, rescheduleBooking.slotEndUtc, zone)}</strong>.{' '}
          <button type="button" className="underline font-semibold" onClick={() => setRescheduleBooking(null)}>
            Cancel rescheduling
          </button>
        </Alert>
      )}

      {activeBooking && !rescheduleBooking && (
        <Card className="border-0 bg-surface-muted">
          <CardHeader
            title="Your confirmed interview"
            description="One active booking at a time. Cancel or reschedule before the cutoff."
            action={<CalendarCheck2 className="h-5 w-5 text-brand-600" aria-hidden="true" />}
          />
          {(() => {
            const hint = dayDifferenceHint(activeBooking.slotStartUtc, zone);
            return (
              <div className="space-y-2 text-sm">
                <p className="font-semibold text-ink" data-testid="active-booking-time">
                  {formatSlot(activeBooking.slotStartUtc, activeBooking.slotEndUtc, zone)}{' '}
                  {zoneAbbr(zone, activeBooking.slotStartUtc)}
                </p>
                <p className="text-ink-muted">
                  {activeBooking.slotLabel} · {activeBooking.slotDurationMin} min
                  {hint && <> · {hint}</>}
                </p>
                {activeBooking.topicNote && <p className="text-xs text-ink-muted">Topic: {activeBooking.topicNote}</p>}
                <div className="flex flex-wrap gap-2 pt-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setRescheduleBooking(activeBooking);
                      setRescheduleReason('');
                    }}
                  >
                    Reschedule
                  </Button>
                  <Button
                    variant="quietDanger"
                    size="sm"
                    onClick={() => {
                      setCancelTarget(activeBooking);
                      setCancelReason('');
                      setActionError(null);
                    }}
                  >
                    Cancel booking
                  </Button>
                </div>
              </div>
            );
          })()}
        </Card>
      )}

      {/* Saturday selector */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Upcoming Saturdays">
        {saturdays.map((sat) => {
          const active = sat === selectedDate;
          return (
            <button
              key={sat}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSelectedDate(sat)}
              className={`min-h-[44px] rounded-full border px-5 py-2 text-sm font-medium transition-colors ${
                active
                  ? 'border-brand-600 bg-brand-600 text-white'
                  : 'border-border bg-surface-elevated text-ink hover:bg-surface-muted'
              }`}
            >
              {formatDay(`${sat}T12:00:00+05:30`, IST_ZONE)}
            </button>
          );
        })}
      </div>

      {loading ? (
        <LoadingState label="Loading Saturday slots..." />
      ) : loadError ? (
        <ErrorState title="Couldn't load slots" error={loadError} onRetry={reload} />
      ) : slots.length === 0 ? (
        <EmptyState
          icon={<CalendarClock className="h-6 w-6" aria-hidden="true" />}
          title="No slots published yet"
          description="Slots for this Saturday have not been published by the mentorship team yet."
        />
      ) : (
        <div className="space-y-5">
          {dayGroups.map((group) => (
            <section key={group.key} aria-label={group.label} className="space-y-2">
              <h2 className="text-sm font-semibold text-ink" data-testid="slot-day">
                {group.label}
                {(() => {
                  const hint = dayDifferenceHint(group.items[0]!.startUtc, zone);
                  return hint && <span className="ml-2 text-xs font-normal text-ink-muted">{hint}</span>;
                })()}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2">
                {group.items.map((slot) => {
                  const range = formatTimeRange(slot.startUtc, slot.endUtc, zone);
                  const isBreak = slot.slotType === 'BREAK';
                  const deadlinePassed = Date.now() > new Date(slot.bookingDeadlineUtc).getTime();
                  // The candidate's own booked slot reads "Your slot", not "Full".
                  const isMine = slot.heldByMe || activeBooking?.slotId === slot.id;
                  const canBook =
                    !isBreak &&
                    slot.status === 'OPEN' &&
                    slot.availableSeats > 0 &&
                    !deadlinePassed &&
                    Boolean(settings?.bookingsOpen) &&
                    (!activeBooking || Boolean(rescheduleBooking && rescheduleBooking.slotId !== slot.id));

                  const canSwap =
                    !isBreak &&
                    !rescheduleBooking &&
                    Boolean(activeBooking) &&
                    slot.status === 'FULL' &&
                    !isMine &&
                    Boolean(slot.holderName) &&
                    !deadlinePassed &&
                    !ownCutoffPassed;

                  if (isBreak) {
                    return (
                      <div key={slot.id} className="flex items-center gap-3 rounded-xl bg-surface-muted p-4 text-sm">
                        <Coffee className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
                        <div>
                          <p className="font-semibold text-ink">{slot.label}</p>
                          <p className="text-xs text-ink-muted">Panel break · {range}</p>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <Card
                      key={slot.id}
                      role="group"
                      aria-label={slot.label}
                      className="flex flex-col justify-between gap-3 p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-ink">{slot.label}</span>
                          <Badge
                            tone={
                              isMine
                                ? 'success'
                                : slot.status === 'OPEN' && !deadlinePassed
                                  ? 'success'
                                  : slot.status === 'FULL'
                                    ? 'brand'
                                    : 'neutral'
                            }
                          >
                            {isMine
                              ? 'Your slot'
                              : deadlinePassed
                                ? 'Closed'
                                : slot.status === 'OPEN'
                                  ? 'Available'
                                  : slot.status === 'FULL'
                                    ? 'Full'
                                    : humanize(slot.status)}
                          </Badge>
                        </div>
                        <p className="mt-1 text-base font-semibold text-ink" data-testid="slot-time">
                          {range}
                        </p>
                        <p className="text-xs text-ink-muted">{slot.durationMin} minutes</p>
                        {slot.status === 'FULL' && !isMine && slot.holderName && (
                          <p className="text-xs text-ink-muted">
                            {handleOf(slot.holderName) ? `Booked by ${slot.holderName}` : slot.holderName}
                          </p>
                        )}
                      </div>
                      {canSwap ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={requestPending}
                          onClick={() => openSwapModal(slot)}
                        >
                          {requestPending ? 'Request pending' : 'Request swap'}
                        </Button>
                      ) : (
                        <Button
                          variant={canBook ? 'primary' : 'secondary'}
                          size="sm"
                          disabled={!canBook}
                          onClick={() => openBookModal(slot)}
                        >
                          {rescheduleBooking
                            ? rescheduleBooking.slotId === slot.id
                              ? 'Current slot'
                              : canBook
                                ? 'Move here'
                                : 'Unavailable'
                            : isMine
                              ? 'Your slot'
                              : canBook
                                ? 'Book slot'
                                : slot.status === 'FULL'
                                  ? 'Full'
                                  : 'Unavailable'}
                        </Button>
                      )}
                    </Card>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Confirm Booking / Reschedule Modal */}
      <Modal
        open={Boolean(bookTarget)}
        title={rescheduleBooking ? 'Confirm reschedule' : 'Confirm interview booking'}
        description={bookTarget ? `${bookTarget.label} · ${bookTarget.durationMin} minutes` : undefined}
        onClose={() => setBookTarget(null)}
      >
        {bookTarget && (
          <form onSubmit={handleConfirmBooking} className="space-y-4">
            <Alert tone="info">
              <span className="font-semibold" data-testid="confirm-time">
                {formatSlot(bookTarget.startUtc, bookTarget.endUtc, zone)} {zoneAbbr(zone, bookTarget.startUtc)}
              </span>
              {zone !== IST_ZONE && (
                <>
                  <br />
                  India: {formatSlot(bookTarget.startUtc, bookTarget.endUtc, IST_ZONE)} IST
                </>
              )}
              {dayDifferenceHint(bookTarget.startUtc, zone) && (
                <>
                  <br />
                  <span className="text-xs">{dayDifferenceHint(bookTarget.startUtc, zone)}</span>
                </>
              )}
            </Alert>
            {rescheduleBooking ? (
              <Input
                label="Reason for rescheduling"
                placeholder="e.g. Prior work commitment"
                value={rescheduleReason}
                onChange={(e) => setRescheduleReason(e.target.value)}
                required
              />
            ) : (
              <Input
                label="Optional topic / prep link"
                placeholder="e.g. Backend system design or portfolio URL"
                value={topicNote}
                onChange={(e) => setTopicNote(e.target.value)}
              />
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setBookTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" isLoading={submitting}>
                {rescheduleBooking ? 'Confirm move' : 'Confirm booking'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Request swap Modal */}
      <Modal
        open={Boolean(swapTarget)}
        title={`Ask ${handleOf(swapTarget?.holderName) ?? 'the holder'} to swap`}
        description={
          swapTarget
            ? `${swapTarget.label} · ${formatSlot(swapTarget.startUtc, swapTarget.endUtc, zone)}. If they accept, you trade slots.`
            : undefined
        }
        onClose={() => setSwapTarget(null)}
      >
        <form onSubmit={handleRequestSwap} className="space-y-4">
          {swapError && <Alert tone="error">{swapError}</Alert>}
          <Textarea
            label="Note"
            placeholder="e.g. Exam clash during my slot"
            value={swapNote}
            onChange={(e) => setSwapNote(e.target.value)}
            required
            minLength={3}
            maxLength={300}
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setSwapTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={createSwitchMut.isPending}>
              Send request
            </Button>
          </div>
        </form>
      </Modal>

      {/* Cancel Booking Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        title="Cancel interview booking"
        description="A brief reason helps the mentorship team reassign this seat promptly."
        onClose={() => setCancelTarget(null)}
      >
        <form onSubmit={handleConfirmCancel} className="space-y-4">
          <Input
            label="Cancellation reason"
            placeholder="e.g. Schedule conflict"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCancelTarget(null)}>
              Keep booking
            </Button>
            <Button type="submit" variant="danger" isLoading={submitting}>
              Cancel booking
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
