import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Badge } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { Stat } from '@/components/ui/Stat';
import { formatIst, hasStarted, isUpcoming } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { useLoad } from '@/features/shared/useApi';
import { apiClient } from '@/services/apiClient';

const load = (token: string) => ({
  settings: apiClient.getSettings(token),
  bookings: apiClient.listAllBookings(token),
  slots: apiClient.listSlots(token),
  waitlists: apiClient.listAllWaitlists(token),
  switches: apiClient.listAllSwitchRequests(token),
  evaluations: apiClient.listEvaluations(token),
  notifications: apiClient.listNotifications(token),
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function AdminDashboardPage() {
  const { data, error, reload } = useLoad(load);

  const upcoming = (data?.bookings ?? [])
    .filter(isUpcoming)
    .sort((a, b) => a.slotStartUtc.localeCompare(b.slotStartUtc));
  const openSlots = (data?.slots ?? []).filter(
    (s) => s.slotType === 'INTERVIEW' && s.status === 'OPEN' && Date.parse(s.startUtc) > Date.now(),
  );

  const unassigned = upcoming.filter((b) => !b.interviewerId).length;
  const scored = new Set(data?.evaluations.map((e) => e.bookingId));
  const unscored = (data?.bookings ?? []).filter(
    (b) => (b.status === 'CONFIRMED' || b.status === 'COMPLETED') && hasStarted(b) && !scored.has(b.id),
  ).length;
  const switches = data?.switches.filter((s) => s.status === 'PENDING' || s.status === 'COUNTERPARTY_ACCEPTED').length ?? 0;
  const waiting = data?.waitlists.filter((w) => w.status === 'WAITING').length ?? 0;
  const unpublished = data?.evaluations.filter((e) => !e.isPublished).length ?? 0;
  const failed = data?.notifications.filter((n) => n.status === 'DEAD_LETTER').length ?? 0;

  const tasks = [
    { n: unassigned, text: `${plural(unassigned, 'upcoming interview')} without an interviewer`, to: '/admin/bookings' },
    { n: switches, text: `${plural(switches, 'slot switch request')} to review`, to: '/admin/bookings?tab=switches' },
    { n: waiting, text: `${plural(waiting, 'candidate')} on the waiting list`, to: '/admin/bookings?tab=waitlist' },
    { n: unscored, text: `${plural(unscored, 'past interview')} without a scorecard`, to: '/interviewer/evaluations' },
    { n: unpublished, text: `${plural(unpublished, 'scorecard')} not yet published`, to: '/interviewer/evaluations' },
    { n: failed, text: `${plural(failed, 'notification')} could not be delivered`, to: '/ops?tab=notifications' },
  ].filter((t) => t.n > 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Admin & Operations Portal"
        description="What needs attention, and who is interviewing next."
        action={
          data && (
            <Badge tone={data.settings.bookingsOpen ? 'success' : 'danger'}>
              Bookings {data.settings.bookingsOpen ? 'open' : 'closed'}
            </Badge>
          )
        }
      />

      {error && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingState label="Loading overview..." />}

      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Upcoming interviews" value={upcoming.length} />
            <Stat label="Open seats" value={openSlots.reduce((sum, s) => sum + s.availableSeats, 0)} />
            <Stat label="On the waiting list" value={waiting} />
            <Stat label="Scorecards" value={data.evaluations.length} />
          </div>

          <Card>
            <CardHeader title="Needs attention" />
            {tasks.length === 0 ? (
              <p className="text-sm text-ink-muted">Nothing is waiting on you.</p>
            ) : (
              <ul className="divide-y divide-border">
                {tasks.map((t) => (
                  <li key={t.text}>
                    <Link
                      to={t.to}
                      className="flex min-h-[44px] items-center justify-between gap-3 py-2 text-sm text-ink hover:text-brand-700 dark:hover:text-brand-200"
                    >
                      <span>{t.text}</span>
                      <ArrowRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Next interviews" />
            {upcoming.length === 0 ? (
              <p className="text-sm text-ink-muted">No confirmed interviews ahead.</p>
            ) : (
              <ul className="divide-y divide-border">
                {upcoming.slice(0, 6).map((b) => (
                  <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
                    <span className="font-medium text-ink">{b.candidateName}</span>
                    <span className="text-ink-muted">
                      {formatIst(b.slotStartUtc)} · {b.interviewerName ?? 'No interviewer yet'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
