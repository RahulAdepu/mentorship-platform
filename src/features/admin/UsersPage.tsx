import { useMemo, useState, type FormEvent } from 'react';
import { Crown, RefreshCw, Search, ShieldCheck, UserPlus } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useAuth } from '@/features/auth/AuthContext';
import { hasPermission, ROLE_LABELS } from '@/lib/rbac';
import { getErrorMessage } from '@/lib/errorMessages';
import { isValidEmail } from '@/lib/validators';
import { CANONICAL_TIMEZONE } from '@/lib/timezone';
import { formatIst } from '@/features/shared/format';
import {
  useUsers,
  useAuditLog,
  useInviteUser,
  useUpdateUserRole,
  useUpdateUserStatus,
  useTransferOwnership,
} from '@/hooks/useUsers';
import type { Role, UserDTO, UserStatus } from '@/types/domain';

const ROLE_OPTIONS: ReadonlyArray<{ value: Role; label: string }> = [
  { value: 'CANDIDATE', label: 'Candidate' },
  { value: 'INTERVIEWER', label: 'Interviewer' },
  { value: 'CO_FOUNDER', label: 'Co-Founder' },
  { value: 'FOUNDER', label: 'Founder' },
];

const STATUS_BADGE_TONE: Record<UserStatus, 'success' | 'warning' | 'danger'> = {
  ACTIVE: 'success',
  INVITED: 'warning',
  SUSPENDED: 'danger',
};

export function UsersPage() {
  const { user: actor, token, refreshSession } = useAuth();
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<Role | 'ALL'>('ALL');
  const [statusFilter, setStatusFilter] = useState<UserStatus | 'ALL'>('ALL');

  // Invite modal
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('CANDIDATE');
  const [inviteError, setInviteError] = useState<string | null>(null);

  // Ownership transfer modal
  const [transferTarget, setTransferTarget] = useState<UserDTO | null>(null);
  const [confirmEmail, setConfirmEmail] = useState('');
  const [transferError, setTransferError] = useState<string | null>(null);

  // Suspend confirmation
  const [suspendTarget, setSuspendTarget] = useState<UserDTO | null>(null);

  const filters = useMemo(
    () => ({ role: roleFilter, status: statusFilter, search }),
    [roleFilter, statusFilter, search],
  );
  const { data: users = [], isLoading: loading, error: loadError, refetch } = useUsers(token, filters);
  const { data: auditAll = [] } = useAuditLog(token);
  const auditEvents = useMemo(() => auditAll.slice(0, 8), [auditAll]);

  const inviteMutation = useInviteUser(token);
  const roleChangeMutation = useUpdateUserRole(token);
  const statusMutation = useUpdateUserStatus(token);
  const transferMutation = useTransferOwnership(token);

  const canTransferOwnership = actor ? hasPermission(actor.role, 'ownership.manage') : false;

  const counts = useMemo(
    () => ({
      total: users.length,
      active: users.filter((u) => u.status === 'ACTIVE').length,
      invited: users.filter((u) => u.status === 'INVITED').length,
      suspended: users.filter((u) => u.status === 'SUSPENDED').length,
      founders: users.filter((u) => u.role === 'FOUNDER' && u.status === 'ACTIVE').length,
    }),
    [users],
  );

  const assignableInviteRoles = useMemo(
    () => ROLE_OPTIONS.filter((opt) => (actor?.role === 'FOUNDER' ? true : opt.value !== 'FOUNDER')),
    [actor?.role],
  );

  function canEditTarget(target: UserDTO): boolean {
    if (!actor) return false;
    if (actor.role === 'CO_FOUNDER' && target.role === 'FOUNDER') return false;
    return hasPermission(actor.role, 'users.manage');
  }

  /** Nobody can suspend themselves (it would end their own session and could lock the platform out). */
  function canToggleStatus(target: UserDTO): boolean {
    return canEditTarget(target) && target.id !== actor?.id;
  }

  function statusButtonProps(u: UserDTO) {
    const isSelf = u.id === actor?.id;
    return {
      variant: u.status === 'SUSPENDED' ? ('secondary' as const) : ('danger' as const),
      size: 'sm' as const,
      disabled: !canToggleStatus(u) || busyUserId === u.id,
      isLoading: busyUserId === u.id,
      title: isSelf ? 'You cannot suspend your own account' : undefined,
      onClick: () => requestStatusToggle(u),
      children: u.status === 'SUSPENDED' ? 'Reactivate' : 'Suspend',
    };
  }

  async function handleInviteSubmit(e: FormEvent) {
    e.preventDefault();
    setInviteError(null);
    if (!isValidEmail(inviteEmail)) {
      setInviteError('Enter a valid email address.');
      return;
    }
    if (inviteName.trim().length < 2) {
      setInviteError('Full name must be at least 2 characters.');
      return;
    }

    inviteMutation.mutate(
      { email: inviteEmail, fullName: inviteName, role: inviteRole, timezone: CANONICAL_TIMEZONE },
      {
        onSuccess: (data) => {
          setInviteOpen(false);
          setInviteEmail('');
          setInviteName('');
          setInviteRole('CANDIDATE');
          setActionSuccess(`Invited ${data.email} as ${ROLE_LABELS[data.role]}.`);
          setActionError(null);
        },
        onError: (err) => setInviteError(getErrorMessage(err)),
      },
    );
  }

  function handleRoleChange(target: UserDTO, nextRole: Role) {
    if (target.role === nextRole) return;
    setActionError(null);
    setActionSuccess(null);
    setBusyUserId(target.id);
    roleChangeMutation.mutate(
      { userId: target.id, role: nextRole },
      {
        onSuccess: () => {
          setActionSuccess(`Updated ${target.email} to ${ROLE_LABELS[nextRole]}.`);
          setBusyUserId(null);
        },
        onError: (err) => {
          setActionError(getErrorMessage(err));
          setBusyUserId(null);
        },
      },
    );
  }

  /** Suspending asks first; reactivating is harmless and runs straight away. */
  function requestStatusToggle(target: UserDTO) {
    if (target.status === 'SUSPENDED') handleStatusToggle(target);
    else setSuspendTarget(target);
  }

  function handleStatusToggle(target: UserDTO) {
    const nextStatus = target.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED';
    setSuspendTarget(null);
    setActionError(null);
    setActionSuccess(null);
    setBusyUserId(target.id);
    statusMutation.mutate(
      { userId: target.id, status: nextStatus },
      {
        onSuccess: () => {
          setActionSuccess(
            nextStatus === 'SUSPENDED'
              ? `Suspended ${target.email} and revoked active sessions.`
              : `Reactivated ${target.email}.`,
          );
          setBusyUserId(null);
        },
        onError: (err) => {
          setActionError(getErrorMessage(err));
          setBusyUserId(null);
        },
      },
    );
  }

  function handleTransferSubmit(e: FormEvent) {
    e.preventDefault();
    if (!transferTarget) return;
    setTransferError(null);
    transferMutation.mutate(
      { targetUserId: transferTarget.id, confirmEmail },
      {
        onSuccess: async (data) => {
          setTransferTarget(null);
          setConfirmEmail('');
          setActionSuccess(`Ownership transferred to ${data.newOwner.email}. Your role is now Co-Founder.`);
          await refreshSession();
        },
        onError: (err) => setTransferError(getErrorMessage(err)),
      },
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">Users &amp; RBAC Management</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Invite verified accounts, enforce role boundaries, and protect primary ownership.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void refetch()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              setInviteError(null);
              setInviteOpen(true);
            }}
            leftIcon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
          >
            Invite user
          </Button>
        </div>
      </div>

      {actionError && <Alert tone="error">{actionError}</Alert>}
      {actionSuccess && <Alert tone="success">{actionSuccess}</Alert>}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-muted">Shown Users</p>
          <p className="mt-1 text-2xl font-bold text-ink">{counts.total}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-muted">Active</p>
          <p className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400">{counts.active}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-muted">Invited</p>
          <p className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400">{counts.invited}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-muted">Suspended</p>
          <p className="mt-1 text-2xl font-bold text-red-600 dark:text-red-400">{counts.suspended}</p>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <div className="grid gap-3 md:grid-cols-3">
          <Input
            label="Search"
            placeholder="Name or email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            label="Role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as Role | 'ALL')}
            options={[{ value: 'ALL', label: 'All roles' }, ...ROLE_OPTIONS]}
          />
          <Select
            label="Status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as UserStatus | 'ALL')}
            options={[
              { value: 'ALL', label: 'All statuses' },
              { value: 'ACTIVE', label: 'Active' },
              { value: 'INVITED', label: 'Invited' },
              { value: 'SUSPENDED', label: 'Suspended' },
            ]}
          />
        </div>
      </Card>

      {/* Users List */}
      {loading ? (
        <LoadingState label="Loading users..." />
      ) : loadError ? (
        <ErrorState title="Couldn't load users" error={loadError} onRetry={() => void refetch()} />
      ) : users.length === 0 ? (
        <EmptyState
          icon={<Search className="h-6 w-6" aria-hidden="true" />}
          title="No matching users"
          description="Try clearing your filters or invite a new team member or candidate."
        />
      ) : (
        <Card className="overflow-hidden p-0">
          {/* Desktop table */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-surface-muted/70 text-xs font-semibold uppercase tracking-wide text-ink-muted">
                <tr>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Timezone</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {users.map((u) => {
                  const editable = canEditTarget(u);
                  const isBusy = busyUserId === u.id;
                  const roleOpts = ROLE_OPTIONS.map((opt) => ({
                    ...opt,
                    disabled: actor?.role === 'CO_FOUNDER' && opt.value === 'FOUNDER',
                  }));
                  return (
                    <tr key={u.id} className="hover:bg-surface-muted/40">
                      <td className="px-4 py-3">
                        <p className="font-medium text-ink">
                          {u.fullName} {u.id === actor?.id && <span className="text-xs text-ink-muted">(you)</span>}
                        </p>
                        <p className="text-xs text-ink-muted">{u.email}</p>
                      </td>
                      <td className="px-4 py-3">
                        <select
                          aria-label={`Role for ${u.email}`}
                          disabled={!editable || isBusy}
                          value={u.role}
                          onChange={(e) => handleRoleChange(u, e.target.value as Role)}
                          className="min-h-[36px] rounded-md border border-border bg-surface-elevated px-2.5 text-xs font-medium text-ink disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {roleOpts.map((opt) => (
                            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-3">
                        <Badge tone={STATUS_BADGE_TONE[u.status]}>{u.status}</Badge>
                      </td>
                      <td className="px-4 py-3 text-xs text-ink-muted">{u.timezone}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-2">
                          {canTransferOwnership &&
                            u.id !== actor?.id &&
                            u.status === 'ACTIVE' &&
                            u.role !== 'CANDIDATE' && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  setTransferTarget(u);
                                  setConfirmEmail('');
                                  setTransferError(null);
                                }}
                                leftIcon={<Crown className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />}
                              >
                                Transfer
                              </Button>
                            )}
                          <Button {...statusButtonProps(u)} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="divide-y divide-border md:hidden">
            {users.map((u) => {
              const editable = canEditTarget(u);
              const isBusy = busyUserId === u.id;
              const roleOpts = ROLE_OPTIONS.map((opt) => ({
                ...opt,
                disabled: actor?.role === 'CO_FOUNDER' && opt.value === 'FOUNDER',
              }));
              return (
                <div key={u.id} className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-ink">{u.fullName}</p>
                      <p className="truncate text-xs text-ink-muted">{u.email}</p>
                    </div>
                    <Badge tone={STATUS_BADGE_TONE[u.status]}>{u.status}</Badge>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <select
                      aria-label={`Mobile role for ${u.email}`}
                      disabled={!editable || isBusy}
                      value={u.role}
                      onChange={(e) => handleRoleChange(u, e.target.value as Role)}
                      className="min-h-[44px] rounded-md border border-border bg-surface-elevated px-3 text-sm font-medium text-ink disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {roleOpts.map((opt) => (
                        <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <span className="text-xs text-ink-muted">{u.timezone}</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button className="flex-1" {...statusButtonProps(u)} />
                    {canTransferOwnership && u.id !== actor?.id && u.status === 'ACTIVE' && u.role !== 'CANDIDATE' && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setTransferTarget(u);
                          setConfirmEmail('');
                          setTransferError(null);
                        }}
                      >
                        Transfer ownership
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* Recent Identity Audit Preview */}
      <Card>
        <CardHeader
          title="Recent Identity Audit Events"
          description="Sanitized log of logins, invites, role changes, suspensions, and ownership transfers."
          action={<ShieldCheck className="h-5 w-5 text-brand-600" aria-hidden="true" />}
        />
        {auditEvents.length === 0 ? (
          <p className="text-sm text-ink-muted">No identity events recorded yet in this session.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {auditEvents.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="min-w-0">
                  <p className="font-medium text-ink">{ev.summary}</p>
                  <p className="text-xs text-ink-muted">
                    {ev.action} · by {ROLE_LABELS[ev.actorRole]}
                  </p>
                </div>
                <span className="text-xs text-ink-muted">{formatIst(ev.timestampUtc)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* Invite User Modal */}
      <Modal
        open={inviteOpen}
        title="Invite User"
        description="Invited users sign in using Email OTP once their account is added."
        onClose={() => setInviteOpen(false)}
      >
        <form onSubmit={handleInviteSubmit} className="space-y-4" noValidate>
          {inviteError && <Alert tone="error">{inviteError}</Alert>}
          <Input
            label="Full name"
            placeholder="e.g. Neha Sharma"
            value={inviteName}
            onChange={(e) => setInviteName(e.target.value)}
            required
          />
          <Input
            label="Email address"
            type="email"
            placeholder="neha@example.com"
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
            required
          />
          <Select
            label="Role"
            value={inviteRole}
            onChange={(e) => setInviteRole(e.target.value as Role)}
            options={assignableInviteRoles}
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

      <ConfirmDialog
        open={Boolean(suspendTarget)}
        title={`Suspend ${suspendTarget?.fullName ?? 'this user'}?`}
        description={`${suspendTarget?.email ?? 'They'} will be signed out everywhere and cannot sign in until reactivated.`}
        confirmLabel="Suspend user"
        isLoading={statusMutation.isPending}
        onConfirm={() => suspendTarget && handleStatusToggle(suspendTarget)}
        onCancel={() => setSuspendTarget(null)}
      />

      {/* Transfer Primary Ownership Modal */}
      <Modal
        open={Boolean(transferTarget)}
        title="Transfer Primary Ownership"
        description="This promotes the selected active user to Founder and changes your role to Co-Founder."
        onClose={() => setTransferTarget(null)}
      >
        {transferTarget && (
          <form onSubmit={handleTransferSubmit} className="space-y-4" noValidate>
            <Alert tone="warning" title="Sensitive ownership operation">
              Type <strong>{transferTarget.email}</strong> to confirm transferring primary ownership to{' '}
              {transferTarget.fullName}.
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
