import { useState, type FormEvent } from 'react';
import { Award, ListOrdered, Repeat2, RefreshCw } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import {
  humanize,
  isOpenSwitch,
  isUpcoming,
  statusTone,
  switchCurrentSlotText,
  switchTargetSlotText,
  handleOf,
} from '@/features/shared/format';
import { IncomingSwaps } from './IncomingSwaps';
import { OUTCOME_LABELS } from '@/lib/evaluations';
import { getErrorMessage } from '@/lib/errorMessages';
import { getUpcomingSaturdaysIst } from '@/lib/scheduling';
import { formatDate, formatSlot } from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import {
  useMyBookings,
  useMyResults,
  useMyWaitlists,
  useMySwitchRequests,
  useIncomingSwapRequests,
  useJoinWaitlist,
  useLeaveWaitlist,
  useCreateSwitchRequest,
  useCancelSwitchRequest,
} from '@/hooks/useBookings';
import { useSlots } from '@/hooks/useSlots';

type ActiveTab = 'history' | 'switch' | 'waitlist';

export function CandidateHistoryPage() {
  const { token } = useAuth();
  const { zone } = useDisplayZone();
  const saturdays = getUpcomingSaturdaysIst(4);

  const [tab, setTab] = useState<ActiveTab>('history');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Waitlist form
  const [waitlistDate, setWaitlistDate] = useState<string>(saturdays[1] ?? saturdays[0] ?? '');

  // Switch request form
  const [switchTargetSlotId, setSwitchTargetSlotId] = useState('');
  const [switchReason, setSwitchReason] = useState('');

  // Confirmation before leaving a waiting list or withdrawing a switch request
  const [confirming, setConfirming] = useState<{ kind: 'leave' | 'withdraw'; id: string } | null>(null);

  const { data: bookings = [], isLoading: bLoading, error: bError, refetch: refetchBookings } = useMyBookings(token);
  const { data: results = [], isLoading: rLoading, error: rError, refetch: refetchResults } = useMyResults(token);
  const { data: waitlists = [], isLoading: wLoading, error: wError, refetch: refetchWaitlists } = useMyWaitlists(token);
  const {
    data: switches = [],
    isLoading: swLoading,
    error: swError,
    refetch: refetchSwitches,
  } = useMySwitchRequests(token);
  // IncomingSwaps shows these; held here so Refresh reloads them too.
  const { refetch: refetchIncoming } = useIncomingSwapRequests(token);
  const { data: allSlots = [], isLoading: slLoading, error: slError, refetch: refetchSlots } = useSlots(token);

  const loading = bLoading || rLoading || wLoading || swLoading || slLoading;
  const loadError = bError ?? rError ?? wError ?? swError ?? slError;

  const joinWaitlistMutation = useJoinWaitlist(token);
  const leaveWaitlistMutation = useLeaveWaitlist(token);
  const createSwitchMutation = useCreateSwitchRequest(token);
  const cancelSwitchMutation = useCancelSwitchRequest(token);
  const submitting =
    joinWaitlistMutation.isPending ||
    leaveWaitlistMutation.isPending ||
    createSwitchMutation.isPending ||
    cancelSwitchMutation.isPending;

  const activeBooking = bookings.find(isUpcoming) ?? null;
  const availableSlots = allSlots.filter((s) => s.slotType === 'INTERVIEW');
  const switchCandidateSlots = availableSlots.filter(
    (s) => s.id !== activeBooking?.slotId && s.status !== 'CANCELLED' && s.status !== 'BLOCKED',
  );

  function refetchAll() {
    void refetchBookings();
    void refetchResults();
    void refetchWaitlists();
    void refetchSwitches();
    void refetchIncoming();
    void refetchSlots();
  }

  function handleJoinWaitlist(e: FormEvent) {
    e.preventDefault();
    setActionError(null);
    setActionSuccess(null);
    joinWaitlistMutation.mutate(
      { targetDateIst: waitlistDate },
      {
        onSuccess: (data) => {
          setActionSuccess(`Joined waitlist for ${data.targetDateIst} at position #${data.position}.`);
        },
        onError: (err) => setActionError(getErrorMessage(err)),
      },
    );
  }

  function handleLeaveWaitlist(id: string) {
    setActionError(null);
    setActionSuccess(null);
    leaveWaitlistMutation.mutate(id, {
      onSuccess: () => setActionSuccess('Removed from waiting list.'),
      onError: (err) => setActionError(getErrorMessage(err)),
    });
  }

  function handleCreateSwitch(e: FormEvent) {
    e.preventDefault();
    if (!activeBooking) return;
    setActionError(null);
    setActionSuccess(null);
    if (!switchTargetSlotId) {
      setActionError('Select a preferred target slot.');
      return;
    }
    createSwitchMutation.mutate(
      {
        requesterBookingId: activeBooking.id,
        targetSlotId: switchTargetSlotId,
        reason: switchReason,
      },
      {
        onSuccess: () => {
          setSwitchReason('');
          setSwitchTargetSlotId('');
          setActionSuccess('Slot-switch request submitted for review.');
        },
        onError: (err) => setActionError(getErrorMessage(err)),
      },
    );
  }

  function handleCancelSwitch(id: string) {
    setActionError(null);
    setActionSuccess(null);
    cancelSwitchMutation.mutate(id, {
      onSuccess: () => setActionSuccess('Slot-switch request cancelled.'),
      onError: (err) => setActionError(getErrorMessage(err)),
    });
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-ink md:text-4xl">History, results and requests</h1>
          <p className="mt-2 text-base text-ink-muted">
            View past interviews, published scorecards, slot-switch requests, and waiting lists.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={refetchAll}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Refresh
        </Button>
      </div>

      {actionError && <Alert tone="error">{actionError}</Alert>}
      {actionSuccess && <Alert tone="success">{actionSuccess}</Alert>}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Candidate history sections">
        {(
          [
            { key: 'history', label: 'History and results', icon: Award },
            { key: 'switch', label: 'Slot switches', icon: Repeat2 },
            { key: 'waitlist', label: 'Waiting list', icon: ListOrdered },
          ] as const
        ).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`inline-flex min-h-[44px] items-center gap-2 rounded-full border px-5 py-2 text-sm font-medium transition-colors ${
              tab === key
                ? 'border-brand-600 bg-brand-600 text-white'
                : 'border-border bg-surface-elevated text-ink hover:bg-surface-muted'
            }`}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingState label="Loading your records..." />
      ) : loadError ? (
        <ErrorState title="Couldn't load your records" error={loadError} onRetry={refetchAll} />
      ) : tab === 'history' ? (
        <div className="space-y-8">
          {/* Published Results */}
          <Card>
            <CardHeader
              title="Published ratings & feedback"
              description="Private internal interviewer notes and unpublished drafts are strictly excluded."
            />
            {results.length === 0 ? (
              <p className="text-sm text-ink-muted">No evaluations have been published yet.</p>
            ) : (
              <div className="space-y-4">
                {results.map((r) => (
                  <div key={r.id} className="rounded-xl border border-border bg-surface p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold text-ink">
                          {r.slotDateIst} · {r.slotLabel}
                        </p>
                        <p className="text-xs text-ink-muted">Published {formatDate(r.publishedAt, zone)}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge tone="brand">Overall: {r.overallScore.toFixed(1)} / 5</Badge>
                        <Badge tone="success">{OUTCOME_LABELS[r.outcome]}</Badge>
                      </div>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {r.criteriaScores.map((c) => (
                        <div
                          key={c.criterionId}
                          className="flex items-center justify-between rounded-lg border border-border bg-surface-elevated px-3 py-2 text-xs"
                        >
                          <span className="text-ink">{c.label}</span>
                          <span className="font-semibold text-brand-700 dark:text-brand-300">
                            {c.score} / {c.maxScore}
                          </span>
                        </div>
                      ))}
                    </div>
                    <p className="text-sm text-ink">{r.candidateFeedback}</p>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Booking History */}
          <Card>
            <CardHeader title="Interview booking history" description="All your past and active bookings." />
            {bookings.length === 0 ? (
              <EmptyState
                title="No bookings yet"
                description="Once you book a Saturday interview slot, it will appear here."
              />
            ) : (
              <ul className="divide-y divide-border">
                {bookings.map((b) => {
                  return (
                    <li key={b.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
                      <div>
                        <p className="font-semibold text-ink">{formatSlot(b.slotStartUtc, b.slotEndUtc, zone)}</p>
                        <p className="text-xs text-ink-muted">
                          {b.slotLabel} · {b.slotDurationMin} min
                        </p>
                        {b.topicNote && <p className="mt-0.5 text-xs text-ink-muted">Topic: {b.topicNote}</p>}
                        {b.cancelReason && (
                          <p className="mt-0.5 text-xs text-red-600 dark:text-red-400">Reason: {b.cancelReason}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge
                          tone={
                            b.status === 'CONFIRMED' || b.status === 'COMPLETED'
                              ? 'success'
                              : b.status === 'CANCELLED' || b.status === 'NO_SHOW'
                                ? 'danger'
                                : 'neutral'
                          }
                        >
                          {humanize(b.status)}
                        </Badge>
                        {b.attendance !== 'PENDING' && <Badge tone="neutral">{humanize(b.attendance)}</Badge>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      ) : tab === 'switch' ? (
        <div className="space-y-8">
          <IncomingSwaps />

          <Card>
            <CardHeader
              title="Request a slot switch"
              description="Need a different time? An admin can arrange it, even if the slot you pick is taken. To trade with another candidate, use Request swap on their slot."
            />
            {!activeBooking ? (
              <Alert tone="info">You need an active confirmed booking before submitting a slot-switch request.</Alert>
            ) : (
              <form onSubmit={handleCreateSwitch} className="space-y-4">
                <p className="text-sm text-ink">
                  Current booking:{' '}
                  <strong>
                    {activeBooking.slotLabel} · {formatSlot(activeBooking.slotStartUtc, activeBooking.slotEndUtc, zone)}
                  </strong>
                </p>
                <Select
                  label="Preferred target slot"
                  value={switchTargetSlotId}
                  onChange={(e) => setSwitchTargetSlotId(e.target.value)}
                  options={[
                    { value: '', label: 'Select a slot...' },
                    ...switchCandidateSlots.map((s) => ({
                      value: s.id,
                      label: `${s.label} · ${formatSlot(s.startUtc, s.endUtc, zone)} (${s.status === 'OPEN' ? 'Available' : humanize(s.status)})`,
                    })),
                  ]}
                  required
                />
                <Input
                  label="Reason"
                  placeholder="e.g. Exam clash during morning window"
                  value={switchReason}
                  onChange={(e) => setSwitchReason(e.target.value)}
                  required
                />
                <div className="flex justify-end">
                  <Button type="submit" isLoading={submitting}>
                    Submit switch request
                  </Button>
                </div>
              </form>
            )}
          </Card>

          <Card>
            <CardHeader title="My slot-switch requests" />
            {switches.length === 0 ? (
              <p className="text-sm text-ink-muted">No slot-switch requests submitted.</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {switches.map((req) => (
                  <li key={req.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div>
                      <p className="text-xs font-semibold text-ink-muted">
                        {req.kind === 'SWAP'
                          ? `Swap with ${handleOf(req.counterpartyName) ?? 'another candidate'}`
                          : 'Admin request'}
                      </p>
                      <p className="font-medium text-ink">
                        {switchCurrentSlotText(req, zone)} → {switchTargetSlotText(req, zone) ?? 'Any available'}
                      </p>
                      <p className="text-xs text-ink-muted">Reason: {req.reason}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={statusTone(req.status)}>{humanize(req.status)}</Badge>
                      {isOpenSwitch(req) && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setConfirming({ kind: 'withdraw', id: req.id })}
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      ) : (
        <div className="space-y-8">
          <Card>
            <CardHeader
              title="Join a Saturday waiting list"
              description="Get queued in FIFO order when your preferred Saturday reaches capacity."
            />
            <form onSubmit={handleJoinWaitlist} className="flex flex-wrap items-end gap-3">
              <div className="min-w-[220px] flex-1">
                <Select
                  label="Target Saturday (IST)"
                  value={waitlistDate}
                  onChange={(e) => setWaitlistDate(e.target.value)}
                  options={saturdays.map((d) => ({ value: d, label: `Saturday, ${d}` }))}
                />
              </div>
              <Button type="submit" isLoading={submitting}>
                Join waiting list
              </Button>
            </form>
          </Card>

          <Card>
            <CardHeader title="My waitlist entries" />
            {waitlists.length === 0 ? (
              <p className="text-sm text-ink-muted">You are not on any waiting list.</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {waitlists.map((w) => (
                  <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div>
                      <p className="font-medium text-ink">
                        Saturday, {w.targetDateIst} · Queue #{w.position}
                      </p>
                      <p className="text-xs text-ink-muted">Joined {formatDate(w.createdAt, zone)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge
                        tone={
                          w.status === 'CONVERTED'
                            ? 'success'
                            : w.status === 'CANCELLED' || w.status === 'EXPIRED'
                              ? 'neutral'
                              : 'warning'
                        }
                      >
                        {humanize(w.status)}
                      </Badge>
                      {(w.status === 'WAITING' || w.status === 'OFFERED') && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setConfirming({ kind: 'leave', id: w.id })}
                        >
                          Leave
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      <ConfirmDialog
        open={confirming?.kind === 'leave'}
        title="Leave the waiting list?"
        description="You lose your place in line. If you join again you go to the back."
        confirmLabel="Leave waiting list"
        cancelLabel="Stay in line"
        isLoading={leaveWaitlistMutation.isPending}
        onConfirm={() => {
          if (confirming) handleLeaveWaitlist(confirming.id);
          setConfirming(null);
        }}
        onCancel={() => setConfirming(null)}
      />
      <ConfirmDialog
        open={confirming?.kind === 'withdraw'}
        title="Withdraw this switch request?"
        description="Your current booking stays as it is. You can ask again later."
        confirmLabel="Withdraw request"
        cancelLabel="Keep request"
        isLoading={cancelSwitchMutation.isPending}
        onConfirm={() => {
          if (confirming) handleCancelSwitch(confirming.id);
          setConfirming(null);
        }}
        onCancel={() => setConfirming(null)}
      />
    </div>
  );
}
