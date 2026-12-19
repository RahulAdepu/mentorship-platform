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
import { useAuth } from '@/features/auth/AuthContext';
import { formatIst, hasStarted, statusTone } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { useAction, useLoad } from '@/features/shared/useApi';
import { OUTCOME_LABELS } from '@/lib/evaluations';
import { hasPermission } from '@/lib/rbac';
import { apiClient } from '@/services/apiClient';
import type { BookingDTO, EvaluationDTO, EvaluationOutcome } from '@/types/domain';

const load = (token: string) => ({
  bookings: apiClient.listAssignedBookings(token),
  evaluations: apiClient.listEvaluations(token),
  settings: apiClient.getSettings(token),
});

interface Draft {
  bookingId: string;
  candidateName: string;
  scores: Record<string, number>;
  outcome: EvaluationOutcome | '';
  privateNotes: string;
  candidateFeedback: string;
}

export function EvaluationsPage() {
  const { user } = useAuth();
  const { data, error, reload } = useLoad(load);
  const action = useAction();
  const [params, setParams] = useSearchParams();
  const [draft, setDraft] = useState<Draft | null>(null);
  const linkedBooking = params.get('booking');
  const canPublish = user ? hasPermission(user.role, 'evaluations.publish') : false;

  function openCard(booking: Pick<BookingDTO, 'id' | 'candidateName'>, existing?: EvaluationDTO) {
    action.clear();
    setDraft({
      bookingId: booking.id,
      candidateName: booking.candidateName ?? 'Candidate',
      scores: Object.fromEntries(existing?.criteriaScores.map((c) => [c.criterionId, c.score]) ?? []),
      outcome: existing?.outcome ?? '',
      privateNotes: existing?.privateNotes ?? '',
      candidateFeedback: existing?.candidateFeedback ?? '',
    });
  }

  // Opened from "Scorecard" on the schedule page.
  useEffect(() => {
    if (!data || !linkedBooking || !user) return;
    const booking = data.bookings.find((b) => b.id === linkedBooking);
    const own = data.evaluations.find((e) => e.bookingId === linkedBooking && e.interviewerId === user.id);
    if (booking && !own?.isPublished) openCard(booking, own);
    setParams({}, { replace: true });
  }, [data, linkedBooking]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft || !data || !draft.outcome) return;
    const { outcome } = draft;
    const saved = await action.run(
      'save',
      (t) =>
        apiClient.saveEvaluation(t, {
          bookingId: draft.bookingId,
          scores: data.settings.defaultRubric.map((c) => ({ criterionId: c.id, score: draft.scores[c.id] ?? 0 })),
          outcome,
          privateNotes: draft.privateNotes,
          candidateFeedback: draft.candidateFeedback,
        }),
      `Scorecard saved for ${draft.candidateName}. The candidate cannot see it until an admin publishes it.`,
    );
    if (!saved) return;
    setDraft(null);
    await reload();
  }

  async function publish(ev: EvaluationDTO) {
    const done = await action.run(
      ev.id,
      (t) => apiClient.publishEvaluation(t, { evaluationId: ev.id, publish: !ev.isPublished }),
      ev.isPublished ? 'Withdrawn. The candidate can no longer see it.' : `Published to ${ev.candidateName}.`,
    );
    if (done) await reload();
  }

  const scored = new Set(data?.evaluations.map((e) => e.bookingId));
  const toScore = (data?.bookings ?? []).filter((b) => b.status !== 'NO_SHOW' && hasStarted(b) && !scored.has(b.id));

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

      {!draft && action.error && <Alert tone="error">{action.error}</Alert>}
      {action.notice && <Alert tone="success">{action.notice}</Alert>}
      {error && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingState label="Loading scorecards..." />}

      {data && (
        <>
          {toScore.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-ink">Waiting for a scorecard</h2>
              {toScore.map((b) => (
                <Card key={b.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div>
                    <p className="font-semibold text-ink">{b.candidateName}</p>
                    <p className="text-ink-muted">
                      {formatIst(b.slotStartUtc)}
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
            {data.evaluations.length === 0 ? (
              <EmptyState title="No scorecards yet" description="They appear here once an interview has been scored." />
            ) : (
              data.evaluations.map((ev) => (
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
                        isLoading={action.busy === ev.id}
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
        {draft && data && (
          <form onSubmit={submit} className="space-y-4">
            {action.error && <Alert tone="error">{action.error}</Alert>}
            {data.settings.defaultRubric.map((c) => (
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
              <Button type="submit" isLoading={action.busy === 'save'}>
                Save scorecard
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
