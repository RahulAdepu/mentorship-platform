import { useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Crown, GitMerge, ListPlus, RefreshCw, Search, UserPlus } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from '@/components/ui/Tabs';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import { humanize } from '@/features/shared/format';
import { hasPermission, ROLE_LABELS } from '@/lib/rbac';
import { getErrorMessage } from '@/lib/errorMessages';
import { IST_ZONE, formatDateTime } from '@/lib/datetime';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import {
  useInviteUser,
  useResendInvite,
  useTransferOwnership,
  useUpdateUserRole,
  useUpdateUserStatus,
  useUserDetail,
  useUserSearch,
} from '@/hooks/useUsers';
import type { UserSort } from '@/services/contract';
import type { Role, UserDTO, UserStatus } from '@/types/domain';
import { validateEmailAddress, validatePersonName } from '../../../shared/identity';
import { formatHandle } from '../../../shared/username';
import { BulkInviteDialog } from './users/BulkInviteDialog';
import { IdentityAuditTab } from './users/IdentityAuditTab';
import { UserDetailDrawer } from './users/UserDetailDrawer';
import { MergeAccountsDialog } from './users/MergeAccountsDialog';
import { ROLE_OPTIONS, STATUS_BADGE_TONE, STATUS_OPTIONS, useDebounced } from './users/userUi';

const PAGE_SIZE = 25;
const SORT_OPTIONS: ReadonlyArray<{ value: UserSort; label: string }> = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'name', label: 'Name (A–Z)' },
  { value: 'email', label: 'Email (A–Z)' },
  { value: 'lastLogin', label: 'Last sign-in' },
];

/** Page sections; the choice lives in ?tab= so it can be linked and survives a reload. */
type UsersTab = 'users' | 'audit';

export function UsersPage() {
  const { zone } = useDisplayZone();
  const { user: actor, token, refreshSession } = useAuth();
  const [params, setParams] = useSearchParams();
  const canViewAudit = actor ? hasPermission(actor.role, 'audit.view') : false;
  const tab: UsersTab = params.get('tab') === 'audit' && canViewAudit ? 'audit' : 'users';
  function selectTab(next: string) {
    setParams(next === 'audit' ? { tab: 'audit' } : {}, { replace: true });
  }
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // Filters, sort and page
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<Role | 'ALL'>('ALL');
  const [statusFilter, setStatusFilter] = useState<UserStatus | 'ALL'>('ALL');
  const [sort, setSort] = useState<UserSort>('newest');
  const [page, setPage] = useState(1);
  const debouncedSearch = useDebounced(search.trim());

  // Dialogs
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('CANDIDATE');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteFieldErrors, setInviteFieldErrors] = useState<{ name?: string; email?: string }>({});
  const [bulkOpen, setBulkOpen] = useState(false);
  const [transferTarget, setTransferTarget] = useState<UserDTO | null>(null);
  const [confirmEmail, setConfirmEmail] = useState('');
  const [transferError, setTransferError] = useState<string | null>(null);
  const [statusTarget, setStatusTarget] = useState<UserDTO | null>(null);
  const [roleChange, setRoleChange] = useState<{ user: UserDTO; role: Role } | null>(null);
  const [detailUserId, setDetailUserId] = useState<string | null>(null);
  // Account merge (docs/ACCOUNT_MERGE.md): Founder only; merged accounts are hidden unless shown.
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeRemoveId, setMergeRemoveId] = useState<string | null>(null);
  const [showMerged, setShowMerged] = useState(false);

  const query = useMemo(
    () => ({
      search: debouncedSearch,
      role: roleFilter,
      status: statusFilter,
      sort,
      page,
      pageSize: PAGE_SIZE,
      ...(showMerged ? { showMerged: true } : {}),
    }),
    [debouncedSearch, roleFilter, statusFilter, sort, page, showMerged],
  );
  const { data, isLoading: loading, error: loadError, refetch, isFetching } = useUserSearch(token, query);
  const users = data?.items ?? [];
  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const counts = data?.counts;

  // Upcoming bookings for the suspend warning.
  const { data: statusTargetDetail } = useUserDetail(
    token,
    statusTarget && statusTarget.status !== 'SUSPENDED' ? statusTarget.id : null,
  );

  const inviteMutation = useInviteUser(token);
  const roleChangeMutation = useUpdateUserRole(token);
  const statusMutation = useUpdateUserStatus(token);
  const transferMutation = useTransferOwnership(token);
  const resendMutation = useResendInvite(token);

  const canTransferOwnership = actor ? hasPermission(actor.role, 'ownership.manage') : false;
  const canMergeAccounts = actor ? hasPermission(actor.role, 'users.merge') : false;
  function openMerge(removeId: string | null = null) {
    setMergeRemoveId(removeId);
    setMergeOpen(true);
  }
  const assignableRoles = useMemo(
    () => ROLE_OPTIONS.filter((opt) => (actor?.role === 'FOUNDER' ? true : opt.value !== 'FOUNDER')),
    [actor?.role],
  );
  const roleSelectOptions = ROLE_OPTIONS.map((opt) => ({
    ...opt,
    disabled: actor?.role !== 'FOUNDER' && opt.value === 'FOUNDER',
  }));

  function resetPageAnd<T>(set: (v: T) => void) {
    return (v: T) => {
      set(v);
      setPage(1);
    };
  }
  const setSearchAndReset = resetPageAnd(setSearch);
  const setRoleAndReset = resetPageAnd(setRoleFilter);
  const setStatusAndReset = resetPageAnd(setStatusFilter);

  function announce(message: string) {
    setActionError(null);
    setActionSuccess(message);
  }

  function canEditTarget(target: UserDTO): boolean {
    if (!actor) return false;
    if (target.mergedIntoId) return false; // merged away: history only
    if (actor.role !== 'FOUNDER' && target.role === 'FOUNDER') return false;
    return hasPermission(actor.role, 'users.manage');
  }

  /** Nobody can suspend themselves (it would end their own session and could lock the platform out). */
  function canToggleStatus(target: UserDTO): boolean {
    return canEditTarget(target) && target.id !== actor?.id;
  }

  function statusButtonProps(u: UserDTO) {
    const isSelf = u.id === actor?.id;
    return {
      variant: u.status === 'SUSPENDED' ? ('secondary' as const) : ('quietDanger' as const),
      size: 'sm' as const,
      disabled: !canToggleStatus(u) || busyUserId === u.id,
      isLoading: busyUserId === u.id && statusMutation.isPending,
      title: isSelf ? 'You cannot suspend your own account' : undefined,
      onClick: () => setStatusTarget(u),
      children: u.status === 'SUSPENDED' ? 'Reactivate' : 'Suspend',
    };
  }

  function handleInviteSubmit(e: FormEvent) {
    e.preventDefault();
    setInviteError(null);
    const name = validatePersonName(inviteName, 'Full name');
    const email = validateEmailAddress(inviteEmail);
    setInviteFieldErrors({ name: name.ok ? undefined : name.message, email: email.ok ? undefined : email.message });
    if (!name.ok || !email.ok) return;

    inviteMutation.mutate(
      { email: email.value, fullName: name.value, role: inviteRole, timezone: IST_ZONE },
      {
        onSuccess: (result) => {
          setInviteOpen(false);
          setInviteEmail('');
          setInviteName('');
          setInviteRole('CANDIDATE');
          announce(
            result.inviteResent
              ? `${result.email} was already invited, so the invite was sent again (still ${ROLE_LABELS[result.role]}).`
              : `Invited ${result.email} as ${ROLE_LABELS[result.role]}.`,
          );
        },
        onError: (err) => setInviteError(getErrorMessage(err)),
      },
    );
  }

  function confirmRoleChange() {
    if (!roleChange) return;
    const { user: target, role: nextRole } = roleChange;
    setRoleChange(null);
    setActionError(null);
    setActionSuccess(null);
    setBusyUserId(target.id);
    roleChangeMutation.mutate(
      { userId: target.id, role: nextRole },
      {
        onSuccess: () => announce(`Updated ${target.email} to ${ROLE_LABELS[nextRole]}.`),
        onError: (err) => setActionError(getErrorMessage(err)),
        onSettled: () => setBusyUserId(null),
      },
    );
  }

  function confirmStatusChange() {
    if (!statusTarget) return;
    const target = statusTarget;
    const nextStatus = target.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';
    setStatusTarget(null);
    setActionError(null);
    setActionSuccess(null);
    setBusyUserId(target.id);
    statusMutation.mutate(
      { userId: target.id, status: nextStatus },
      {
        onSuccess: (updated) => {
          if (nextStatus === 'SUSPENDED') {
            const kept = updated.upcomingBookings ?? 0;
            announce(
              `Suspended ${target.email} and revoked active sessions.` +
                (kept ? ` ${kept} upcoming ${kept === 1 ? 'booking was' : 'bookings were'} kept.` : ''),
            );
          } else {
            announce(
              updated.status === 'INVITED'
                ? `Reactivated ${target.email}. They have never signed in, so they are back to Invited.`
                : `Reactivated ${target.email}.`,
            );
          }
        },
        onError: (err) => setActionError(getErrorMessage(err)),
        onSettled: () => setBusyUserId(null),
      },
    );
  }

  function resendInvite(target: UserDTO) {
    setBusyUserId(target.id);
    resendMutation.mutate(target.id, {
      onSuccess: () => announce(`Re-sent the invite to ${target.email}.`),
      onError: (err) => setActionError(getErrorMessage(err)),
      onSettled: () => setBusyUserId(null),
    });
  }

  function handleTransferSubmit(e: FormEvent) {
    e.preventDefault();
    if (!transferTarget) return;
    setTransferError(null);
    transferMutation.mutate(
      { targetUserId: transferTarget.id, confirmEmail },
      {
        onSuccess: async (result) => {
          setTransferTarget(null);
          setConfirmEmail('');
          announce(`Ownership transferred to ${result.newOwner.email}. Your role is now Co-Founder.`);
          await refreshSession();
        },
        onError: (err) => setTransferError(getErrorMessage(err)),
      },
    );
  }

  function openTransfer(u: UserDTO) {
    setTransferTarget(u);
    setConfirmEmail('');
    setTransferError(null);
  }

  const showTransfer = (u: UserDTO) =>
    canTransferOwnership && u.id !== actor?.id && u.status === 'ACTIVE' && u.role !== 'CANDIDATE';

  function roleSelect(u: UserDTO, mobile = false) {
    return (
      <select
        aria-label={`${mobile ? 'Mobile role' : 'Role'} for ${u.email}`}
        disabled={!canEditTarget(u) || u.id === actor?.id || busyUserId === u.id}
        title={u.id === actor?.id ? 'You cannot change your own role' : undefined}
        value={u.role}
        onChange={(e) => {
          const next = e.target.value as Role;
          if (next !== u.role) setRoleChange({ user: u, role: next });
        }}
        className={
          mobile
            ? 'min-h-[44px] rounded-xl border border-border bg-surface-elevated px-3 text-sm font-medium text-ink disabled:cursor-not-allowed disabled:opacity-60'
            : 'min-h-[36px] rounded-xl border border-border bg-surface-elevated px-2.5 text-xs font-medium text-ink disabled:cursor-not-allowed disabled:opacity-60'
        }
      >
        {roleSelectOptions.map((opt) => (
          <option key={opt.value} value={opt.value} disabled={opt.disabled}>
            {opt.label}
          </option>
        ))}
      </select>
    );
  }

  function countChip(key: string, label: string, count: number | undefined, active: boolean, onClick: () => void) {
    return (
      <button
        key={key}
        type="button"
        aria-pressed={active}
        onClick={onClick}
        className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
          active
            ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
            : 'border-transparent bg-surface-muted text-ink-muted hover:text-ink'
        }`}
      >
        {label}
        <span className="tabular-nums text-ink">{count ?? '–'}</span>
      </button>
    );
  }

  function statusBadge(u: UserDTO) {
    if (u.mergedIntoId) {
      return (
        <Badge tone="neutral" title="Merged into another account">
          MERGED
        </Badge>
      );
    }
    return <Badge tone={STATUS_BADGE_TONE[u.status]}>{humanize(u.status)}</Badge>;
  }

  const firstShown = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const lastShown = Math.min(total, page * PAGE_SIZE);
  const statusVerb = statusTarget?.status === 'SUSPENDED' ? 'Reactivate' : 'Suspend';
  const upcoming = statusTargetDetail?.stats.upcomingBookings ?? 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight text-ink md:text-4xl">Users and access</h1>
          <p className="mt-2 text-base text-ink-muted">
            Invite verified accounts, enforce role boundaries, and protect primary ownership.
          </p>
        </div>
        {tab === 'users' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void refetch()}
              isLoading={isFetching && !loading}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            >
              Refresh
            </Button>
            {canMergeAccounts && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openMerge()}
                leftIcon={<GitMerge className="h-4 w-4" aria-hidden="true" />}
              >
                Merge accounts
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setBulkOpen(true)}
              leftIcon={<ListPlus className="h-4 w-4" aria-hidden="true" />}
            >
              Bulk invite
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setInviteError(null);
                setInviteFieldErrors({});
                setInviteOpen(true);
              }}
              leftIcon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
            >
              Invite user
            </Button>
          </div>
        )}
      </div>

      {actionError && <Alert tone="error">{actionError}</Alert>}
      {actionSuccess && <Alert tone="success">{actionSuccess}</Alert>}

      <TabsRoot value={tab} onValueChange={selectTab} className="space-y-6">
        <TabsList aria-label="Users page sections" className="w-full justify-start">
          <TabsTrigger value="users">Users</TabsTrigger>
          {canViewAudit && <TabsTrigger value="audit">Identity audit</TabsTrigger>}
        </TabsList>

        <TabsContent value="users" className="mt-0 space-y-8">
          {/* Counts per status and role (all users); a chip filters the list. */}
          <Card className="space-y-3 border-0 bg-transparent p-0">
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
              {countChip('all', 'All users', counts?.total, statusFilter === 'ALL' && roleFilter === 'ALL', () => {
                setStatusAndReset('ALL');
                setRoleFilter('ALL');
              })}
              {STATUS_OPTIONS.map((s) =>
                countChip(s.value, s.label, counts?.byStatus[s.value], statusFilter === s.value, () =>
                  setStatusAndReset(statusFilter === s.value ? 'ALL' : s.value),
                ),
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by role">
              {ROLE_OPTIONS.map((r) =>
                countChip(r.value, r.label, counts?.byRole[r.value], roleFilter === r.value, () =>
                  setRoleAndReset(roleFilter === r.value ? 'ALL' : r.value),
                ),
              )}
            </div>
          </Card>

          {/* Filters */}
          <Card>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Input
                label="Search"
                type="search"
                placeholder="Name or email..."
                value={search}
                maxLength={100}
                onChange={(e) => setSearchAndReset(e.target.value)}
              />
              <Select
                label="Role"
                value={roleFilter}
                onChange={(e) => setRoleAndReset(e.target.value as Role | 'ALL')}
                options={[{ value: 'ALL', label: 'All roles' }, ...ROLE_OPTIONS]}
              />
              <Select
                label="Status"
                value={statusFilter}
                onChange={(e) => setStatusAndReset(e.target.value as UserStatus | 'ALL')}
                options={[{ value: 'ALL', label: 'All statuses' }, ...STATUS_OPTIONS]}
              />
              <Select
                label="Sort"
                value={sort}
                onChange={(e) => resetPageAnd(setSort)(e.target.value as UserSort)}
                options={SORT_OPTIONS}
              />
            </div>
            <label className="mt-3 flex w-fit cursor-pointer items-center gap-2 text-sm text-ink-muted">
              <input
                type="checkbox"
                checked={showMerged}
                onChange={(e) => resetPageAnd(setShowMerged)(e.target.checked)}
                className="h-4 w-4 rounded border-border"
              />
              Show merged accounts
            </label>
          </Card>

          {/* Users List */}
          {loading ? (
            <LoadingState label="Loading users..." />
          ) : loadError && !data ? (
            <ErrorState title="Couldn't load users" error={loadError} onRetry={() => void refetch()} />
          ) : users.length === 0 ? (
            <EmptyState
              icon={<Search className="h-6 w-6" aria-hidden="true" />}
              title="No matching users"
              description="Try clearing your filters or invite a new team member or candidate."
            />
          ) : (
            <Card className="overflow-hidden p-0">
              {loadError && (
                <div className="p-3">
                  <ErrorState title="Couldn't refresh users" error={loadError} onRetry={() => void refetch()} />
                </div>
              )}
              {/* Desktop table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full table-fixed text-left text-sm">
                  <caption className="sr-only">
                    Users, page {page} of {pageCount}
                  </caption>
                  <thead className="border-b border-border bg-surface-muted/70 text-xs font-semibold uppercase tracking-wide text-ink-muted">
                    <tr>
                      <th scope="col" className="w-[25%] px-4 py-3">
                        User
                      </th>
                      <th scope="col" className="w-[13%] px-4 py-3">
                        Username
                      </th>
                      <th scope="col" className="w-[14%] px-4 py-3">
                        Role
                      </th>
                      <th scope="col" className="w-[10%] px-4 py-3">
                        Status
                      </th>
                      <th scope="col" className="w-[12%] px-4 py-3">
                        Last sign-in
                      </th>
                      <th scope="col" className="w-[26%] px-4 py-3 text-right">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-surface-muted/40">
                        <td className="px-4 py-3">
                          <p className="flex min-w-0 items-baseline gap-1 font-medium text-ink">
                            <span className="truncate" title={u.fullName}>
                              {u.fullName}
                            </span>
                            {u.id === actor?.id && <span className="shrink-0 text-xs text-ink-muted">(you)</span>}
                          </p>
                          <p className="truncate text-xs text-ink-muted" title={u.email}>
                            {u.email}
                          </p>
                        </td>
                        <td className="truncate px-4 py-3 text-xs text-ink-muted" title={u.username ?? undefined}>
                          {u.username ? formatHandle(u.username) : '—'}
                        </td>
                        <td className="px-4 py-3">{roleSelect(u)}</td>
                        <td className="px-4 py-3">{statusBadge(u)}</td>
                        <td className="truncate px-4 py-3 text-xs text-ink-muted">
                          {u.lastLoginAt ? formatDateTime(u.lastLoginAt, zone) : 'Never'}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            <Button variant="ghost" size="sm" className="px-3" onClick={() => setDetailUserId(u.id)}>
                              Details
                            </Button>
                            {u.status === 'INVITED' && canEditTarget(u) && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="px-3"
                                disabled={busyUserId === u.id}
                                onClick={() => resendInvite(u)}
                              >
                                Resend
                              </Button>
                            )}
                            {showTransfer(u) && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="px-3"
                                onClick={() => openTransfer(u)}
                                leftIcon={<Crown className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />}
                              >
                                Transfer
                              </Button>
                            )}
                            <Button {...statusButtonProps(u)} />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile cards */}
              <ul className="divide-y divide-border md:hidden" aria-label="Users">
                {users.map((u) => (
                  <li key={u.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-ink" title={u.fullName}>
                          {u.fullName}
                        </p>
                        <p className="truncate text-xs text-ink-muted" title={u.email}>
                          {u.email}
                        </p>
                        {u.username && <p className="truncate text-xs text-ink-muted">{formatHandle(u.username)}</p>}
                      </div>
                      {statusBadge(u)}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {roleSelect(u, true)}
                      <span className="text-xs text-ink-muted">
                        {u.lastLoginAt ? `Signed in ${formatDateTime(u.lastLoginAt, zone)}` : 'Never signed in'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" size="sm" onClick={() => setDetailUserId(u.id)}>
                        Details
                      </Button>
                      {u.status === 'INVITED' && canEditTarget(u) && (
                        <Button variant="secondary" size="sm" onClick={() => resendInvite(u)}>
                          Resend invite
                        </Button>
                      )}
                      <Button className="flex-1" {...statusButtonProps(u)} />
                      {showTransfer(u) && (
                        <Button variant="secondary" size="sm" onClick={() => openTransfer(u)}>
                          Transfer ownership
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>

              <nav
                aria-label="Pagination"
                className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-sm"
              >
                <p className="text-ink-muted" aria-live="polite">
                  Showing {firstShown}–{lastShown} of {total}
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
        </TabsContent>

        {canViewAudit && (
          <TabsContent value="audit" className="mt-0">
            <IdentityAuditTab token={token} zone={zone} />
          </TabsContent>
        )}
      </TabsRoot>
      {/* Invite User Modal */}
      <Modal
        open={inviteOpen}
        title="Invite user"
        description="Invited users sign in with an emailed sign-in code once their account is added."
        onClose={() => setInviteOpen(false)}
      >
        <form onSubmit={handleInviteSubmit} className="space-y-4" noValidate>
          {inviteError && <Alert tone="error">{inviteError}</Alert>}
          <Input
            label="Full name"
            placeholder="e.g. Neha Sharma"
            value={inviteName}
            maxLength={100}
            autoComplete="off"
            onChange={(e) => setInviteName(e.target.value)}
            error={inviteFieldErrors.name}
            required
          />
          <Input
            label="Email address"
            type="email"
            placeholder="neha@example.com"
            value={inviteEmail}
            maxLength={254}
            autoComplete="off"
            onChange={(e) => setInviteEmail(e.target.value)}
            error={inviteFieldErrors.email}
            required
          />
          <Select
            label="Role"
            value={inviteRole}
            onChange={(e) => setInviteRole(e.target.value as Role)}
            options={assignableRoles}
            hint={
              actor?.role === 'CO_FOUNDER'
                ? 'Only the primary Founder can invite another Founder.'
                : 'Choose the least-privileged role needed.'
            }
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setInviteOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={inviteMutation.isPending}>
              Send invite
            </Button>
          </div>
        </form>
      </Modal>

      <BulkInviteDialog
        open={bulkOpen}
        token={token}
        roleOptions={assignableRoles}
        onClose={() => setBulkOpen(false)}
        onDone={announce}
      />

      <ConfirmDialog
        open={Boolean(roleChange)}
        title={`Change ${roleChange?.user.fullName ?? 'this user'} to ${roleChange ? ROLE_LABELS[roleChange.role] : ''}?`}
        description={`${roleChange?.user.email ?? 'They'} gets ${roleChange ? ROLE_LABELS[roleChange.role] : 'the new'} permissions on their next action; nothing else changes.`}
        confirmLabel="Change role"
        tone="primary"
        isLoading={roleChangeMutation.isPending}
        onConfirm={confirmRoleChange}
        onCancel={() => setRoleChange(null)}
      />

      <ConfirmDialog
        open={Boolean(statusTarget)}
        title={`${statusVerb} ${statusTarget?.fullName ?? 'this user'}?`}
        description={
          statusTarget?.status === 'SUSPENDED'
            ? `${statusTarget.email} will be able to sign in again.`
            : `${statusTarget?.email ?? 'They'} will be signed out everywhere and cannot sign in until reactivated.`
        }
        confirmLabel={statusTarget?.status === 'SUSPENDED' ? 'Reactivate user' : 'Suspend user'}
        tone={statusTarget?.status === 'SUSPENDED' ? 'primary' : 'danger'}
        isLoading={statusMutation.isPending}
        onConfirm={confirmStatusChange}
        onCancel={() => setStatusTarget(null)}
      >
        {statusTarget?.status !== 'SUSPENDED' && upcoming > 0 && (
          <Alert tone="warning">
            They have {upcoming} upcoming {upcoming === 1 ? 'booking' : 'bookings'}. Bookings are kept; cancel them from
            Bookings if the seats should go to someone else.
          </Alert>
        )}
      </ConfirmDialog>

      <UserDetailDrawer
        userId={detailUserId}
        token={token}
        actor={actor}
        canEdit={(() => {
          const u = users.find((x) => x.id === detailUserId);
          return u ? canEditTarget(u) : hasPermission(actor?.role ?? 'CANDIDATE', 'users.manage');
        })()}
        onClose={() => setDetailUserId(null)}
        onMessage={announce}
        onMergeInto={
          canMergeAccounts
            ? (id) => {
                setDetailUserId(null);
                openMerge(id);
              }
            : undefined
        }
      />

      <MergeAccountsDialog
        open={mergeOpen}
        token={token}
        actor={actor}
        initialRemoveId={mergeRemoveId}
        onClose={() => setMergeOpen(false)}
        onMerged={announce}
        onOpenUser={(id) => setDetailUserId(id)}
      />

      {/* Transfer Primary Ownership Modal */}
      <Modal
        open={Boolean(transferTarget)}
        title="Transfer primary ownership"
        description="This promotes the selected active user to Founder and changes your role to Co-Founder."
        onClose={() => setTransferTarget(null)}
      >
        {transferTarget && (
          <form onSubmit={handleTransferSubmit} className="space-y-4" noValidate>
            <Alert tone="warning" title="Sensitive ownership operation">
              Type <strong className="break-all">{transferTarget.email}</strong> to confirm transferring primary
              ownership to {transferTarget.fullName}.
            </Alert>
            {transferError && <Alert tone="error">{transferError}</Alert>}
            <Input
              label="Confirm recipient email"
              type="email"
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
              placeholder={transferTarget.email}
              required
            />
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setTransferTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" variant="danger" isLoading={transferMutation.isPending}>
                Confirm transfer
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
