import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Send } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Textarea } from '@/components/ui/Textarea';
import { activeStaff, formatIst, humanize, statusTone } from '@/features/shared/format';
import { PageHeader } from '@/features/shared/PageHeader';
import { useAction, useLoad } from '@/features/shared/useApi';
import { CHANGE_REQUEST_TRANSITIONS } from '@/lib/evaluations';
import { istDateMinutesToUtcIso, parseHHMMToMinutes } from '@/lib/scheduling';
import { isSafeHttpUrl } from '@/lib/validators';
import { apiClient } from '@/services/apiClient';
import type { ChangeRequestDTO, ChangeRequestPriority, TechnicalDemoDTO } from '@/types/domain';

const load = (token: string) => ({
  changes: apiClient.listChangeRequests(token),
  demos: apiClient.listDemos(token),
  notifications: apiClient.listNotifications(token),
  audit: apiClient.listIdentityAudit(token),
  users: apiClient.listUsers(token),
});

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
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t === params.get('tab')) ?? 'changes';
  const { data, error, reload } = useLoad(load);
  const action = useAction();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [attendees, setAttendees] = useState<string[]>([]);

  const staff = activeStaff(data?.users ?? []);
  const names = new Map(data?.users.map((u) => [u.id, u.fullName]));

  function open(next: Dialog) {
    action.clear();
    setAttendees([]);
    setDialog(next);
  }

  async function change(...args: Parameters<typeof action.run>) {
    const result = await action.run(...args);
    if (result !== null) setDialog(null);
    // Refresh after a failed delivery run too, since attempts may have been recorded.
    await reload();
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!dialog) return;
    const form = new FormData(e.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '');
    const priority = field('priority') as ChangeRequestPriority;
    switch (dialog.kind) {
      case 'newChange':
        return void change(
          'dialog',
          (t) =>
            apiClient.createChangeRequest(t, {
              title: field('title'),
              description: field('description'),
              category: field('category'),
              priority,
            }),
          'Change request created.',
        );
      case 'editChange':
        return void change(
          'dialog',
          (t) =>
            apiClient.updateChangeRequest(t, {
              changeRequestId: dialog.change.id,
              priority,
              assignedTo: field('assignedTo') || null,
              devNotes: field('devNotes'),
              qaNotes: field('qaNotes'),
            }),
          'Change request updated.',
        );
      case 'newDemo':
        return void change(
          'dialog',
          (t) =>
            apiClient.createDemo(t, {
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
        return void change(
          'dialog',
          (t) =>
            apiClient.updateDemo(t, {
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

      {!dialog && action.error && <Alert tone="error">{action.error}</Alert>}
      {action.notice && <Alert tone="success">{action.notice}</Alert>}
      {error && <ErrorState message={error} onRetry={() => void reload()} />}
      {!data && !error && <LoadingState label="Loading operations..." />}

      {data && (
        <>
          <Tabs<Tab>
            label="Operations sections"
            value={tab}
            onChange={(next) => setParams(next === 'changes' ? {} : { tab: next }, { replace: true })}
            items={[
              {
                value: 'changes',
                label: 'Change requests',
                count: data.changes.filter((c) => c.status !== 'DEPLOYED' && c.status !== 'REJECTED').length,
              },
              { value: 'demos', label: 'Demos', count: data.demos.filter((d) => d.status === 'SCHEDULED').length },
              {
                value: 'notifications',
                label: 'Notifications',
                count: data.notifications.filter((n) => n.status !== 'SENT').length,
              },
              { value: 'audit', label: 'Audit trail' },
            ]}
          />

          {tab === 'changes' && (
            <div className="space-y-3">
              <Button
                onClick={() => open({ kind: 'newChange' })}
                leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
              >
                New change request
              </Button>
              {data.changes.length === 0 && (
                <EmptyState title="No change requests" description="Track fixes and improvements to the platform here." />
              )}
              {data.changes.map((c) => (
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
                      {c.category} · raised by {c.requestedByName} · {c.assignedToName ? `with ${c.assignedToName}` : 'unassigned'}
                    </p>
                    {c.devNotes && <p className="whitespace-pre-wrap break-words text-ink-muted">Dev: {c.devNotes}</p>}
                    {c.qaNotes && <p className="whitespace-pre-wrap break-words text-ink-muted">QA: {c.qaNotes}</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {CHANGE_REQUEST_TRANSITIONS[c.status].map((next) => (
                      <Button
                        key={next}
                        size="sm"
                        variant="secondary"
                        disabled={action.busy !== null}
                        onClick={() =>
                          void change(
                            c.id,
                            (t) => apiClient.updateChangeRequest(t, { changeRequestId: c.id, status: next }),
                            `Moved to ${humanize(next).toLowerCase()}.`,
                          )
                        }
                      >
                        Move to {humanize(next).toLowerCase()}
                      </Button>
                    ))}
                    <Button size="sm" variant="ghost" onClick={() => open({ kind: 'editChange', change: c })}>
                      Edit
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          )}

          {tab === 'demos' && (
            <div className="space-y-3">
              <Button
                onClick={() => open({ kind: 'newDemo' })}
                leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
              >
                Schedule a demo
              </Button>
              {data.demos.length === 0 && (
                <EmptyState title="No demos" description="Schedule a walkthrough and invite the team." />
              )}
              {data.demos.map((d) => (
                <Card key={d.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink">{d.title}</span>
                      <Badge tone={statusTone(d.status)}>{humanize(d.status)}</Badge>
                    </div>
                    <p className="text-ink-muted">
                      {formatIst(d.startUtc)} · {d.presenterName}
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
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={action.busy !== null}
                        onClick={() =>
                          void change(
                            d.id,
                            (t) => apiClient.updateDemo(t, { demoId: d.id, status: 'CANCELLED' }),
                            'Demo cancelled.',
                          )
                        }
                      >
                        Cancel demo
                      </Button>
                    </div>
                  )}
                </Card>
              ))}
            </div>
          )}

          {tab === 'notifications' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  isLoading={action.busy === 'process'}
                  leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
                  onClick={() =>
                    void change(
                      'process',
                      (t) => apiClient.processNotifications(t),
                      'Delivery run finished. See the list for results.',
                    )
                  }
                >
                  Deliver now
                </Button>
                <p className="text-sm text-ink-muted">Email and calendar updates also go out every 5 minutes.</p>
              </div>
              {data.notifications.length === 0 && (
                <EmptyState title="Nothing queued" description="Booking emails and calendar updates appear here." />
              )}
              {data.notifications.map((n) => (
                <Card key={n.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink">{humanize(n.template.replace('.', ' '))}</span>
                      <Badge tone={statusTone(n.status)}>{n.status === 'DEAD_LETTER' ? 'Gave up' : humanize(n.status)}</Badge>
                    </div>
                    <p className="break-all text-ink-muted">
                      {humanize(n.channel)} to {n.recipientEmail}
                    </p>
                    <p className="text-ink-muted">
                      {n.sentAt ? `Sent ${formatIst(n.sentAt)}` : `Queued ${formatIst(n.createdAt)}`}
                    </p>
                    {n.lastError && <p className="break-words text-red-600 dark:text-red-400">{n.lastError}</p>}
                  </div>
                  {(n.status === 'FAILED' || n.status === 'DEAD_LETTER') && (
                    <Button
                      size="sm"
                      variant="secondary"
                      isLoading={action.busy === n.id}
                      onClick={() =>
                        void change(n.id, (t) => apiClient.retryNotification(t, n.id), 'Queued for another try.')
                      }
                    >
                      Retry
                    </Button>
                  )}
                </Card>
              ))}
            </div>
          )}

          {tab === 'audit' && (
            <Card className="overflow-x-auto p-0">
              <table className="w-full min-w-[640px] text-left text-sm">
                <caption className="sr-only">Most recent changes, newest first</caption>
                <thead className="border-b border-border text-xs text-ink-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">When</th>
                    <th scope="col" className="px-4 py-3 font-medium">Who</th>
                    <th scope="col" className="px-4 py-3 font-medium">Action</th>
                    <th scope="col" className="px-4 py-3 font-medium">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.audit.map((a) => (
                    <tr key={a.id} className="align-top">
                      <td className="whitespace-nowrap px-4 py-2.5 text-ink-muted">{formatIst(a.timestampUtc)}</td>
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
            {action.error && <Alert tone="error">{action.error}</Alert>}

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
                  defaultValue={staff.some((u) => u.id === dialog.change.assignedTo) ? (dialog.change.assignedTo ?? '') : ''}
                  options={[
                    { value: '', label: 'Nobody' },
                    ...staff.map((u) => ({ value: u.id, label: u.fullName })),
                  ]}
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
                          setAttendees((prev) => (e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id)))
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
              <Button type="submit" isLoading={action.busy === 'dialog'}>
                {dialog.kind === 'newDemo' ? 'Schedule demo' : dialog.kind === 'completeDemo' ? 'Mark complete' : 'Save'}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
