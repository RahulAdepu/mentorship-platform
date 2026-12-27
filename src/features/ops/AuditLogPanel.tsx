import { useMemo, useState } from 'react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useAuditSearch } from '@/hooks/useAuditLog';
import { formatDateTime } from '@/lib/datetime';
import { cn } from '@/lib/utils';
import { humanize } from '@/features/shared/format';
import type { AuditQuery } from '@/services/contract';
import { AUDIT_ACTION_SEVERITY, AUDIT_SEVERITIES, type AuditSeverity } from '../../../shared/audit-severity';
import { AuditSeverityBadge } from './AuditSeverityBadge';
import { SEVERITY_HELP, SEVERITY_LABEL } from './auditSeverityUi';

const AREA_LABEL: Record<string, string> = {
  auth: 'Sign-in',
  users: 'People',
  user: 'People',
  ownership: 'People',
  profile: 'Profiles',
  bookings: 'Bookings',
  switchRequests: 'Slot switches',
  waitlist: 'Waitlist',
  evaluations: 'Evaluations',
  slots: 'Slots',
  settings: 'Settings',
  reports: 'Reports',
  notifications: 'Emails',
  demos: 'Demos',
  changeRequests: 'Change requests',
  retention: 'Housekeeping',
  ops: 'Backups',
};

/** "users.updateRole" -> "Update role". */
function actionLabel(action: string): string {
  const verb = action.split('.').slice(1).join(' ');
  return humanize(verb.replace(/([a-z])([A-Z])/g, '$1_$2'));
}

/** True when an action is one of the patterns: an exact action or an area prefix ending in '.'. */
function inScope(action: string, scope: readonly string[]): boolean {
  return scope.some((p) => (p.endsWith('.') ? action.startsWith(p) : action === p));
}

/**
 * Area prefixes ("users.") followed by each action, from the one severity map; with a scope, only
 * the actions inside it ("All actions" then means the whole scope).
 */
function buildActionOptions(scope?: readonly string[]) {
  const byArea = new Map<string, string[]>();
  for (const action of Object.keys(AUDIT_ACTION_SEVERITY).sort()) {
    if (scope && !inScope(action, scope)) continue;
    const area = action.split('.')[0]!;
    byArea.set(area, [...(byArea.get(area) ?? []), action]);
  }
  const options = [{ value: '', label: 'All actions' }];
  for (const [area, actions] of byArea) {
    const name = AREA_LABEL[area] ?? humanize(area);
    if (actions.length > 1) options.push({ value: `${area}.`, label: `${name}: any` });
    for (const a of actions) options.push({ value: a, label: `${name}: ${actionLabel(a).toLowerCase()}` });
  }
  return options;
}
const ACTION_OPTIONS = buildActionOptions();

const ENTITY_OPTIONS = [
  { value: '', label: 'Any record' },
  ...[
    'user',
    'user_profile',
    'bookings',
    'waitlists',
    'slot_switch_requests',
    'evaluations',
    'interview_slots',
    'notifications',
    'system_settings',
    'reports',
    'change_requests',
    'technical_demos',
    'system',
  ].map((value) => ({ value, label: humanize(value) })),
];

const PAGE_SIZE = 50;

type SeverityFilter = 'ALL' | AuditSeverity;

/**
 * The audit trail with its importance levels: filter chips (no counts: counting the whole log on
 * every view would read every row), action / record / date filters and keyset pages (Newer / Older).
 * Times use the viewer's display zone.
 *
 * `actionScope` narrows the whole panel to some actions or area prefixes (the Users page Identity
 * audit tab passes users., auth., profile. ...): the API gets them as one comma list, and the
 * Action filter only offers actions inside the scope.
 */
export function AuditLogPanel({
  token,
  zone,
  names,
  actionScope,
  showRecordFilter = true,
  caption = 'Most recent changes, newest first',
}: {
  token: string | null;
  zone: string;
  /** userId -> name, for the "by" line; falls back to the actor's role. */
  names: ReadonlyMap<string, string>;
  /** Exact actions or prefixes ending in '.'; every query stays inside them. */
  actionScope?: readonly string[];
  /** The Record filter (hidden where the scope already fixes what records appear). */
  showRecordFilter?: boolean;
  /** Screen-reader caption of the table. */
  caption?: string;
}) {
  const scopeKey = actionScope?.join(',') ?? '';
  // Keyed on the joined list, so a new array with the same actions does not rebuild the options.
  const actionOptions = useMemo(
    () => (scopeKey ? buildActionOptions(scopeKey.split(',')) : ACTION_OPTIONS),
    [scopeKey],
  );
  const [severity, setSeverity] = useState<SeverityFilter>('ALL');
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  /** Cursors of the pages before the current one; the last entry is the current page's cursor. */
  const [cursors, setCursors] = useState<Array<string | null>>([null]);

  const rangeError = from && to && from > to ? 'The start date must be on or before the end date.' : undefined;
  const cursor = cursors[cursors.length - 1] ?? null;
  const query = useMemo<AuditQuery>(
    () => ({
      severity: severity === 'ALL' ? undefined : [severity],
      action: action || scopeKey || undefined,
      entityType: entityType || undefined,
      from: rangeError ? undefined : from || undefined,
      to: rangeError ? undefined : to || undefined,
      limit: PAGE_SIZE,
      cursor,
    }),
    [severity, action, scopeKey, entityType, from, to, rangeError, cursor],
  );
  const audit = useAuditSearch(token, query);
  const items = audit.data?.items ?? [];
  const filtered = severity !== 'ALL' || !!action || !!entityType || !!from || !!to;

  /** Any filter change starts again from the newest page. */
  function change<T>(set: (v: T) => void) {
    return (v: T) => {
      set(v);
      setCursors([null]);
    };
  }
  function clearFilters() {
    setSeverity('ALL');
    setAction('');
    setEntityType('');
    setFrom('');
    setTo('');
    setCursors([null]);
  }

  return (
    <Card className="space-y-4 p-4">
      <div role="group" aria-label="Importance" className="flex flex-wrap gap-2">
        {(['ALL', ...AUDIT_SEVERITIES] as SeverityFilter[]).map((s) => {
          const active = severity === s;
          return (
            <button
              key={s}
              type="button"
              aria-pressed={active}
              title={s === 'ALL' ? 'Every level' : SEVERITY_HELP[s]}
              onClick={() => change(setSeverity)(s)}
              className={cn(
                'min-h-[36px] rounded-full border px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
                active
                  ? 'border-brand-600 bg-brand-600 text-white dark:border-brand-400 dark:bg-brand-500 dark:text-white'
                  : 'border-border bg-surface-elevated text-ink hover:bg-surface-muted',
              )}
            >
              {s === 'ALL' ? 'All' : SEVERITY_LABEL[s]}
            </button>
          );
        })}
      </div>

      <div
        className={cn('grid grid-cols-1 gap-3 sm:grid-cols-2', showRecordFilter ? 'lg:grid-cols-4' : 'lg:grid-cols-3')}
      >
        <Select
          label="Action"
          value={action}
          options={actionOptions}
          onChange={(e) => change(setAction)(e.target.value)}
        />
        {showRecordFilter && (
          <Select
            label="Record"
            value={entityType}
            options={ENTITY_OPTIONS}
            onChange={(e) => change(setEntityType)(e.target.value)}
          />
        )}
        <Input
          label="From (UTC day)"
          type="date"
          value={from}
          max={to || undefined}
          onChange={(e) => change(setFrom)(e.target.value)}
        />
        <Input
          label="To (UTC day)"
          type="date"
          value={to}
          min={from || undefined}
          error={rangeError}
          onChange={(e) => change(setTo)(e.target.value)}
        />
      </div>
      {filtered && (
        <div>
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            Clear filters
          </Button>
        </div>
      )}

      {audit.isLoading ? (
        <LoadingState label="Loading audit trail..." />
      ) : audit.error ? (
        <ErrorState title="Could not load the audit trail" error={audit.error} onRetry={() => void audit.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          title={filtered ? 'No matching entries' : 'No audit entries yet'}
          description={
            filtered ? 'Try another level, action or date range.' : 'Changes and sign-ins will be listed here.'
          }
          action={
            filtered ? (
              <Button variant="secondary" size="sm" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        // A table from 640px up; below that each row stacks: level + action, details, then when and who.
        <table className="block w-full text-left text-sm sm:table" aria-busy={audit.isFetching}>
          <caption className="sr-only">{caption}</caption>
          <thead className="hidden border-b border-border text-xs text-ink-muted sm:table-header-group">
            <tr>
              {['Level', 'When', 'Who', 'Action', 'Details'].map((h) => (
                <th key={h} scope="col" className="px-3 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="block divide-y divide-border sm:table-row-group">
            {items.map((a) => (
              <tr key={a.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-3 sm:table-row sm:py-0">
                <td className="order-1 sm:px-3 sm:py-2.5 sm:align-top">
                  <AuditSeverityBadge entry={a} />
                </td>
                <td className="order-4 whitespace-nowrap text-xs text-ink-muted sm:px-3 sm:py-2.5 sm:align-top sm:text-sm">
                  <time dateTime={a.timestampUtc}>{formatDateTime(a.timestampUtc, zone)}</time>
                </td>
                <td className="order-5 text-xs text-ink-muted before:content-['·_'] sm:px-3 sm:py-2.5 sm:align-top sm:text-sm sm:text-ink sm:before:content-none">
                  {names.get(a.actorId) ?? humanize(a.actorRole)}
                </td>
                <td className="order-2 break-all font-mono text-xs text-ink-muted sm:px-3 sm:py-2.5 sm:align-top">
                  {a.action}
                </td>
                <td className="order-3 basis-full break-words text-ink sm:px-3 sm:py-2.5 sm:align-top">{a.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {(cursors.length > 1 || audit.data?.nextCursor) && (
        <nav aria-label="Audit pages" className="flex items-center justify-between gap-2 border-t border-border pt-3">
          <Button
            variant="secondary"
            size="sm"
            disabled={cursors.length <= 1 || audit.isFetching}
            onClick={() => setCursors((c) => c.slice(0, -1))}
          >
            Newer
          </Button>
          <span className="text-xs text-ink-muted">Page {cursors.length}</span>
          <Button
            variant="secondary"
            size="sm"
            disabled={!audit.data?.nextCursor || audit.isFetching}
            onClick={() => audit.data?.nextCursor && setCursors((c) => [...c, audit.data!.nextCursor])}
          >
            Older
          </Button>
        </nav>
      )}
    </Card>
  );
}
