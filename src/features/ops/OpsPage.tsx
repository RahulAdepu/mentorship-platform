import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Send } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmButton } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Textarea } from '@/components/ui/Textarea';
import { formatDateTime, formatSlot } from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { useAuth } from '@/features/auth/AuthContext';
import { activeStaff, humanize, statusTone } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import {
  useChangeRequests,
  useCreateChangeRequest,
  useUpdateChangeRequest,
  useDemos,
  useCreateDemo,
  useUpdateDemo,
} from '@/hooks/useOps';
import { useNotifications, useRetryNotification, useProcessNotifications } from '@/hooks/useNotifications';
import { useAuditLog, useUsers } from '@/hooks/useUsers';
import { getErrorMessage } from '@/lib/errorMessages';
import { CHANGE_REQUEST_TRANSITIONS } from '@/lib/evaluations';
import { istDateMinutesToUtcIso, parseHHMMToMinutes } from '@/lib/scheduling';
import { isSafeHttpUrl } from '@/lib/validators';
import type { ChangeRequestDTO, ChangeRequestPriority, TechnicalDemoDTO } from '@/types/domain';

type Tab = 'changes' | 'demos' | 'notifications' | 'audit';
const TABS: Tab[] = ['changes', 'demos', 'notifications', 'audit'];
type Dialog =
  | { kind: 'newChange' }
  | { kind: 'editChange'; change: ChangeRequestDTO }
  | { kind: 'newDemo' }
  | { kind: 'completeDemo'; demo: TechnicalDemoDTO };

const PRIORITIES = [
  { value: 'P0', label: 'P0: drop everything' },
  { value: 'P1', label: 'P1: urgent' },
  { value: 'P2', label: 'P2: normal' },
  { value: 'P3', label: 'P3: when possible' },
];

const DIALOG_TITLES: Record<Dialog['kind'], string> = {
  newChange: 'New change request',
  editChange: 'Edit change request',
  newDemo: 'Schedule a demo',
  completeDemo: 'Complete demo',
};

export function OpsPage() {
  const { zone } = useDisplayZone();
  const { token } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t === params.get('tab')) ?? 'changes';

  const changesQuery = useChangeRequests(token);
  const demosQuery = useDemos(token);
  const notificationsQuery = useNotifications(token);
  const auditQuery = useAuditLog(token);
  const { data: changes = [] } = changesQuery;
  const { data: demos = [] } = demosQuery;
  const { data: notifications = [] } = notificationsQuery;
  const { data: audit = [] } = auditQuery;
  const { data: users = [] } = useUsers(token);

  const createChange = useCreateChangeRequest(token);
  const updateChange = useUpdateChangeRequest(token);
  const createDemo = useCreateDemo(token);
  const updateDemo = useUpdateDemo(token);
  const retryNotification = useRetryNotification(token);
  const processNotifications = useProcessNotifications(token);

  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [attendees, setAttendees] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tabQuery = { changes: changesQuery, demos: demosQuery, notifications: notificationsQuery, audit: auditQuery }[
    tab
  ];
  const isLoading = tabQuery.isLoading;
  const loadError = tabQuery.error;
  const anyMutating =
    createChange.isPending ||
    updateChange.isPending ||
    createDemo.isPending ||
    updateDemo.isPending ||
    retryNotification.isPending ||
    processNotifications.isPending;

  const staff = activeStaff(users);
  const names = new Map(users.map((u) => [u.id, u.fullName]));

  function open(next: Dialog) {
    setError(null);
    setNotice(null);
    setAttendees([]);
    setDialog(next);
  }

  async function runMutation(fn: () => Promise<unknown>, successMsg: string, closeDialog = true) {
    setError(null);
    try {
      await fn();
      setNotice(successMsg);
      if (closeDialog) setDialog(null);
    } catch (e: unknown) {
      setError(getErrorMessage(e));
    }
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!dialog) return;
    const form = new FormData(e.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '');
    const priority = field('priority') as ChangeRequestPriority;
    switch (dialog.kind) {
      case 'newChange':
        return void runMutation(
          () =>
            createChange.mutateAsync({
              title: field('title'),
              description: field('description'),
              category: field('category'),
              priority,
            }),
          'Change request created.',
        );
      case 'editChange':
        return void runMutation(
          () =>
            updateChange.mutateAsync({
              changeRequestId: dialog.change.id,
              priority,
              assignedTo: field('assignedTo') || null,
              devNotes: field('devNotes'),
              qaNotes: field('qaNotes'),
            }),
          'Change request updated.',
        );
      case 'newDemo':
        return void runMutation(
          () =>
            createDemo.mutateAsync({
              title: field('title'),
              presenterId: field('presenterId'),
              startUtc: istDateMinutesToUtcIso(field('date'), parseHHMMToMinutes(field('start')) ?? 0),
              endUtc: istDateMinutesToUtcIso(field('date'), parseHHMMToMinutes(field('end')) ?? 0),
              meetingLink: field('meetingLink'),
              attendeeIds: attendees,
            }),
          'Demo scheduled.',
        );
      case 'completeDemo':
        return void runMutation(
          () =>
            updateDemo.mutateAsync({
              demoId: dialog.demo.id,
              status: 'COMPLETED',
              summaryNotes: field('summaryNotes'),
            }),
          'Demo marked complete.',
        );
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Technical operations"
        description="Change requests, team demos, message delivery and the audit trail."
      />

      {!dialog && error && <Alert tone="error">{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {isLoading && <LoadingState label="Loading operations..." />}
      {!isLoading && (
        <>
          <Tabs<Tab>
            label="Operations sections"
            value={tab}
            onChange={(next) => setParams(next === 'changes' ? {} : { tab: next }, { replace: true })}
            items={[
              {
                value: 'changes',
                label: 'Change requests',
                count: changes.filter((c) => c.status !== 'DEPLOYED' && c.status !== 'REJECTED').length,
              },
              { value: 'demos', label: 'Demos', count: demos.filter((d) => d.status === 'SCHEDULED').length },
              {
                value: 'notifications',
                label: 'Notifications',
                count: notifications.filter((n) => n.status !== 'SENT').length,
              },
              { value: 'audit', label: 'Audit trail' },
            ]}
          />

          {loadError && (
            <ErrorState title="Couldn't load this section" error={loadError} onRetry={() => void tabQuery.refetch()} />
          )}

          {!loadError && tab === 'changes' && (
            <div className="space-y-3">
              <Button
                onClick={() => open({ kind: 'newChange' })}
                leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
              >
                New change request
              </Button>
              {changes.length === 0 && (
                <EmptyState
                  title="No change requests"
                  description="Track fixes and improvements to the platform here."
                />
              )}
              {changes.map((c) => (
                <Card key={c.id} className="space-y-3 p-4 text-sm">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={c.priority === 'P0' ? 'danger' : c.priority === 'P1' ? 'warning' : 'neutral'}>
                        {c.priority}
                      </Badge>
                      <span className="font-semibold text-ink">{c.title}</span>
                      <Badge tone={statusTone(c.status)}>{humanize(c.status)}</Badge>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-ink">{c.description}</p>
                    <p className="text-ink-muted">
                      {c.category} · raised by {c.requestedByName} ·{' '}
                      {c.assignedToName ? `with ${c.assignedToName}` : 'unassigned'}
                    </p>
                    {c.devNotes && <p className="whitespace-pre-wrap break-words text-ink-muted">Dev: {c.devNotes}</p>}
                    {c.qaNotes && <p className="whitespace-pre-wrap break-words text-ink-muted">QA: {c.qaNotes}</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {CHANGE_REQUEST_TRANSITIONS[c.status].map((next) => {
                      const move = () =>
                        runMutation(
                          () => updateChange.mutateAsync({ changeRequestId: c.id, status: next }),
                          `Moved to ${humanize(next).toLowerCase()}.`,
                          false,
                        );
                      // Rejecting stops work on a request, so it asks first.
                      return next === 'REJECTED' ? (
                        <ConfirmButton
                          key={next}
                          size="sm"
                          variant="secondary"
                          disabled={anyMutating}
                          title={`Reject "${c.title}"?`}
                          description="Work on it stops. You can reopen it as a new proposal later."
                          confirmLabel="Reject request"
                          onConfirm={move}
                        >
                          Move to rejected
                        </ConfirmButton>
                      ) : (
                        <Button
                          key={next}
                          size="sm"
                          variant="secondary"
                          disabled={anyMutating}
                          onClick={() => void move()}
                        >
                          Move to {humanize(next).toLowerCase()}
                        </Button>
                      );
                    })}
                    <Button size="sm" variant="ghost" onClick={() => open({ kind: 'editChange', change: c })}>
                      Edit
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          )}

          {!loadError && tab === 'demos' && (
            <div className="space-y-3">
              <Button
                onClick={() => open({ kind: 'newDemo' })}
                leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
              >
                Schedule a demo
              </Button>
              {demos.length === 0 && (
                <EmptyState title="No demos" description="Schedule a walkthrough and invite the team." />
              )}
              {demos.map((d) => (
                <Card key={d.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink">{d.title}</span>
                      <Badge tone={statusTone(d.status)}>{humanize(d.status)}</Badge>
                    </div>
                    <p className="text-ink-muted">
                      {formatSlot(d.startUtc, d.endUtc, zone)} · {d.presenterName}
                      {d.attendeeNames.length > 0 && ` with ${d.attendeeNames.join(', ')}`}
                    </p>
                    {isSafeHttpUrl(d.meetingLink) && (
                      <a
                        href={d.meetingLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="break-all font-medium text-brand-700 underline dark:text-brand-200"
                      >
                        {d.meetingLink}
                      </a>
                    )}
                    {d.summaryNotes && <p className="whitespace-pre-wrap break-words text-ink">{d.summaryNotes}</p>}
                  </div>
                  {d.status === 'SCHEDULED' && (
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => open({ kind: 'completeDemo', demo: d })}>
                        Complete
                      </Button>
                      <ConfirmButton
                        size="sm"
                        variant="secondary"
                        disabled={anyMutating}
                        title={`Cancel "${d.title}"?`}
                        description="It stays in the list marked as cancelled, and drops off the presenter's and attendees' schedules."
                        confirmLabel="Cancel demo"
                        onConfirm={() =>
                          runMutation(
                            () => updateDemo.mutateAsync({ demoId: d.id, status: 'CANCELLED' }),
                            'Demo cancelled.',
                            false,
                          )
                        }
                      >
                        Cancel demo
                      </ConfirmButton>
                    </div>
                  )}
                </Card>
              ))}
            </div>
          )}

          {!loadError && tab === 'notifications' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  isLoading={processNotifications.isPending}
                  leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
                  onClick={() =>
                    void runMutation(
                      () => processNotifications.mutateAsync(),
                      'Delivery run finished. See the list for results.',
                      false,
                    )
                  }
                >
                  Deliver now
                </Button>
                <p className="text-sm text-ink-muted">Email and calendar updates also go out every 5 minutes.</p>
              </div>
              {notifications.length === 0 && (
                <EmptyState title="Nothing queued" description="Booking emails and calendar updates appear here." />
              )}
              {notifications.map((n) => (
                <Card key={n.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink">{humanize(n.template.replace('.', ' '))}</span>
                      <Badge tone={statusTone(n.status)}>
                        {n.status === 'DEAD_LETTER' ? 'Gave up' : humanize(n.status)}
                      </Badge>
                    </div>
                    <p className="break-all text-ink-muted">
                      {humanize(n.channel)} to {n.recipientEmail}
                    </p>
                    <p className="text-ink-muted">
                      {n.sentAt
                        ? `Sent ${formatDateTime(n.sentAt, zone)}`
                        : `Queued ${formatDateTime(n.createdAt, zone)}`}
                    </p>
                    {n.lastError && <p className="break-words text-red-700 dark:text-red-400">{n.lastError}</p>}
                  </div>
                  {(n.status === 'FAILED' || n.status === 'DEAD_LETTER') && (
                    <Button
                      size="sm"
                      variant="secondary"
                      isLoading={retryNotification.isPending}
                      onClick={() =>
                        void runMutation(() => retryNotification.mutateAsync(n.id), 'Queued for another try.', false)
                      }
                    >
                      Retry
                    </Button>
                  )}
                </Card>
              ))}
            </div>
          )}

          {!loadError && tab === 'audit' && (
            <Card className="overflow-x-auto p-0">
              <table className="w-full min-w-[640px] text-left text-sm">
                <caption className="sr-only">Most recent changes, newest first</caption>
                <thead className="border-b border-border text-xs text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">
                      When
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      Who
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      Action
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      Details
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {audit.map((a) => (
                    <tr key={a.id} className="align-top">
                      <td className="whitespace-nowrap px-4 py-2.5 text-ink-muted">
                        {formatDateTime(a.timestampUtc, zone)}
                      </td>
                      <td className="px-4 py-2.5 text-ink">{names.get(a.actorId) ?? humanize(a.actorRole)}</td>
                      <td className="px-4 py-2.5 text-ink-muted">{a.action}</td>
                      <td className="break-words px-4 py-2.5 text-ink">{a.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </>
      )}

      <Modal open={dialog !== null} title={dialog ? DIALOG_TITLES[dialog.kind] : ''} onClose={() => setDialog(null)}>
        {dialog && (
          <form onSubmit={submit} className="space-y-4">
            {error && <Alert tone="error">{error}</Alert>}

            {(dialog.kind === 'newChange' || dialog.kind === 'newDemo') && (
              <Input label="Title" name="title" required minLength={3} maxLength={100} />
            )}
            {dialog.kind === 'newChange' && (
              <>
                <Textarea label="What should change, and why?" name="description" required minLength={5} />
                <Input label="Area (optional)" name="category" maxLength={100} placeholder="Booking, email, reports" />
              </>
            )}
            {(dialog.kind === 'newChange' || dialog.kind === 'editChange') && (
              <Select
                label="Priority"
                name="priority"
                defaultValue={dialog.kind === 'editChange' ? dialog.change.priority : 'P2'}
                options={PRIORITIES}
              />
            )}
            {dialog.kind === 'editChange' && (
              <>
                <Select
                  label="Assigned to"
                  name="assignedTo"
                  defaultValue={
                    staff.some((u) => u.id === dialog.change.assignedTo) ? (dialog.change.assignedTo ?? '') : ''
                  }
                  options={[{ value: '', label: 'Nobody' }, ...staff.map((u) => ({ value: u.id, label: u.fullName }))]}
                />
                <Textarea label="Developer notes" name="devNotes" defaultValue={dialog.change.devNotes} />
                <Textarea label="QA notes" name="qaNotes" defaultValue={dialog.change.qaNotes} />
              </>
            )}

            {dialog.kind === 'newDemo' && (
              <>
                <Select
                  label="Presenter"
                  name="presenterId"
                  required
                  defaultValue=""
                  options={[
                    { value: '', label: 'Choose a presenter' },
                    ...staff.map((u) => ({ value: u.id, label: u.fullName })),
                  ]}
                />
                <Input label="Date" name="date" type="date" required />
                <div className="grid grid-cols-2 gap-3">
                  <Input label="Starts (IST)" name="start" type="time" required defaultValue="18:00" />
                  <Input label="Ends (IST)" name="end" type="time" required defaultValue="18:30" />
                </div>
                <Input label="Meeting link (optional)" name="meetingLink" type="url" placeholder="https://" />
                <fieldset>
                  <legend className="mb-1 text-sm font-medium text-ink">Invite</legend>
                  {staff.map((u) => (
                    <label key={u.id} className="flex min-h-[36px] items-center gap-2 text-sm text-ink">
                      <input
                        type="checkbox"
                        className="h-4 w-4"
                        checked={attendees.includes(u.id)}
                        onChange={(e) =>
                          setAttendees((prev) =>
                            e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id),
                          )
                        }
                      />
                      {u.fullName}
                    </label>
                  ))}
                </fieldset>
              </>
            )}
            {dialog.kind === 'completeDemo' && (
              <Textarea label="Summary" name="summaryNotes" hint="What was shown, and what was decided." />
            )}

            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                isLoading={
                  createChange.isPending || updateChange.isPending || createDemo.isPending || updateDemo.isPending
                }
              >
                {dialog.kind === 'newDemo'
                  ? 'Schedule demo'
                  : dialog.kind === 'completeDemo'
                    ? 'Mark complete'
                    : 'Save'}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
