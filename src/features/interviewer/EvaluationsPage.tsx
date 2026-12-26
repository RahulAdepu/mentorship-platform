import { useEffect, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { formatSlot } from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { useAuth } from '@/features/auth/AuthContext';
import { hasStarted, statusTone } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { getErrorMessage } from '@/lib/errorMessages';
import { OUTCOME_LABELS } from '@/lib/evaluations';
import { hasPermission } from '@/lib/rbac';
import { useAssignedBookings, useEvaluations, useSaveEvaluation, usePublishEvaluation } from '@/hooks/useEvaluations';
import { useSettings } from '@/hooks/useSettings';
import type { BookingDTO, EvaluationDTO, EvaluationOutcome } from '@/types/domain';

interface Draft {
  bookingId: string;
  candidateName: string;
  scores: Record<string, number>;
  outcome: EvaluationOutcome | '';
  privateNotes: string;
  candidateFeedback: string;
}

export function EvaluationsPage() {
  const { zone } = useDisplayZone();
  const { user, token } = useAuth();
  const bookingsQuery = useAssignedBookings(token);
  const evaluationsQuery = useEvaluations(token);
  const settingsQuery = useSettings(token);
  const { data: bookings, isLoading: loadingBookings, error: bookingsError } = bookingsQuery;
  const { data: evaluations, isLoading: loadingEvals, error: evalsError } = evaluationsQuery;
  const { data: settings, isLoading: loadingSettings, error: settingsError } = settingsQuery;
  const saveEvaluation = useSaveEvaluation(token);
  const publishEvaluation = usePublishEvaluation(token);
  const [params, setParams] = useSearchParams();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const linkedBooking = params.get('booking');
  const canPublish = user ? hasPermission(user.role, 'evaluations.publish') : false;
  const isLoading = loadingBookings || loadingEvals || loadingSettings;
  const error = bookingsError || evalsError || settingsError;

  function openCard(booking: Pick<BookingDTO, 'id' | 'candidateName'>, existing?: EvaluationDTO) {
    setActionError(null);
    setNotice(null);
    setDraft({
      bookingId: booking.id,
      candidateName: booking.candidateName ?? 'Candidate',
      scores: Object.fromEntries(existing?.criteriaScores.map((c) => [c.criterionId, c.score]) ?? []),
      outcome: existing?.outcome ?? '',
      privateNotes: existing?.privateNotes ?? '',
      candidateFeedback: existing?.candidateFeedback ?? '',
    });
  }

  useEffect(() => {
    if (!bookings || !evaluations || !linkedBooking || !user) return;
    const booking = bookings.find((b: BookingDTO) => b.id === linkedBooking);
    const own = evaluations.find((e: EvaluationDTO) => e.bookingId === linkedBooking && e.interviewerId === user.id);
    if (booking && !own?.isPublished) openCard(booking, own);
    setParams({}, { replace: true });
  }, [bookings, evaluations, linkedBooking, user, setParams]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft || !settings || !draft.outcome) return;
    setActionError(null);
    try {
      await saveEvaluation.mutateAsync({
        bookingId: draft.bookingId,
        scores: settings.defaultRubric.map((c) => ({ criterionId: c.id, score: draft.scores[c.id] ?? 0 })),
        outcome: draft.outcome,
        privateNotes: draft.privateNotes,
        candidateFeedback: draft.candidateFeedback,
      });
      setNotice(`Scorecard saved for ${draft.candidateName}. The candidate cannot see it until an admin publishes it.`);
      setDraft(null);
    } catch (err) {
      setActionError(getErrorMessage(err));
    }
  }

  async function publish(ev: EvaluationDTO) {
    setActionError(null);
    try {
      await publishEvaluation.mutateAsync({ evaluationId: ev.id, publish: !ev.isPublished });
      setNotice(
        ev.isPublished ? 'Withdrawn. The candidate can no longer see it.' : `Published to ${ev.candidateName}.`,
      );
    } catch (err) {
      setActionError(getErrorMessage(err));
    }
  }

  const scored = new Set(evaluations?.map((e: EvaluationDTO) => e.bookingId));
  const toScore = (bookings ?? []).filter(
    (b: BookingDTO) => b.status !== 'NO_SHOW' && hasStarted(b) && !scored.has(b.id),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Evaluations"
        description={
          canPublish
            ? 'Review scorecards and publish feedback to candidates.'
            : 'Score the interviews you ran. An admin reviews and publishes the feedback.'
        }
      />

      {!draft && actionError && <Alert tone="error">{actionError}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {error && (
        <ErrorState
          title="Couldn't load scorecards"
          error={error}
          onRetry={() => {
            void bookingsQuery.refetch();
            void evaluationsQuery.refetch();
            void settingsQuery.refetch();
          }}
        />
      )}
      {isLoading && <LoadingState label="Loading scorecards..." />}

      {bookings && evaluations && settings && (
        <>
          {toScore.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-ink">Waiting for a scorecard</h2>
              {toScore.map((b: BookingDTO) => (
                <Card key={b.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div>
                    <p className="font-semibold text-ink">{b.candidateName}</p>
                    <p className="text-ink-muted">
                      {formatSlot(b.slotStartUtc, b.slotEndUtc, zone)}
                      {canPublish && ` · ${b.interviewerName ?? 'No interviewer'}`}
                    </p>
                  </div>
                  <Button onClick={() => openCard(b)}>Fill in scorecard</Button>
                </Card>
              ))}
            </section>
          )}

          <section className="space-y-3">
            <h2 className="text-base font-semibold text-ink">Scorecards</h2>
            {evaluations.length === 0 ? (
              <EmptyState title="No scorecards yet" description="They appear here once an interview has been scored." />
            ) : (
              evaluations.map((ev: EvaluationDTO) => (
                <Card key={ev.id} className="space-y-3 p-4 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">{ev.candidateName}</span>
                        <Badge tone={statusTone(ev.outcome)}>{OUTCOME_LABELS[ev.outcome]}</Badge>
                        <Badge tone={ev.isPublished ? 'success' : 'neutral'}>
                          {ev.isPublished ? 'Published' : 'Draft'}
                        </Badge>
                      </div>
                      <p className="text-ink-muted">
                        {ev.slotDateIst} · {ev.slotLabel} · by {ev.interviewerName}
                      </p>
                    </div>
                    <p className="text-lg font-bold text-ink">{ev.overallScore.toFixed(1)} / 5</p>
                  </div>
                  <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                    {ev.criteriaScores.map((c) => (
                      <li key={c.criterionId} className="flex justify-between gap-3 text-ink-muted">
                        <span>{c.label}</span>
                        <span className="tabular-nums text-ink">
                          {c.score}/{c.maxScore}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <p className="text-xs font-medium text-ink-muted">Feedback for the candidate</p>
                      <p className="whitespace-pre-wrap break-words text-ink">{ev.candidateFeedback || 'None yet'}</p>
                    </div>
                    <div>
                      <p className="text-xs font-medium text-ink-muted">Private notes (staff only)</p>
                      <p className="whitespace-pre-wrap break-words text-ink">{ev.privateNotes || 'None'}</p>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    {ev.interviewerId === user?.id && !ev.isPublished && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => openCard({ id: ev.bookingId, candidateName: ev.candidateName }, ev)}
                      >
                        Edit
                      </Button>
                    )}
                    {canPublish && (
                      <Button
                        size="sm"
                        variant={ev.isPublished ? 'secondary' : 'primary'}
                        isLoading={publishEvaluation.isPending}
                        onClick={() => void publish(ev)}
                      >
                        {ev.isPublished ? 'Unpublish' : 'Publish to candidate'}
                      </Button>
                    )}
                  </div>
                </Card>
              ))
            )}
          </section>
        </>
      )}

      <Modal open={draft !== null} title={`Scorecard: ${draft?.candidateName ?? ''}`} onClose={() => setDraft(null)}>
        {draft && settings && (
          <form onSubmit={submit} className="space-y-4">
            {actionError && <Alert tone="error">{actionError}</Alert>}
            {settings.defaultRubric.map((c) => (
              <fieldset key={c.id}>
                <legend className="text-sm font-medium text-ink">{c.label}</legend>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {Array.from({ length: c.maxScore }, (_, i) => i + 1).map((n) => (
                    <label key={n} className="cursor-pointer">
                      <input
                        type="radio"
                        name={c.id}
                        value={n}
                        required
                        checked={draft.scores[c.id] === n}
                        onChange={() => setDraft({ ...draft, scores: { ...draft.scores, [c.id]: n } })}
                        className="peer sr-only"
                      />
                      <span className="flex h-11 w-11 items-center justify-center rounded-lg border border-border text-sm font-medium text-ink peer-checked:border-brand-600 peer-checked:bg-brand-600 peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500 peer-focus-visible:ring-offset-2">
                        {n}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            <Select
              label="Outcome"
              required
              value={draft.outcome}
              onChange={(e) => setDraft({ ...draft, outcome: e.target.value as EvaluationOutcome })}
              options={[
                { value: '', label: 'Choose an outcome' },
                ...Object.entries(OUTCOME_LABELS).map(([value, label]) => ({ value, label })),
              ]}
            />
            <Textarea
              label="Feedback for the candidate"
              hint="Shown to the candidate once published."
              value={draft.candidateFeedback}
              onChange={(e) => setDraft({ ...draft, candidateFeedback: e.target.value })}
            />
            <Textarea
              label="Private notes"
              hint="Staff only. Never shown to the candidate or exported."
              value={draft.privateNotes}
              onChange={(e) => setDraft({ ...draft, privateNotes: e.target.value })}
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button type="submit" isLoading={saveEvaluation.isPending}>
                Save scorecard
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
