import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CalendarCheck2, CalendarClock, Coffee, RefreshCw } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import { isUpcoming } from '@/features/shared/format';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import { detectUserTimezone, formatDualTime } from '@/lib/timezone';
import { createRequestId } from '@/lib/validators';
import { apiClient } from '@/services/apiClient';
import type { BookingDTO, PlatformSettings, SlotDTO } from '@/types/domain';

export function CandidateBookingPage() {
  const { token, user } = useAuth();
  const saturdays = getUpcomingSaturdaysIst(4);
  const userTz = user?.timezone || detectUserTimezone();

  const [selectedDate, setSelectedDate] = useState<string>(saturdays[1] ?? saturdays[0] ?? '');
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [slots, setSlots] = useState<SlotDTO[]>([]);
  const [myBookings, setMyBookings] = useState<BookingDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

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

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setLoadError(null);
    const [settingsRes, slotsRes, mineRes] = await Promise.all([
      apiClient.getSettings(token),
      apiClient.listSlots(token, selectedDate),
      apiClient.listMyBookings(token),
    ]);
    setLoading(false);

    if (!settingsRes.ok) {
      setLoadError(settingsRes.error.message);
      return;
    }
    if (!slotsRes.ok) {
      setLoadError(slotsRes.error.message);
      return;
    }
    if (!mineRes.ok) {
      setLoadError(mineRes.error.message);
      return;
    }
    setSettings(settingsRes.data);
    setSlots(slotsRes.data);
    setMyBookings(mineRes.data);
  }, [token, selectedDate]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeBooking = myBookings.find(isUpcoming) ?? null;

  function openBookModal(slot: SlotDTO) {
    setActionError(null);
    setTopicNote('');
    setIdempotencyKey(createRequestId());
    setBookTarget(slot);
  }

  async function handleConfirmBooking(e: FormEvent) {
    e.preventDefault();
    if (!token || !bookTarget) return;
    setActionError(null);
    setSubmitting(true);

    if (rescheduleBooking) {
      const res = await apiClient.rescheduleBooking(token, {
        bookingId: rescheduleBooking.id,
        newSlotId: bookTarget.id,
        reason: rescheduleReason || 'Preferred a different time slot',
        idempotencyKey,
      });
      setSubmitting(false);
      if (!res.ok) {
        setActionError(res.error.message);
        return;
      }
      setBookTarget(null);
      setRescheduleBooking(null);
      setRescheduleReason('');
      setActionSuccess(`Rescheduled to ${res.data.slotDateIst} (${res.data.slotLabel}).`);
      await loadData();
      return;
    }

    const res = await apiClient.createBooking(token, {
      slotId: bookTarget.id,
      topicNote,
      idempotencyKey,
    });
    setSubmitting(false);
    if (!res.ok) {
      setActionError(res.error.message);
      return;
    }
    setBookTarget(null);
    setActionSuccess(`Interview confirmed for ${res.data.slotDateIst} (${res.data.slotLabel}).`);
    await loadData();
  }

  async function handleConfirmCancel(e: FormEvent) {
    e.preventDefault();
    if (!token || !cancelTarget) return;
    setActionError(null);
    setSubmitting(true);
    const res = await apiClient.cancelBooking(token, {
      bookingId: cancelTarget.id,
      reason: cancelReason,
    });
    setSubmitting(false);
    if (!res.ok) {
      setActionError(res.error.message);
      return;
    }
    setCancelTarget(null);
    setCancelReason('');
    setActionSuccess('Your booking has been cancelled and the seat released.');
    await loadData();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">Book Saturday Interview</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Times displayed in IST and your local timezone ({userTz}).
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void loadData()}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Refresh
        </Button>
      </div>

      {actionError && <Alert tone="error">{actionError}</Alert>}
      {actionSuccess && <Alert tone="success">{actionSuccess}</Alert>}

      {settings && !settings.bookingsOpen && (
        <Alert tone="warning" title="Bookings temporarily closed">
          Administrators have paused self-service booking right now. Please check back when the
          next Saturday window opens.
        </Alert>
      )}

      {rescheduleBooking && (
        <Alert tone="info" title="Rescheduling mode active">
          Pick a new open slot below to move your booking from{' '}
          <strong>
            {rescheduleBooking.slotDateIst} · {rescheduleBooking.slotLabel}
          </strong>
          .{' '}
          <button
            type="button"
            className="underline font-semibold"
            onClick={() => setRescheduleBooking(null)}
          >
            Cancel rescheduling
          </button>
        </Alert>
      )}

      {activeBooking && !rescheduleBooking && (
        <Card className="border-brand-200 bg-brand-50/40 dark:border-brand-800 dark:bg-brand-950/30">
          <CardHeader
            title="Your Confirmed Interview"
            description="One active booking at a time. Cancel or reschedule before the cutoff."
            action={<CalendarCheck2 className="h-5 w-5 text-brand-600" aria-hidden="true" />}
          />
          {(() => {
            const dual = formatDualTime(activeBooking.slotStartUtc, userTz);
            return (
              <div className="space-y-2 text-sm">
                <p className="font-semibold text-ink">
                  {activeBooking.slotLabel} · {activeBooking.slotDurationMin} min
                </p>
                <p className="text-ink">IST: {dual.ist}</p>
                {!dual.sameAsIst && <p className="text-ink-muted">Local ({userTz}): {dual.local}</p>}
                {activeBooking.topicNote && (
                  <p className="text-xs text-ink-muted">Topic: {activeBooking.topicNote}</p>
                )}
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
                    variant="danger"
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
              className={`min-h-[44px] rounded-lg border px-4 py-2 text-sm font-medium transition-colors ${
                active
                  ? 'border-brand-600 bg-brand-600 text-white'
                  : 'border-border bg-surface-elevated text-ink hover:bg-surface-muted'
              }`}
            >
              Sat, {sat}
            </button>
          );
        })}
      </div>

      {loading ? (
        <LoadingState label="Loading Saturday slots..." />
      ) : loadError ? (
        <ErrorState message={loadError} onRetry={() => void loadData()} />
      ) : slots.length === 0 ? (
        <EmptyState
          icon={<CalendarClock className="h-6 w-6" aria-hidden="true" />}
          title="No slots published yet"
          description="Slots for this Saturday have not been published by the mentorship team yet."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {slots.map((slot) => {
            const dual = formatDualTime(slot.startUtc, userTz);
            const isBreak = slot.slotType === 'BREAK';
            const deadlinePassed = Date.now() > new Date(slot.bookingDeadlineUtc).getTime();
            const canBook =
              !isBreak &&
              slot.status === 'OPEN' &&
              slot.availableSeats > 0 &&
              !deadlinePassed &&
              Boolean(settings?.bookingsOpen) &&
              (!activeBooking || Boolean(rescheduleBooking && rescheduleBooking.slotId !== slot.id));

            if (isBreak) {
              return (
                <div
                  key={slot.id}
                  className="flex items-center gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-sm dark:border-amber-900 dark:bg-amber-950/30"
                >
                  <Coffee className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
                  <div>
                    <p className="font-semibold text-ink">{slot.label}</p>
                    <p className="text-xs text-ink-muted">Panel break · {dual.ist}</p>
                  </div>
                </div>
              );
            }

            return (
              <Card key={slot.id} className="flex flex-col justify-between gap-3 p-4">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">{slot.label}</span>
                    <Badge
                      tone={
                        slot.status === 'OPEN' && !deadlinePassed
                          ? 'success'
                          : slot.status === 'FULL'
                            ? 'brand'
                            : 'neutral'
                      }
                    >
                      {deadlinePassed
                        ? 'CLOSED'
                        : slot.status === 'OPEN'
                          ? `${slot.availableSeats} left`
                          : slot.status}
                    </Badge>
                  </div>
                  <p className="mt-1 text-sm font-medium text-ink">{dual.ist}</p>
                  {!dual.sameAsIst && (
                    <p className="text-xs text-ink-muted">Local: {dual.local}</p>
                  )}
                  <p className="mt-1 text-xs text-ink-muted">{slot.durationMin} minutes</p>
                </div>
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
                    : canBook
                      ? 'Book slot'
                      : slot.status === 'FULL'
                        ? 'Full'
                        : 'Unavailable'}
                </Button>
              </Card>
            );
          })}
        </div>
      )}

      {/* Confirm Booking / Reschedule Modal */}
      <Modal
        open={Boolean(bookTarget)}
        title={rescheduleBooking ? 'Confirm Reschedule' : 'Confirm Interview Booking'}
        description={bookTarget ? `${bookTarget.dateIst} · ${bookTarget.label}` : undefined}
        onClose={() => setBookTarget(null)}
      >
        {bookTarget && (
          <form onSubmit={handleConfirmBooking} className="space-y-4">
            <Alert tone="info">
              {formatDualTime(bookTarget.startUtc, userTz).ist}
              {!formatDualTime(bookTarget.startUtc, userTz).sameAsIst && (
                <>
                  <br />
                  Local: {formatDualTime(bookTarget.startUtc, userTz).local}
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

      {/* Cancel Booking Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        title="Cancel Interview Booking"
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
