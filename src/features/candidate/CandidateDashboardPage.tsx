import { useNavigate } from 'react-router-dom';
import { ArrowRight, CalendarCheck2, CalendarPlus, Clock, History, ListChecks } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import { isOpenSwitch, isUpcoming } from '@/features/shared/format';
import { IncomingSwaps } from './IncomingSwaps';
import { downloadIcs } from '@/lib/ics';
import { OUTCOME_LABELS } from '@/lib/evaluations';
import { dayDifferenceHint, formatSlot, zoneAbbr } from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { useSettings } from '@/hooks/useSettings';
import { useMyBookings, useMyResults, useMyWaitlists, useMySwitchRequests } from '@/hooks/useBookings';

export function CandidateDashboardPage() {
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const { zone } = useDisplayZone();

  const {
    data: settings,
    isLoading: settingsLoading,
    error: settingsError,
    refetch: refetchSettings,
  } = useSettings(token);
  const {
    data: bookings = [],
    isLoading: bookingsLoading,
    error: bookingsError,
    refetch: refetchBookings,
  } = useMyBookings(token);
  const { data: results = [] } = useMyResults(token);
  const { data: waitlists = [] } = useMyWaitlists(token);
  const { data: switches = [] } = useMySwitchRequests(token);

  const loading = settingsLoading || bookingsLoading;
  const error = settingsError ?? bookingsError;

  if (loading) return <LoadingState label="Loading your dashboard..." />;
  if (error)
    return (
      <ErrorState
        title="Couldn't load your dashboard"
        error={error}
        onRetry={() => {
          void refetchSettings();
          void refetchBookings();
        }}
      />
    );

  const activeBooking = bookings.find(isUpcoming) ?? null;
  const completedCount = bookings.filter((b) => b.status === 'COMPLETED').length;
  const activeWaitlists = waitlists.filter((w) => w.status === 'WAITING' || w.status === 'OFFERED');
  const pendingSwitches = switches.filter(isOpenSwitch);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-ink md:text-4xl">
            Welcome, {user?.fullName.split(' ')[0] ?? 'Candidate'}
          </h1>
          <p className="mt-2 text-base text-ink-muted">
            Manage your Saturday interview, review published feedback, and track requests.
          </p>
        </div>
        <Badge tone={settings?.bookingsOpen ? 'success' : 'danger'}>
          {settings?.bookingsOpen ? 'Bookings open' : 'Bookings closed'}
        </Badge>
      </div>

      {settings && !settings.bookingsOpen && (
        <Alert tone="warning" title="Booking window currently closed">
          Self-service slot bookings are paused. You can still view your history, published results, and waiting list
          status below.
        </Alert>
      )}

      <IncomingSwaps />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card className="border-0 bg-surface-muted p-5">
          <p className="text-sm text-ink-muted">Active booking</p>
          <p className="mt-2 text-4xl font-semibold tracking-tight text-ink">{activeBooking ? 1 : 0}</p>
        </Card>
        <Card className="border-0 bg-surface-muted p-5">
          <p className="text-sm text-ink-muted">Completed</p>
          <p className="mt-2 text-4xl font-semibold tracking-tight text-ink">{completedCount}</p>
        </Card>
        <Card className="border-0 bg-surface-muted p-5">
          <p className="text-sm text-ink-muted">Published results</p>
          <p className="mt-2 text-4xl font-semibold tracking-tight text-ink">{results.length}</p>
        </Card>
        <Card className="border-0 bg-surface-muted p-5">
          <p className="text-sm text-ink-muted">Waitlist and switches</p>
          <p className="mt-2 text-4xl font-semibold tracking-tight text-ink">
            {activeWaitlists.length} / {pendingSwitches.length}
          </p>
        </Card>
      </div>

      {/* Upcoming / Active Interview */}
      {activeBooking ? (
        <Card className="border-0 bg-surface-muted">
          <CardHeader
            title="Upcoming confirmed interview"
            description={`${activeBooking.slotLabel} · ${activeBooking.slotDurationMin} min`}
            action={<CalendarCheck2 className="h-5 w-5 text-brand-600" aria-hidden="true" />}
          />
          {(() => {
            const hint = dayDifferenceHint(activeBooking.slotStartUtc, zone);
            return (
              <div className="space-y-2 text-sm">
                <p className="flex items-center gap-2 font-semibold text-ink">
                  <Clock className="h-4 w-4 text-brand-600" aria-hidden="true" />
                  <span>
                    {formatSlot(activeBooking.slotStartUtc, activeBooking.slotEndUtc, zone)}{' '}
                    {zoneAbbr(zone, activeBooking.slotStartUtc)}
                  </span>
                </p>
                {hint && <p className="text-xs text-ink-muted">{hint}</p>}
                <div className="flex flex-wrap gap-2 pt-2">
                  <Button
                    size="sm"
                    onClick={() => navigate('/candidate/slots')}
                    leftIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
                  >
                    Manage / Reschedule
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => navigate('/candidate/history')}
                    leftIcon={<ListChecks className="h-4 w-4" aria-hidden="true" />}
                  >
                    Request slot switch
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      downloadIcs(`interview-${activeBooking.slotDateIst}.ics`, {
                        uid: activeBooking.id,
                        title: 'Mentorship interview',
                        startUtc: activeBooking.slotStartUtc,
                        endUtc: activeBooking.slotEndUtc,
                        description: activeBooking.topicNote ? `Topic: ${activeBooking.topicNote}` : undefined,
                      })
                    }
                    leftIcon={<CalendarPlus className="h-4 w-4" aria-hidden="true" />}
                  >
                    Add to calendar
                  </Button>
                </div>
              </div>
            );
          })()}
        </Card>
      ) : (
        <EmptyState
          icon={<CalendarCheck2 className="h-6 w-6" aria-hidden="true" />}
          title="No upcoming interview booked"
          description="Pick an open Saturday slot (9 AM–8 PM IST) or join the waiting list if slots fill up."
          action={<Button onClick={() => navigate('/candidate/slots')}>Browse Saturday slots</Button>}
        />
      )}

      {/* Latest Published Result Preview */}
      <Card>
        <CardHeader
          title="Latest published feedback"
          description="Only ratings formally published by the mentorship team appear here."
          action={
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate('/candidate/history')}
              leftIcon={<History className="h-4 w-4" aria-hidden="true" />}
            >
              View all
            </Button>
          }
        />
        {results.length === 0 ? (
          <p className="text-sm text-ink-muted">No published evaluations yet.</p>
        ) : (
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-ink">
                {results[0]!.slotDateIst} · {results[0]!.slotLabel}
              </span>
              <Badge tone="brand">Score: {results[0]!.overallScore.toFixed(1)} / 5</Badge>
              <Badge tone="success">{OUTCOME_LABELS[results[0]!.outcome]}</Badge>
            </div>
            <p className="text-ink-muted">{results[0]!.candidateFeedback}</p>
          </div>
        )}
      </Card>
    </div>
  );
}
