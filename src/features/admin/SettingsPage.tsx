import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Trash2 } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { PageHeader } from '@/features/shared/PageHeader';
import { useAction, useLoad } from '@/features/shared/useApi';
import { apiClient } from '@/services/apiClient';
import type { PlatformSettings, RegistrationMode } from '@/types/domain';

const load = (token: string) => ({ settings: apiClient.getSettings(token) });

export function SettingsPage() {
  const { data, error, reload } = useLoad(load);
  const action = useAction();
  const [mode, setMode] = useState<RegistrationMode>('INVITE_ONLY');
  const [rubric, setRubric] = useState<PlatformSettings['defaultRubric']>([]);

  useEffect(() => {
    if (!data) return;
    setMode(data.settings.registrationMode);
    setRubric(data.settings.defaultRubric);
  }, [data]);

  async function save(patch: Partial<PlatformSettings>, key: string, message: string) {
    if (await action.run(key, (t) => apiClient.updateSettings(t, patch), message)) await reload();
  }

  function editCriterion(index: number, patch: Partial<PlatformSettings['defaultRubric'][number]>) {
    setRubric((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  }

  function saveRubric(e: FormEvent) {
    e.preventDefault();
    void save({ defaultRubric: rubric }, 'rubric', 'Scorecard criteria saved.');
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Settings" description="Who can join, when they can book, and how interviews are scored." />

      {action.error && <Alert tone="error">{action.error}</Alert>}
      {action.notice && <Alert tone="success">{action.notice}</Alert>}
      {error && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingState label="Loading settings..." />}

      {data && (
        <>
          <Card>
            <CardHeader
              title={data.settings.bookingsOpen ? 'Bookings are open' : 'Bookings are closed'}
              description="Closing stops candidates from booking or rescheduling. Admins can still book for them."
              action={
                <Button
                  variant={data.settings.bookingsOpen ? 'danger' : 'primary'}
                  isLoading={action.busy === 'open'}
                  onClick={() =>
                    void save(
                      { bookingsOpen: !data.settings.bookingsOpen },
                      'open',
                      data.settings.bookingsOpen ? 'Bookings closed.' : 'Bookings opened.',
                    )
                  }
                >
                  {data.settings.bookingsOpen ? 'Close bookings' : 'Open bookings'}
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
                isLoading={action.busy === 'mode'}
                disabled={mode === data.settings.registrationMode}
                onClick={() => void save({ registrationMode: mode }, 'mode', 'Registration setting saved.')}
              >
                Save registration
              </Button>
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
                <Button type="submit" isLoading={action.busy === 'rubric'}>
                  Save criteria
                </Button>
              </div>
            </form>
          </Card>
        </>
      )}
    </div>
  );
}
