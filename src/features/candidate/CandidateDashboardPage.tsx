import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CalendarCheck2, CalendarPlus, Clock, History, ListChecks } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import { isUpcoming } from '@/features/shared/format';
import { downloadIcs } from '@/lib/ics';
import { detectUserTimezone, formatDualTime } from '@/lib/timezone';
import { apiClient } from '@/services/apiClient';
import type {
  BookingDTO,
  PlatformSettings,
  PublishedEvaluationDTO,
  SlotSwitchRequestDTO,
  WaitlistDTO,
} from '@/types/domain';

export function CandidateDashboardPage() {
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const userTz = user?.timezone || detectUserTimezone();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settings, setSettings] = useState<PlatformSettings | null>(null);
  const [bookings, setBookings] = useState<BookingDTO[]>([]);
  const [results, setResults] = useState<PublishedEvaluationDTO[]>([]);
  const [waitlists, setWaitlists] = useState<WaitlistDTO[]>([]);
  const [switches, setSwitches] = useState<SlotSwitchRequestDTO[]>([]);

  const loadDashboard = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    const [sRes, bRes, rRes, wRes, swRes] = await Promise.all([
      apiClient.getSettings(token),
      apiClient.listMyBookings(token),
      apiClient.listMyPublishedResults(token),
      apiClient.listMyWaitlists(token),
      apiClient.listMySwitchRequests(token),
    ]);
    setLoading(false);

    if (!sRes.ok) {
      setError(sRes.error.message);
      return;
    }
    if (!bRes.ok || !rRes.ok || !wRes.ok || !swRes.ok) {
      setError('Unable to load all dashboard data. Please retry.');
      return;
    }
    setSettings(sRes.data);
    setBookings(bRes.data);
    setResults(rRes.data);
    setWaitlists(wRes.data);
    setSwitches(swRes.data);
  }, [token]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (loading) return <LoadingState label="Loading your dashboard..." />;
  if (error) return <ErrorState message={error} onRetry={() => void loadDashboard()} />;

  const activeBooking = bookings.find(isUpcoming) ?? null;
  const completedCount = bookings.filter((b) => b.status === 'COMPLETED').length;
  const activeWaitlists = waitlists.filter((w) => w.status === 'WAITING' || w.status === 'OFFERED');
  const pendingSwitches = switches.filter(
    (s) => s.status === 'PENDING' || s.status === 'COUNTERPARTY_ACCEPTED',
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">
            Welcome, {user?.fullName.split(' ')[0] ?? 'Candidate'}
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Manage your Saturday interview, review published feedback, and track requests.
          </p>
        </div>
        <Badge tone={settings?.bookingsOpen ? 'success' : 'danger'}>
          Bookings {settings?.bookingsOpen ? 'OPEN' : 'CLOSED'}
        </Badge>
      </div>

      {settings && !settings.bookingsOpen && (
        <Alert tone="warning" title="Booking window currently closed">
          Self-service slot bookings are paused. You can still view your history, published results,
          and waiting list status below.
        </Alert>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-muted">Active Booking</p>
          <p className="mt-1 text-2xl font-bold text-ink">{activeBooking ? 1 : 0}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-muted">Completed</p>
          <p className="mt-1 text-2xl font-bold text-ink">{completedCount}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-muted">Published Results</p>
          <p className="mt-1 text-2xl font-bold text-brand-600 dark:text-brand-400">
            {results.length}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-muted">Waitlist / Switches</p>
          <p className="mt-1 text-2xl font-bold text-ink">
            {activeWaitlists.length} / {pendingSwitches.length}
          </p>
        </Card>
      </div>

      {/* Upcoming / Active Interview */}
      {activeBooking ? (
        <Card className="border-brand-200 bg-brand-50/40 dark:border-brand-800 dark:bg-brand-950/30">
          <CardHeader
            title="Upcoming Confirmed Interview"
            description="Dual timezone display (canonical IST + your local timezone)"
            action={<CalendarCheck2 className="h-5 w-5 text-brand-600" aria-hidden="true" />}
          />
          {(() => {
            const dual = formatDualTime(activeBooking.slotStartUtc, userTz);
            return (
              <div className="space-y-2 text-sm">
                <p className="font-semibold text-ink">
                  {activeBooking.slotDateIst} · {activeBooking.slotLabel} (
                  {activeBooking.slotDurationMin} min)
                </p>
                <p className="flex items-center gap-2 text-ink">
                  <Clock className="h-4 w-4 text-brand-600" aria-hidden="true" />
                  <span>IST: {dual.ist}</span>
                </p>
                {!dual.sameAsIst && (
                  <p className="text-ink-muted">Local ({userTz}): {dual.local}</p>
                )}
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
          action={
            <Button onClick={() => navigate('/candidate/slots')}>Browse Saturday slots</Button>
          }
        />
      )}

      {/* Latest Published Result Preview */}
      <Card>
        <CardHeader
          title="Latest Published Feedback"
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
              <Badge tone="success">{results[0]!.outcome.replace('_', ' ')}</Badge>
            </div>
            <p className="text-ink-muted">{results[0]!.candidateFeedback}</p>
          </div>
        )}
      </Card>
    </div>
  );
}
