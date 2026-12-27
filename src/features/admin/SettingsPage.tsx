import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Trash2 } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useAuth } from '@/features/auth/AuthContext';
import { PageHeader } from '@/features/shared/PageHeader';
import { getErrorMessage } from '@/lib/errorMessages';
import { cn } from '@/lib/utils';
import { useSettings, useUpdateSettings } from '@/hooks/useSettings';
import type { PlatformSettings, RegistrationMode } from '@/types/domain';

export function SettingsPage() {
  const { token } = useAuth();
  const { data: settings, isLoading, error: loadError, refetch } = useSettings(token);
  const updateSettings = useUpdateSettings(token);
  const [mode, setMode] = useState<RegistrationMode>('INVITE_ONLY');
  const [rubric, setRubric] = useState<PlatformSettings['defaultRubric']>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setMode(settings.registrationMode);
    setRubric(settings.defaultRubric);
  }, [settings]);

  async function save(patch: Partial<PlatformSettings>, message: string) {
    setActionError(null);
    setNotice(null);
    try {
      await updateSettings.mutateAsync(patch);
      setNotice(message);
    } catch (err) {
      setActionError(getErrorMessage(err));
    }
  }

  function editCriterion(index: number, patch: Partial<PlatformSettings['defaultRubric'][number]>) {
    setRubric((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  }

  function saveRubric(e: FormEvent) {
    e.preventDefault();
    void save({ defaultRubric: rubric }, 'Scorecard criteria saved.');
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Settings"
        description="Who can join, who interviews, when candidates can book, and how interviews are scored."
      />

      {actionError && <Alert tone="error">{actionError}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {loadError && <ErrorState title="Couldn't load settings" error={loadError} onRetry={() => void refetch()} />}
      {isLoading && <LoadingState label="Loading settings..." />}

      {settings && (
        <>
          <Card>
            <CardHeader
              title={settings.bookingsOpen ? 'Bookings are open' : 'Bookings are closed'}
              description="Closing stops candidates from booking or rescheduling. Admins can still book for them."
              action={
                <Button
                  variant={settings.bookingsOpen ? 'quietDanger' : 'primary'}
                  isLoading={updateSettings.isPending}
                  onClick={() =>
                    settings.bookingsOpen
                      ? setConfirmClose(true)
                      : void save({ bookingsOpen: true }, 'Bookings opened.')
                  }
                >
                  {settings.bookingsOpen ? 'Close bookings' : 'Open bookings'}
                </Button>
              }
            />
            <p className="text-sm text-ink-muted">
              Hours, breaks, capacity and cutoffs are in{' '}
              <Link to="/admin/schedule" className="font-medium text-brand-700 underline dark:text-brand-200">
                Schedule &amp; Slots
              </Link>
              .
            </p>
          </Card>

          <Card>
            <CardHeader title="Who can create an account" />
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[260px] flex-1">
                <Select
                  label="Registration"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as RegistrationMode)}
                  options={[
                    { value: 'INVITE_ONLY', label: 'Only people an admin has invited' },
                    { value: 'OPEN_SELF_SIGNUP', label: 'Anyone with an email address, as a candidate' },
                  ]}
                />
              </div>
              <Button
                isLoading={updateSettings.isPending}
                disabled={mode === settings.registrationMode}
                onClick={() => void save({ registrationMode: mode }, 'Registration setting saved.')}
              >
                Save registration
              </Button>
            </div>
          </Card>

          <Card>
            <CardHeader
              title="Who can interview"
              description="By default only accounts with the Interviewer role can be assigned to interviews. Each interviewer takes one interview at a time."
            />
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1 text-sm">
                <p id="founders-can-interview-label" className="font-medium text-ink">
                  Founders can interview
                </p>
                <p id="founders-can-interview-hint" className="text-ink-muted">
                  {settings.foundersCanInterview
                    ? 'On: founders and co-founders also appear in the interviewer list on Bookings, marked "(Founder)".'
                    : 'Off: founders and co-founders run the platform and are not offered as interviewers. Interviews already assigned to them stay until you change them.'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(settings.foundersCanInterview)}
                aria-label="Founders can interview"
                aria-describedby="founders-can-interview-hint"
                disabled={updateSettings.isPending}
                onClick={() =>
                  void save(
                    { foundersCanInterview: !settings.foundersCanInterview },
                    settings.foundersCanInterview
                      ? 'Founders are no longer offered as interviewers.'
                      : 'Founders can now be assigned as interviewers.',
                  )
                }
                className={cn(
                  'relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                  settings.foundersCanInterview ? 'bg-brand-600' : 'bg-surface-muted ring-1 ring-inset ring-border',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-block h-5 w-5 rounded-full bg-white shadow transition-transform',
                    settings.foundersCanInterview ? 'translate-x-[22px]' : 'translate-x-0.5',
                  )}
                />
              </button>
            </div>

            {/* Automatic assignment (shared/auto-assign.ts): on unless an admin turned it off. */}
            <div className="mt-6 flex flex-wrap items-start justify-between gap-3 border-t border-border pt-6">
              <div className="min-w-0 flex-1 space-y-1 text-sm">
                <p id="auto-assign-label" className="font-medium text-ink">
                  Assign interviewers automatically
                </p>
                <p id="auto-assign-hint" className="text-ink-muted">
                  {settings.autoAssignInterviewers !== false
                    ? 'On: each new booking gets a free interviewer, spreading interviews evenly. If nobody is free it stays unassigned for you to pick.'
                    : 'Off: new bookings stay unassigned until you pick an interviewer on Bookings.'}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.autoAssignInterviewers !== false}
                aria-label="Assign interviewers automatically"
                aria-describedby="auto-assign-hint"
                disabled={updateSettings.isPending}
                onClick={() =>
                  void save(
                    { autoAssignInterviewers: !(settings.autoAssignInterviewers !== false) },
                    settings.autoAssignInterviewers !== false
                      ? 'New bookings will wait for you to assign an interviewer.'
                      : 'New bookings will get a free interviewer automatically.',
                  )
                }
                className={cn(
                  'relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                  settings.autoAssignInterviewers !== false
                    ? 'bg-brand-600'
                    : 'bg-surface-muted ring-1 ring-inset ring-border',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'inline-block h-5 w-5 rounded-full bg-white shadow transition-transform',
                    settings.autoAssignInterviewers !== false ? 'translate-x-[22px]' : 'translate-x-0.5',
                  )}
                />
              </button>
            </div>
          </Card>

          <Card>
            <CardHeader
              title="Scorecard criteria"
              description="Used for new scorecards. Saved ones keep the criteria they were scored with."
            />
            <form onSubmit={saveRubric} className="space-y-3">
              {rubric.map((c, i) => (
                <div key={c.id} className="flex items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      label={`Criterion ${i + 1}`}
                      value={c.label}
                      required
                      minLength={2}
                      maxLength={100}
                      onChange={(e) => editCriterion(i, { label: e.target.value })}
                    />
                  </div>
                  <div className="w-24">
                    <Input
                      label="Out of"
                      type="number"
                      min={2}
                      max={10}
                      required
                      value={c.maxScore}
                      onChange={(e) => editCriterion(i, { maxScore: Number(e.target.value) })}
                    />
                  </div>
                  <Button
                    variant="ghost"
                    aria-label={`Remove ${c.label || `criterion ${i + 1}`}`}
                    disabled={rubric.length === 1}
                    onClick={() => setRubric((prev) => prev.filter((_, j) => j !== i))}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              ))}
              <div className="flex flex-wrap justify-between gap-2 pt-2">
                <Button
                  variant="secondary"
                  disabled={rubric.length >= 12}
                  leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                  onClick={() =>
                    setRubric((prev) => [...prev, { id: `c_${Date.now().toString(36)}`, label: '', maxScore: 5 }])
                  }
                >
                  Add criterion
                </Button>
                <Button type="submit" isLoading={updateSettings.isPending}>
                  Save criteria
                </Button>
              </div>
            </form>
          </Card>
        </>
      )}

      <ConfirmDialog
        open={confirmClose}
        title="Close bookings?"
        description="Candidates will not be able to book or reschedule until you open bookings again. Existing bookings stay."
        confirmLabel="Close bookings"
        isLoading={updateSettings.isPending}
        onConfirm={() => {
          setConfirmClose(false);
          void save({ bookingsOpen: false }, 'Bookings closed.');
        }}
        onCancel={() => setConfirmClose(false)}
      />
    </div>
  );
}
