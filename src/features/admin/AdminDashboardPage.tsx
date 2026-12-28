import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Badge } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { Stat } from '@/components/ui/Stat';
import { formatSlot } from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { useAuth } from '@/features/auth/AuthContext';
import { hasStarted, isUpcoming, isOpenSwitch } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { plural } from '@/lib/plural';
import { useSettings } from '@/hooks/useSettings';
import { useAllBookings } from '@/hooks/useBookings';
import { useSlots } from '@/hooks/useSlots';
import { useAllWaitlists, useAllSwitchRequests } from '@/hooks/useAdmin';
import { useEvaluations } from '@/hooks/useEvaluations';
import { useNotifications } from '@/hooks/useNotifications';
import { useAccessRequestSummary } from '@/hooks/useAccessRequests';

export function AdminDashboardPage() {
  const { zone } = useDisplayZone();
  const { token } = useAuth();
  const { data: settings, error: settingsErr, refetch: refetchSettings } = useSettings(token);
  const { data: bookings = [], error: bookingsErr, refetch: refetchBookings } = useAllBookings(token);
  const { data: slots = [] } = useSlots(token);
  const { data: waitlists = [] } = useAllWaitlists(token);
  const { data: switches = [] } = useAllSwitchRequests(token);
  const { data: evaluations = [] } = useEvaluations(token);
  const { data: notifications = [] } = useNotifications(token);
  const { data: accessSummary } = useAccessRequestSummary(token);
  const accessPending = accessSummary?.pending ?? 0;

  const error = settingsErr ?? bookingsErr;
  const loaded = settings !== undefined;

  const upcoming = bookings.filter(isUpcoming).sort((a, b) => a.slotStartUtc.localeCompare(b.slotStartUtc));
  const openSlots = slots.filter(
    (s) => s.slotType === 'INTERVIEW' && s.status === 'OPEN' && Date.parse(s.startUtc) > Date.now(),
  );

  const unassigned = upcoming.filter((b) => !b.interviewerId).length;
  const scored = new Set(evaluations.map((e) => e.bookingId));
  const unscored = bookings.filter(
    (b) => (b.status === 'CONFIRMED' || b.status === 'COMPLETED') && hasStarted(b) && !scored.has(b.id),
  ).length;
  // Swaps are settled between the candidates; only admin requests wait for review.
  const switchCount = switches.filter((s) => s.kind === 'ADMIN' && isOpenSwitch(s)).length;
  const waiting = waitlists.filter((w) => w.status === 'WAITING').length;
  const unpublished = evaluations.filter((e) => !e.isPublished).length;
  const failed = notifications.filter((n) => n.status === 'DEAD_LETTER').length;

  const tasks = [
    {
      n: accessPending,
      text: `${plural(accessPending, 'access request')} waiting for review`,
      to: '/admin/requests',
    },
    {
      n: unassigned,
      text: `${plural(unassigned, 'upcoming interview')} without an interviewer`,
      to: '/admin/bookings',
    },
    {
      n: switchCount,
      text: `${plural(switchCount, 'slot switch request')} to review`,
      to: '/admin/bookings?tab=switches',
    },
    { n: waiting, text: `${plural(waiting, 'candidate')} on the waiting list`, to: '/admin/bookings?tab=waitlist' },
    { n: unscored, text: `${plural(unscored, 'past interview')} without a scorecard`, to: '/interviewer/evaluations' },
    { n: unpublished, text: `${plural(unpublished, 'scorecard')} not yet published`, to: '/interviewer/evaluations' },
    { n: failed, text: `${plural(failed, 'notification')} could not be delivered`, to: '/ops?tab=notifications' },
  ].filter((t) => t.n > 0);

  return (
    <div className="space-y-8">
      <PageHeader
        title="Admin and operations portal"
        description="What needs attention, and who is interviewing next."
        action={
          settings && (
            <Badge tone={settings.bookingsOpen ? 'success' : 'danger'}>
              Bookings {settings.bookingsOpen ? 'open' : 'closed'}
            </Badge>
          )
        }
      />

      {error && (
        <ErrorState
          title="Couldn't load the overview"
          error={error}
          onRetry={() => {
            void refetchSettings();
            void refetchBookings();
          }}
        />
      )}
      {!loaded && !error && <LoadingState label="Loading overview..." />}

      {loaded && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <Stat label="Upcoming interviews" value={upcoming.length} />
            <Stat label="Open seats" value={openSlots.reduce((sum, s) => sum + s.availableSeats, 0)} />
            <Stat label="On the waiting list" value={waiting} />
            <Stat label="Scorecards" value={evaluations.length} />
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
                  <li
                    key={b.id}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-sm"
                  >
                    <span className="font-medium text-ink">{b.candidateName}</span>
                    <span className="text-ink-muted">
                      {formatSlot(b.slotStartUtc, b.slotEndUtc, zone)} · {b.interviewerName ?? 'No interviewer yet'}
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
