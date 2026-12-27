import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Inbox, Search, UserCheck, UserX, X } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Tabs } from '@/components/ui/Tabs';
import { Textarea } from '@/components/ui/Textarea';
import { Toast } from '@/components/ui/Toast';
import { PageHeader } from '@/features/shared/PageHeader';
import { useAuth } from '@/features/auth/AuthContext';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import {
  useAccessRequests,
  useApproveAccessRequest,
  useBulkDecideAccessRequests,
  useDenyAccessRequest,
} from '@/hooks/useAccessRequests';
import { formatDateTime } from '@/lib/datetime';
import { getErrorMessage } from '@/lib/errorMessages';
import { plural } from '@/lib/plural';
import { ROLE_LABELS } from '@/lib/rbac';
import type { AccessRequestDTO, AccessRequestStatus } from '@/services/contract';
import type { Role } from '@/types/domain';
import { DECISION_NOTE_MAX, charCount } from '../../../shared/access-requests';

type Filter = 'PENDING' | 'APPROVED' | 'DENIED' | 'ALL';
const PAGE_SIZE = 20;
const MESSAGE_PREVIEW = 160;

const STATUS_TONE: Record<AccessRequestStatus, BadgeTone> = {
  PENDING: 'warning',
  APPROVED: 'success',
  DENIED: 'danger',
  WITHDRAWN: 'neutral',
  EXPIRED: 'neutral',
};
const STATUS_LABEL: Record<AccessRequestStatus, string> = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  DENIED: 'Denied',
  WITHDRAWN: 'Withdrawn',
  EXPIRED: 'Expired',
};
const SOURCE_LABEL = { GOOGLE: 'Google', EMAIL_CODE: 'Email code' } as const;

/** Who/what a decision dialog is for: one request, or the selected pending ones. */
type Target = { kind: 'one'; request: AccessRequestDTO } | { kind: 'bulk'; ids: string[] };

export function AccessRequestsPage() {
  const { token, user } = useAuth();
  const { zone } = useDisplayZone();
  const [filter, setFilter] = useState<Filter>('PENDING');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [approveTarget, setApproveTarget] = useState<Target | null>(null);
  const [denyTarget, setDenyTarget] = useState<Target | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Search as you type, without a request per keystroke.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchText.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const query = useMemo(() => ({ status: filter, search, page, pageSize: PAGE_SIZE }), [filter, search, page]);
  const { data, error, isLoading, isFetching, refetch } = useAccessRequests(token, query);
  const items = useMemo(() => data?.items ?? [], [data]);
  const counts = data?.counts;
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // Selection only ever holds pending rows that are on screen.
  useEffect(() => {
    setSelected((prev) => {
      const visible = new Set(items.filter((r) => r.status === 'PENDING').map((r) => r.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const pendingOnPage = items.filter((r) => r.status === 'PENDING');
  const allSelected = pendingOnPage.length > 0 && pendingOnPage.every((r) => selected.has(r.id));
  const dismissToast = useCallback(() => setToast(null), []);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function changeFilter(next: Filter) {
    setFilter(next);
    setPage(1);
    setSelected(new Set());
  }

  const tabs = [
    { value: 'PENDING' as const, label: 'Pending', count: counts?.PENDING },
    { value: 'APPROVED' as const, label: 'Approved', count: counts?.APPROVED },
    { value: 'DENIED' as const, label: 'Denied', count: counts?.DENIED },
    {
      value: 'ALL' as const,
      label: 'All',
      count: counts ? Object.values(counts).reduce((a, b) => a + b, 0) : undefined,
    },
  ];

  return (
    <div className="space-y-8">
      <PageHeader
        title="Access requests"
        description="People who confirmed their email and asked to join. Approving creates an invited account."
      />

      <Card className="space-y-4">
        <div className="overflow-x-auto">
          <Tabs label="Filter requests by status" items={tabs} value={filter} onChange={changeFilter} />
        </div>
        <div className="relative">
          <Input
            label="Search requests"
            type="search"
            placeholder="Name or email"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
          <Search
            className="pointer-events-none absolute right-3 top-[38px] h-4 w-4 text-ink-muted"
            aria-hidden="true"
          />
        </div>
      </Card>

      {actionError && (
        <Alert tone="error" title="That didn't go through">
          <p>{actionError}</p>
          <Button variant="secondary" size="sm" className="mt-2" onClick={() => setActionError(null)}>
            Dismiss
          </Button>
        </Alert>
      )}

      {selected.size > 0 && (
        <div
          role="region"
          aria-label="Bulk actions"
          className="sticky top-14 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-sm shadow-card dark:border-brand-700 dark:bg-brand-900/60 md:top-2"
        >
          <span className="mr-auto font-medium text-ink">{plural(selected.size, 'request')} selected</span>
          <Button
            size="sm"
            onClick={() => setApproveTarget({ kind: 'bulk', ids: [...selected] })}
            leftIcon={<UserCheck className="h-4 w-4" aria-hidden="true" />}
          >
            Approve selected
          </Button>
          <Button
            size="sm"
            variant="quietDanger"
            onClick={() => setDenyTarget({ kind: 'bulk', ids: [...selected] })}
            leftIcon={<UserX className="h-4 w-4" aria-hidden="true" />}
          >
            Deny selected
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}

      {error && !data && (
        <ErrorState title="Couldn't load access requests" error={error} onRetry={() => void refetch()} />
      )}
      {isLoading && <LoadingState label="Loading access requests..." />}

      {data && items.length === 0 && (
        <EmptyState
          icon={<Inbox className="h-6 w-6" aria-hidden="true" />}
          title={search ? 'No matching requests' : filter === 'PENDING' ? 'No requests waiting' : 'No requests here'}
          description={
            search
              ? 'Try another name or email.'
              : filter === 'PENDING'
                ? 'New requests appear here, and founders get an email digest at most once an hour.'
                : 'Requests with this status will be listed here.'
          }
        />
      )}

      {data && items.length > 0 && (
        <Card className="p-0">
          {pendingOnPage.length > 0 && (
            <label className="flex min-h-[44px] items-center gap-3 border-b border-border px-4 py-2 text-sm text-ink-muted">
              <input
                type="checkbox"
                className="h-5 w-5 accent-brand-600"
                checked={allSelected}
                onChange={() => setSelected(allSelected ? new Set() : new Set(pendingOnPage.map((r) => r.id)))}
              />
              Select all pending on this page
            </label>
          )}
          <ul className="divide-y divide-border" aria-busy={isFetching}>
            {items.map((r) => (
              <RequestRow
                key={r.id}
                request={r}
                zone={zone}
                selected={selected.has(r.id)}
                onToggle={() => toggle(r.id)}
                onApprove={() => setApproveTarget({ kind: 'one', request: r })}
                onDeny={() => setDenyTarget({ kind: 'one', request: r })}
              />
            ))}
          </ul>
          <nav
            aria-label="Pagination"
            className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-sm"
          >
            <p className="text-ink-muted" aria-live="polite">
              {plural(total, 'request')}
            </p>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                leftIcon={<ChevronLeft className="h-4 w-4" aria-hidden="true" />}
              >
                Previous
              </Button>
              <span className="tabular-nums text-ink-muted">
                Page {page} of {pageCount}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={page >= pageCount}
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
              >
                Next
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </nav>
        </Card>
      )}

      <ApproveDialog
        target={approveTarget}
        canGrantFounder={user?.role === 'FOUNDER'}
        onClose={() => setApproveTarget(null)}
        onDone={(message, failure) => {
          setApproveTarget(null);
          setSelected(new Set());
          setToast(message);
          setActionError(failure);
        }}
      />
      <DenyDialog
        target={denyTarget}
        onClose={() => setDenyTarget(null)}
        onDone={(message, failure) => {
          setDenyTarget(null);
          setSelected(new Set());
          setToast(message);
          setActionError(failure);
        }}
      />
      <Toast message={toast} onDismiss={dismissToast} />
    </div>
  );
}

function RequestRow({
  request: r,
  zone,
  selected,
  onToggle,
  onApprove,
  onDeny,
}: {
  request: AccessRequestDTO;
  zone: string;
  selected: boolean;
  onToggle: () => void;
  onApprove: () => void;
  onDeny: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const long = r.message.length > MESSAGE_PREVIEW;
  const shown = expanded || !long ? r.message : `${r.message.slice(0, MESSAGE_PREVIEW).trimEnd()}…`;
  const pending = r.status === 'PENDING';
  return (
    <li className="flex gap-3 px-4 py-4" aria-label={`Request from ${r.fullName}`}>
      <div className="pt-0.5">
        {pending ? (
          <input
            type="checkbox"
            className="h-5 w-5 accent-brand-600"
            checked={selected}
            onChange={onToggle}
            aria-label={`Select ${r.fullName}`}
          />
        ) : (
          <span className="block h-5 w-5" aria-hidden="true" />
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold text-ink">{r.fullName}</p>
          <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
          <Badge tone="neutral">{SOURCE_LABEL[r.source]}</Badge>
        </div>
        <p className="break-all text-sm text-ink-muted">{r.email}</p>
        {r.message ? (
          <div className="text-sm text-ink">
            {/* Plain text from the requester: rendered as text, never as HTML. */}
            <p className="whitespace-pre-line break-words">{shown}</p>
            {long && (
              <button
                type="button"
                className="mt-1 text-xs font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
              >
                {expanded ? 'Show less' : 'Show more'}
              </button>
            )}
          </div>
        ) : (
          <p className="text-sm italic text-ink-muted">No message</p>
        )}
        <p className="text-xs text-ink-muted">
          Requested {formatDateTime(r.createdAt, zone)}
          {r.submitCount > 1 && <> · updated {formatDateTime(r.updatedAt, zone)}</>}
          {r.decidedAt && !pending && (
            <>
              {' '}
              · {STATUS_LABEL[r.status].toLowerCase()} {formatDateTime(r.decidedAt, zone)}
              {r.decidedByName && <> by {r.decidedByName}</>}
              {r.grantedRole && <> as {ROLE_LABELS[r.grantedRole]}</>}
            </>
          )}
        </p>
        {r.status === 'DENIED' && r.decisionNote && (
          <p className="rounded-md border border-border bg-surface-muted/50 px-3 py-2 text-xs text-ink-muted">
            Note{r.noteShared ? ' (shared with requester)' : ' (internal)'}: {r.decisionNote}
          </p>
        )}
        {pending && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" onClick={onApprove} leftIcon={<Check className="h-4 w-4" aria-hidden="true" />}>
              Approve
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={onDeny}
              leftIcon={<X className="h-4 w-4" aria-hidden="true" />}
            >
              Deny
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

function bulkSummary(verb: string, done: number, failed: number): string {
  return failed ? `${plural(done, 'request')} ${verb}; ${failed} could not be` : `${plural(done, 'request')} ${verb}.`;
}

function ApproveDialog({
  target,
  canGrantFounder,
  onClose,
  onDone,
}: {
  target: Target | null;
  canGrantFounder: boolean;
  onClose: () => void;
  onDone: (message: string | null, failure: string | null) => void;
}) {
  const { token } = useAuth();
  const approve = useApproveAccessRequest(token);
  const bulk = useBulkDecideAccessRequests(token);
  const [role, setRole] = useState<Role>('CANDIDATE');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRole('CANDIDATE');
    setError(null);
  }, [target]);
  if (!target) return null;
  const roles: Role[] = canGrantFounder
    ? ['CANDIDATE', 'INTERVIEWER', 'CO_FOUNDER', 'FOUNDER']
    : ['CANDIDATE', 'INTERVIEWER', 'CO_FOUNDER'];
  const busy = approve.isPending || bulk.isPending;
  const who = target.kind === 'one' ? target.request.fullName : plural(target.ids.length, 'person', 'people');

  async function confirm() {
    setError(null);
    try {
      if (target!.kind === 'one') {
        await approve.mutateAsync({ requestId: target!.request.id, role });
        onDone(`${target!.request.fullName} was approved and invited.`, null);
      } else {
        const res = await bulk.mutateAsync({ action: 'approve', ids: target!.ids, role });
        const failed = res.results.filter((x) => x.outcome !== 'APPROVED');
        onDone(
          bulkSummary('approved', res.approved, failed.length),
          failed.length ? (failed[0]!.message ?? null) : null,
        );
      }
    } catch (err) {
      // 409: someone else decided first, or the email got an account. The list refreshes itself.
      setError(getErrorMessage(err));
    }
  }

  return (
    <Modal
      open
      title={`Approve ${who}?`}
      description="They get an invited account and an email to sign in."
      onClose={onClose}
    >
      <div className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}
        {target.kind === 'one' && <p className="break-all text-sm text-ink-muted">{target.request.email}</p>}
        <Select
          label="Role"
          value={role}
          onChange={(e) => setRole(e.target.value as Role)}
          options={roles.map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
          hint="Requests are for candidate access; choose another role only if you mean to."
        />
        {role !== 'CANDIDATE' && (
          <Alert tone="warning">{ROLE_LABELS[role]} is a staff role with access to other people&apos;s data.</Alert>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} autoFocus>
            Go back
          </Button>
          <Button isLoading={busy} onClick={() => void confirm()}>
            {target.kind === 'one' ? 'Approve' : `Approve ${target.ids.length}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function DenyDialog({
  target,
  onClose,
  onDone,
}: {
  target: Target | null;
  onClose: () => void;
  onDone: (message: string | null, failure: string | null) => void;
}) {
  const { token } = useAuth();
  const deny = useDenyAccessRequest(token);
  const bulk = useBulkDecideAccessRequests(token);
  const [note, setNote] = useState('');
  const [includeNote, setIncludeNote] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setNote('');
    setIncludeNote(false);
    setError(null);
  }, [target]);
  if (!target) return null;
  const busy = deny.isPending || bulk.isPending;
  const length = charCount(note);
  const who = target.kind === 'one' ? target.request.fullName : plural(target.ids.length, 'person', 'people');

  async function confirm() {
    setError(null);
    if (length > DECISION_NOTE_MAX) {
      setError(`Keep the note under ${DECISION_NOTE_MAX} characters.`);
      return;
    }
    try {
      if (target!.kind === 'one') {
        await deny.mutateAsync({ requestId: target!.request.id, note, includeNote });
        onDone(`The request from ${target!.request.fullName} was denied.`, null);
      } else {
        const res = await bulk.mutateAsync({ action: 'deny', ids: target!.ids, note, includeNote });
        const failed = res.results.filter((x) => x.outcome !== 'DENIED');
        onDone(bulkSummary('denied', res.denied, failed.length), failed.length ? (failed[0]!.message ?? null) : null);
      }
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }

  return (
    <Modal
      open
      title={`Deny ${who}?`}
      description="They get a polite email. They can ask again after 30 days."
      onClose={onClose}
    >
      <div className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}
        <div className="space-y-1">
          <Textarea
            label="Note (optional)"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            hint="Kept with the request. Shared with the requester only if you tick the box below."
          />
          <p
            className={`text-right text-xs tabular-nums ${length > DECISION_NOTE_MAX ? 'text-red-600' : 'text-ink-muted'}`}
          >
            {length}/{DECISION_NOTE_MAX}
          </p>
        </div>
        <label className="flex min-h-[44px] cursor-pointer items-start gap-3 text-sm text-ink">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5 shrink-0 accent-brand-600"
            checked={includeNote}
            onChange={(e) => setIncludeNote(e.target.checked)}
            disabled={!note.trim()}
          />
          <span>Include the note in the email to the requester</span>
        </label>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose} autoFocus>
            Go back
          </Button>
          <Button variant="danger" isLoading={busy} onClick={() => void confirm()}>
            {target.kind === 'one' ? 'Deny request' : `Deny ${target.ids.length}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
