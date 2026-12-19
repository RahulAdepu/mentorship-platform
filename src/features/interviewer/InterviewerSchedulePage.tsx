import { Link } from 'react-router-dom';
import { CalendarPlus, ClipboardCheck, ExternalLink } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Select } from '@/components/ui/Select';
import { useAuth } from '@/features/auth/AuthContext';
import { formatIst, hasStarted, humanize, isUpcoming, statusTone } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { useAction, useLoad } from '@/features/shared/useApi';
import { downloadIcs } from '@/lib/ics';
import { detectUserTimezone, formatDualTime } from '@/lib/timezone';
import { isSafeHttpUrl } from '@/lib/validators';
import { apiClient } from '@/services/apiClient';
import type { MarkAttendancePayload } from '@/services/contract';
import type { BookingDTO } from '@/types/domain';

const load = (token: string) => ({
  bookings: apiClient.listAssignedBookings(token),
  demos: apiClient.listDemos(token),
});

export function InterviewerSchedulePage() {
  const { user } = useAuth();
  const { data, error, reload } = useLoad(load);
  const action = useAction();
  const timezone = user?.timezone || detectUserTimezone();

  // Admins can see every interview here; this page is only about their own.
  const mine = (data?.bookings ?? []).filter((b) => b.interviewerId === user?.id);
  const upcoming = mine.filter(isUpcoming);
  const past = mine.filter((b) => !isUpcoming(b)).reverse();
  const demos = (data?.demos ?? []).filter((d) => d.status === 'SCHEDULED').reverse();

  async function mark(booking: BookingDTO, attendance: string) {
    const done = await action.run(
      booking.id,
      (t) =>
        apiClient.markAttendance(t, {
          bookingId: booking.id,
          attendance: attendance as MarkAttendancePayload['attendance'],
        }),
      `Attendance saved for ${booking.candidateName}.`,
    );
    if (done) await reload();
  }

  function renderBooking(b: BookingDTO) {
    const dual = formatDualTime(b.slotStartUtc, timezone);
    return (
      <Card key={b.id} className="flex flex-wrap items-end justify-between gap-4 p-4">
        <div className="min-w-0 space-y-1 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-ink">{b.candidateName}</span>
            <Badge tone={statusTone(b.status)}>{humanize(b.status)}</Badge>
          </div>
          <p className="text-ink">
            {formatIst(b.slotStartUtc)} · {b.slotDurationMin} min
          </p>
          {!dual.sameAsIst && <p className="text-ink-muted">Your time: {dual.local}</p>}
          <p className="break-words text-ink-muted">Topic: {b.topicNote || 'Not specified'}</p>
          <p className="break-all text-ink-muted">{b.candidateEmail}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {hasStarted(b) ? (
            <div className="w-40">
              <Select
                label="Attendance"
                aria-label={`Attendance for ${b.candidateName}`}
                value={b.attendance}
                disabled={action.busy !== null}
                onChange={(e) => void mark(b, e.target.value)}
                options={[
                  { value: 'PENDING', label: 'Not marked', disabled: true },
                  { value: 'PRESENT', label: 'Present' },
                  { value: 'LATE', label: 'Late' },
                  { value: 'NO_SHOW', label: 'No-show' },
                  { value: 'EXCUSED', label: 'Excused' },
                ]}
              />
            </div>
          ) : (
            <Button
              variant="secondary"
              leftIcon={<CalendarPlus className="h-4 w-4" aria-hidden="true" />}
              onClick={() =>
                downloadIcs(`interview-${b.slotDateIst}.ics`, {
                  uid: b.id,
                  title: `Mentorship interview: ${b.candidateName}`,
                  startUtc: b.slotStartUtc,
                  endUtc: b.slotEndUtc,
                  description: b.topicNote ? `Topic: ${b.topicNote}` : undefined,
                })
              }
            >
              Add to calendar
            </Button>
          )}
          {hasStarted(b) && b.status !== 'NO_SHOW' && (
            <Link
              to={`/interviewer/evaluations?booking=${b.id}`}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700"
            >
              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              Scorecard
            </Link>
          )}
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title="My schedule" description="Interviews assigned to you, and demos you are part of." />

      {action.error && <Alert tone="error">{action.error}</Alert>}
      {action.notice && <Alert tone="success">{action.notice}</Alert>}
      {error && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingState label="Loading your schedule..." />}

      {data && (
        <>
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-ink">Upcoming interviews</h2>
            {upcoming.length === 0 ? (
              <EmptyState title="Nothing assigned yet" description="You will get an email when an admin assigns you." />
            ) : (
              upcoming.map(renderBooking)
            )}
          </section>

          {demos.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-ink">Demos</h2>
              {demos.map((d) => (
                <Card key={d.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div>
                    <p className="font-semibold text-ink">{d.title}</p>
                    <p className="text-ink-muted">
                      {formatIst(d.startUtc)} · presented by {d.presenterName}
                    </p>
                  </div>
                  {isSafeHttpUrl(d.meetingLink) && (
                    <a
                      href={d.meetingLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center gap-1.5 font-medium text-brand-700 underline dark:text-brand-200"
                    >
                      Join <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  )}
                </Card>
              ))}
            </section>
          )}

          {past.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-base font-semibold text-ink">Past interviews</h2>
              {past.map(renderBooking)}
            </section>
          )}
        </>
      )}
    </div>
  );
}
