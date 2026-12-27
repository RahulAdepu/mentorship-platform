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
import { hasStarted, humanize, isUpcoming, statusTone } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { ViewProfileButton } from '@/features/profile/ViewProfileDialog';
import { downloadIcs } from '@/lib/ics';
import { formatSlot } from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { getErrorMessage } from '@/lib/errorMessages';
import { isSafeHttpUrl } from '@/lib/validators';
import { useAssignedBookings, useMarkAttendance } from '@/hooks/useEvaluations';
import { useDemos } from '@/hooks/useOps';
import type { MarkAttendancePayload } from '@/services/contract';
import type { BookingDTO } from '@/types/domain';
import { useState } from 'react';

export function InterviewerSchedulePage() {
  const { user, token } = useAuth();
  const {
    data: bookings,
    isLoading: loadingBookings,
    error: bookingsError,
    refetch: refetchBookings,
  } = useAssignedBookings(token);
  const { data: demosData, isLoading: loadingDemos, error: demosError, refetch: refetchDemos } = useDemos(token);
  const markAttendance = useMarkAttendance(token);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const { zone } = useDisplayZone();
  const isLoading = loadingBookings || loadingDemos;
  const error = bookingsError ?? demosError;

  // Founders reach this page only when 'Founders can interview' is on (docs/INTERVIEWER_ASSIGNMENT.md).
  const isFounder = user?.role === 'FOUNDER' || user?.role === 'CO_FOUNDER';
  const mine = (bookings ?? []).filter((b: BookingDTO) => b.interviewerId === user?.id);
  const upcoming = mine.filter(isUpcoming);
  const past = mine.filter((b: BookingDTO) => !isUpcoming(b)).reverse();
  const demos = (demosData ?? []).filter((d) => d.status === 'SCHEDULED').reverse();

  async function mark(booking: BookingDTO, attendance: string) {
    setActionError(null);
    try {
      await markAttendance.mutateAsync({
        bookingId: booking.id,
        attendance: attendance as MarkAttendancePayload['attendance'],
      });
      setNotice(`Attendance saved for ${booking.candidateName}.`);
    } catch (err) {
      setActionError(getErrorMessage(err));
    }
  }

  function renderBooking(b: BookingDTO) {
    return (
      <Card key={b.id} className="flex flex-wrap items-end justify-between gap-4 p-4">
        <div className="min-w-0 space-y-1 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-ink">{b.candidateName}</span>
            {b.status !== 'CANCELLED' && (
              <ViewProfileButton userId={b.candidateId} name={b.candidateName ?? 'Candidate'} />
            )}
            <Badge tone={statusTone(b.status)}>{humanize(b.status)}</Badge>
          </div>
          <p className="text-ink">
            {formatSlot(b.slotStartUtc, b.slotEndUtc, zone)} · {b.slotDurationMin} min
          </p>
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
                disabled={markAttendance.isPending}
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
              className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-brand-600 px-5 text-sm font-medium text-white hover:bg-brand-700"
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
    <div className="space-y-8">
      <PageHeader
        title={isFounder ? 'My interviews' : 'My schedule'}
        description={
          isFounder
            ? 'Interviews you are assigned to as an interviewer, and demos you are part of.'
            : 'Interviews assigned to you, and demos you are part of.'
        }
      />

      {actionError && <Alert tone="error">{actionError}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {error && (
        <ErrorState
          title="Couldn't load your schedule"
          error={error}
          onRetry={() => {
            void refetchBookings();
            void refetchDemos();
          }}
        />
      )}
      {isLoading && <LoadingState label="Loading your schedule..." />}

      {bookings && (
        <>
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-ink">Upcoming interviews</h2>
            {upcoming.length === 0 ? (
              <EmptyState
                title="Nothing assigned yet"
                description={
                  isFounder
                    ? 'Interviews you assign to yourself on Bookings appear here.'
                    : 'You will get an email when an admin assigns you.'
                }
              />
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
                      {formatSlot(d.startUtc, d.endUtc, zone)} · presented by {d.presenterName}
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
