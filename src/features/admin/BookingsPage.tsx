import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarPlus } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { activeStaff, formatIst, humanize, isUpcoming, statusTone } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { useAction, useLoad } from '@/features/shared/useApi';
import { apiClient } from '@/services/apiClient';
import type { BookingDTO, SlotSwitchRequestDTO, WaitlistDTO } from '@/types/domain';

const load = (token: string) => ({
  bookings: apiClient.listAllBookings(token),
  waitlists: apiClient.listAllWaitlists(token),
  switches: apiClient.listAllSwitchRequests(token),
  users: apiClient.listUsers(token),
  slots: apiClient.listSlots(token),
});

type Tab = 'bookings' | 'waitlist' | 'switches';
type Dialog =
  | { kind: 'book'; candidateId: string; dateIst?: string }
  | { kind: 'cancel'; booking: BookingDTO }
  | { kind: 'reject'; request: SlotSwitchRequestDTO };

const isOpenSwitch = (s: SlotSwitchRequestDTO) => s.status === 'PENDING' || s.status === 'COUNTERPARTY_ACCEPTED';
const isActiveWait = (w: WaitlistDTO) => w.status === 'WAITING' || w.status === 'OFFERED';

export function BookingsPage() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: Tab = requested === 'waitlist' || requested === 'switches' ? requested : 'bookings';
  const { data, error, reload } = useLoad(load);
  const action = useAction();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [filter, setFilter] = useState('UPCOMING');
  const [candidateId, setCandidateId] = useState('');
  const [slotId, setSlotId] = useState('');
  const [text, setText] = useState('');

  function open(next: Dialog) {
    action.clear();
    setText('');
    setSlotId('');
    setCandidateId(next.kind === 'book' ? next.candidateId : '');
    setDialog(next);
  }

  /** Runs a change, then refreshes and closes any dialog if it worked. */
  async function change(...args: Parameters<typeof action.run>) {
    if ((await action.run(...args)) === null) return;
    setDialog(null);
    await reload();
  }

  function submitDialog(e: FormEvent) {
    e.preventDefault();
    if (!dialog) return;
    if (dialog.kind === 'book') {
      void change(
        'dialog',
        (t) => apiClient.createManualBooking(t, { candidateId, slotId, topicNote: text }),
        'Interview booked.',
      );
    } else if (dialog.kind === 'cancel') {
      void change(
        'dialog',
        (t) => apiClient.cancelBooking(t, { bookingId: dialog.booking.id, reason: text }),
        'Booking cancelled.',
      );
    } else {
      void change(
        'dialog',
        (t) =>
          apiClient.reviewSwitchRequest(t, {
            switchRequestId: dialog.request.id,
            decision: 'REJECT',
            reviewNote: text,
          }),
        'Request rejected. The original booking stands.',
      );
    }
  }

  const bookings = (data?.bookings ?? [])
    .filter((b) => (filter === 'ALL' ? true : filter === 'UPCOMING' ? isUpcoming(b) : b.status === filter))
    .sort((a, b) =>
      filter === 'UPCOMING'
        ? a.slotStartUtc.localeCompare(b.slotStartUtc)
        : b.slotStartUtc.localeCompare(a.slotStartUtc),
    );
  const staff = activeStaff(data?.users ?? []);
  const candidates = (data?.users ?? []).filter((u) => u.role === 'CANDIDATE' && u.status !== 'SUSPENDED');
  const dialogDate = dialog?.kind === 'book' ? dialog.dateIst : undefined;
  const openSlots = (data?.slots ?? []).filter(
    (s) =>
      s.slotType === 'INTERVIEW' &&
      s.status === 'OPEN' &&
      Date.parse(s.startUtc) > Date.now() &&
      (!dialogDate || s.dateIst === dialogDate),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Bookings"
        description="Assign interviewers, book on a candidate's behalf, and handle waitlist and switch requests."
        action={
          <Button
            onClick={() => open({ kind: 'book', candidateId: '' })}
            disabled={!data}
            leftIcon={<CalendarPlus className="h-4 w-4" aria-hidden="true" />}
          >
            Book for a candidate
          </Button>
        }
      />

      {!dialog && action.error && <Alert tone="error">{action.error}</Alert>}
      {action.notice && <Alert tone="success">{action.notice}</Alert>}
      {error && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingState label="Loading bookings..." />}

      {data && (
        <>
          <Tabs<Tab>
            label="Booking sections"
            value={tab}
            onChange={(next) => setParams(next === 'bookings' ? {} : { tab: next }, { replace: true })}
            items={[
              { value: 'bookings', label: 'Bookings', count: data.bookings.filter(isUpcoming).length },
              { value: 'waitlist', label: 'Waiting list', count: data.waitlists.filter(isActiveWait).length },
              { value: 'switches', label: 'Switch requests', count: data.switches.filter(isOpenSwitch).length },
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
              {bookings.length === 0 ? (
                <EmptyState title="No bookings here" description="Try another filter, or book a candidate yourself." />
              ) : (
                bookings.map((b) => (
                  <Card key={b.id} className="flex flex-wrap items-end justify-between gap-4 p-4">
                    <div className="min-w-0 space-y-1 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">{b.candidateName}</span>
                        <Badge tone={statusTone(b.status)}>{humanize(b.status)}</Badge>
                        {b.calendarSyncStatus === 'FAILED' && <Badge tone="danger">Calendar sync failed</Badge>}
                      </div>
                      <p className="text-ink-muted">
                        {formatIst(b.slotStartUtc)} · {b.slotLabel}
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
                            disabled={action.busy !== null}
                            onChange={(e) => {
                              const interviewerId = e.target.value || null;
                              void change(
                                b.id,
                                (t) => apiClient.assignInterviewer(t, { bookingId: b.id, interviewerId }),
                                interviewerId ? 'Interviewer assigned.' : 'Interviewer removed.',
                              );
                            }}
                            options={[
                              { value: '', label: 'Not assigned' },
                              ...staff.map((u) => ({ value: u.id, label: u.fullName })),
                              // Keep showing someone who has since been suspended.
                              ...(b.interviewerId && !staff.some((u) => u.id === b.interviewerId)
                                ? [{ value: b.interviewerId, label: `${b.interviewerName ?? 'Unknown'} (inactive)` }]
                                : []),
                            ]}
                          />
                        </div>
                        <Button variant="secondary" onClick={() => open({ kind: 'cancel', booking: b })}>
                          Cancel
                        </Button>
                      </div>
                    )}
                  </Card>
                ))
              )}
            </div>
          )}

          {tab === 'waitlist' &&
            (data.waitlists.length === 0 ? (
              <EmptyState
                title="The waiting list is empty"
                description="Candidates can join it when a Saturday is full."
              />
            ) : (
              <div className="space-y-3">
                {data.waitlists.map((w) => (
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
                        <p className="text-ink-muted">Offer ends {formatIst(w.offerExpiresAt)}</p>
                      )}
                    </div>
                    {isActiveWait(w) && (
                      <div className="flex flex-wrap gap-2">
                        {w.status === 'WAITING' && (
                          <Button
                            size="sm"
                            isLoading={action.busy === w.id}
                            onClick={() =>
                              void change(
                                w.id,
                                (t) => apiClient.updateWaitlistStatus(t, { waitlistId: w.id, status: 'OFFERED' }),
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
                          onClick={() => open({ kind: 'book', candidateId: w.candidateId, dateIst: w.targetDateIst })}
                        >
                          Book for them
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={action.busy !== null}
                          onClick={() =>
                            void change(
                              w.id,
                              (t) => apiClient.updateWaitlistStatus(t, { waitlistId: w.id, status: 'CANCELLED' }),
                              'Removed from the waiting list.',
                            )
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    )}
                  </Card>
                ))}
              </div>
            ))}

          {tab === 'switches' &&
            (data.switches.length === 0 ? (
              <EmptyState title="No switch requests" description="Requests to move to another slot appear here." />
            ) : (
              <div className="space-y-3">
                {data.switches.map((s) => (
                  <Card key={s.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="min-w-0 space-y-1 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">{s.requesterName}</span>
                        <Badge tone={statusTone(s.status)}>{humanize(s.status)}</Badge>
                      </div>
                      <p className="text-ink-muted">
                        {s.currentSlotLabel} → {s.targetSlotLabel ?? 'slot no longer exists'}
                      </p>
                      <p className="break-words text-ink-muted">Reason: {s.reason}</p>
                      {s.reviewNote && <p className="break-words text-ink-muted">Our note: {s.reviewNote}</p>}
                    </div>
                    {isOpenSwitch(s) && (
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          isLoading={action.busy === s.id}
                          onClick={() =>
                            void change(
                              s.id,
                              (t) => apiClient.reviewSwitchRequest(t, { switchRequestId: s.id, decision: 'APPROVE' }),
                              'Approved. The booking has moved to the new slot.',
                            )
                          }
                        >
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
              : 'Reject switch request'
        }
        description={
          dialog?.kind === 'book'
            ? 'This skips the booking deadline and works while bookings are closed.'
            : 'The candidate will be told the reason.'
        }
        onClose={() => setDialog(null)}
      >
        <form onSubmit={submitDialog} className="space-y-4">
          {action.error && <Alert tone="error">{action.error}</Alert>}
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
                hint={openSlots.length === 0 ? 'No open seats. Add a Saturday or raise capacity in Schedule.' : undefined}
                options={[
                  { value: '', label: 'Choose a slot' },
                  ...openSlots.map((s) => ({
                    value: s.id,
                    label: `${formatIst(s.startUtc)} (${s.availableSeats} left)`,
                  })),
                ]}
              />
            </>
          )}
          <Input
            label={dialog?.kind === 'book' ? 'Topic (optional)' : 'Reason'}
            value={text}
            maxLength={100}
            minLength={dialog?.kind === 'book' ? undefined : 3}
            required={dialog?.kind !== 'book'}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Go back
            </Button>
            <Button
              type="submit"
              variant={dialog?.kind === 'book' ? 'primary' : 'danger'}
              isLoading={action.busy === 'dialog'}
            >
              {dialog?.kind === 'book' ? 'Book interview' : dialog?.kind === 'cancel' ? 'Cancel interview' : 'Reject request'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
