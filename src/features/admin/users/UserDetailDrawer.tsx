import { useEffect, useState, type FormEvent } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Input } from '@/components/ui/Input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/Modal';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { humanize } from '@/features/shared/format';
import { formatDateTime } from '@/lib/datetime';
import { getErrorMessage } from '@/lib/errorMessages';
import { hasPermission, ROLE_LABELS } from '@/lib/rbac';
import {
  useClearUsername,
  useResendInvite,
  useRevokeInvite,
  useUpdateUserDetails,
  useUserDetail,
} from '@/hooks/useUsers';
import type { UserDTO } from '@/types/domain';
import { formatPhone, validateEmailAddress, validatePersonName } from '../../../../shared/identity';
import { formatHandle } from '../../../../shared/username';
import { STATUS_BADGE_TONE } from './userUi';
import { AuditSeverityBadge } from '@/features/ops/AuditSeverityBadge';

/** Side drawer with one user's account, profile, booking counts and audit history. */
export function UserDetailDrawer({
  userId,
  token,
  actor,
  canEdit,
  onClose,
  onMessage,
  onMergeInto,
}: {
  userId: string | null;
  token: string | null;
  actor: UserDTO | null;
  /** Whether the signed-in admin may change this account (co-founders cannot change a Founder). */
  canEdit: boolean;
  onClose: () => void;
  onMessage: (message: string) => void;
  /** Founder only: open the merge wizard with this account as the duplicate (docs/ACCOUNT_MERGE.md). */
  onMergeInto?: (userId: string) => void;
}) {
  const { zone } = useDisplayZone();
  const { data, isLoading, error, refetch } = useUserDetail(token, userId);
  const resend = useResendInvite(token);
  const revoke = useRevokeInvite(token);
  const update = useUpdateUserDetails(token);
  const clearName = useClearUsername(token);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; email?: string }>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [confirmClearName, setConfirmClearName] = useState(false);

  useEffect(() => {
    setEditing(false);
    setActionError(null);
    setFieldErrors({});
  }, [userId]);

  const user = data?.user;
  const isSelf = !!user && user.id === actor?.id;
  // Founder only (docs/USERNAMES.md): not for merged-away accounts, which are history.
  const canClearUsername =
    !!user?.username && !user.mergedIntoId && !!actor && hasPermission(actor.role, 'users.clear_username');

  function startEdit() {
    if (!user) return;
    setName(user.fullName);
    setEmail(user.email);
    setFieldErrors({});
    setActionError(null);
    setEditing(true);
  }

  function save(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    const n = validatePersonName(name, 'Full name');
    const m = validateEmailAddress(email);
    const errors = { name: n.ok ? undefined : n.message, email: m.ok ? undefined : m.message };
    setFieldErrors(errors);
    if (!n.ok || !m.ok) return;
    update.mutate(
      {
        userId: user.id,
        ...(n.value !== user.fullName ? { fullName: n.value } : {}),
        ...(m.value !== user.email ? { email: m.value } : {}),
      },
      {
        onSuccess: (u) => {
          setEditing(false);
          onMessage(
            u.email !== user.email
              ? `Changed ${user.email} to ${u.email}. They were signed out and must sign in with the new address.`
              : `Saved details for ${u.email}.`,
          );
        },
        onError: (err) => setActionError(getErrorMessage(err)),
      },
    );
  }

  return (
    <Dialog open={!!userId} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="left-auto right-0 top-0 h-full max-h-screen w-full max-w-lg translate-x-0 translate-y-0 content-start rounded-none border-y-0 border-r-0 data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:w-[32rem]">
        <DialogHeader className="min-w-0 pr-6">
          <DialogTitle className="truncate leading-tight" title={user?.fullName}>
            {user?.fullName ?? 'User details'}
          </DialogTitle>
          <DialogDescription className="truncate" title={user?.email}>
            {user?.email ?? 'Loading…'}
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <LoadingState label="Loading user..." />
        ) : error || !data || !user ? (
          <ErrorState title="Couldn't load this user" error={error} onRetry={() => void refetch()} />
        ) : (
          <div className="space-y-5 text-sm">
            {actionError && <Alert tone="error">{actionError}</Alert>}

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <div>
                <dt className="text-xs text-ink-muted">Role</dt>
                <dd className="font-medium text-ink">{ROLE_LABELS[user.role]}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Status</dt>
                <dd>
                  <Badge tone={STATUS_BADGE_TONE[user.status]}>{humanize(user.status)}</Badge>
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Last sign-in</dt>
                <dd className="text-ink">{user.lastLoginAt ? formatDateTime(user.lastLoginAt, zone) : 'Never'}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Email verified</dt>
                <dd className="text-ink">{user.emailVerified ? 'Yes' : 'Not yet'}</dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Bookings</dt>
                <dd className="text-ink">
                  {data.stats.bookingsTotal} total, {data.stats.upcomingBookings} upcoming
                </dd>
              </div>
              <div>
                <dt className="text-xs text-ink-muted">Evaluations</dt>
                <dd className="text-ink">{data.stats.evaluations}</dd>
              </div>
              {user.role === 'CANDIDATE' && (
                <div className="col-span-2">
                  <dt className="text-xs text-ink-muted">Username</dt>
                  <dd className="flex flex-wrap items-center gap-2 text-ink">
                    <span className="break-all">{user.username ? formatHandle(user.username) : 'Not chosen yet'}</span>
                    {canClearUsername && (
                      <Button variant="quietDanger" size="sm" onClick={() => setConfirmClearName(true)}>
                        Clear username
                      </Button>
                    )}
                  </dd>
                </div>
              )}
              <div className="col-span-2">
                <dt className="text-xs text-ink-muted">Timezone</dt>
                <dd className="text-ink">{user.timezone}</dd>
              </div>
              {data.aliases && data.aliases.length > 0 && (
                <div className="col-span-2">
                  <dt className="text-xs text-ink-muted">Also signs in with</dt>
                  <dd className="break-all text-ink">{data.aliases.join(', ')}</dd>
                </div>
              )}
            </dl>

            {user.mergedIntoId && (
              <Alert tone="info" title="Merged account">
                This account was merged into another account
                {user.mergedAt ? ` on ${formatDateTime(user.mergedAt, zone)}` : ''}. It is kept for history only and can
                no longer sign in or be changed.
              </Alert>
            )}

            {user.status === 'SUSPENDED' && data.stats.upcomingBookings > 0 && (
              <Alert tone="warning">
                Suspended, but still holds {data.stats.upcomingBookings} upcoming{' '}
                {data.stats.upcomingBookings === 1 ? 'booking' : 'bookings'}. Cancel them from Bookings if the seats
                should go to someone else.
              </Alert>
            )}

            {editing ? (
              <form onSubmit={save} className="space-y-3" noValidate aria-label="Edit user details">
                <Input
                  label="Full name"
                  value={name}
                  maxLength={100}
                  onChange={(e) => setName(e.target.value)}
                  error={fieldErrors.name}
                />
                <Input
                  label="Email"
                  type="email"
                  value={email}
                  maxLength={254}
                  onChange={(e) => setEmail(e.target.value)}
                  error={fieldErrors.email}
                  disabled={isSelf}
                  hint={
                    isSelf
                      ? 'You cannot change your own email here.'
                      : 'Changing it signs them out; they sign in again with the new address.'
                  }
                />
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" isLoading={update.isPending}>
                    Save details
                  </Button>
                </div>
              </form>
            ) : (
              canEdit && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" onClick={startEdit}>
                    Edit name or email
                  </Button>
                  {onMergeInto && !isSelf && user.role !== 'FOUNDER' && (
                    <Button variant="secondary" size="sm" onClick={() => onMergeInto(user.id)}>
                      Merge into…
                    </Button>
                  )}
                  {user.status === 'INVITED' && (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        isLoading={resend.isPending}
                        onClick={() =>
                          resend.mutate(user.id, {
                            onSuccess: () => onMessage(`Re-sent the invite to ${user.email}.`),
                            onError: (err) => setActionError(getErrorMessage(err)),
                          })
                        }
                      >
                        Resend invite
                      </Button>
                      {!isSelf && (
                        <Button variant="quietDanger" size="sm" onClick={() => setConfirmRevoke(true)}>
                          Revoke invite
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )
            )}

            <section aria-label="Profile details" className="space-y-1">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Profile</h3>
              {data.profile.updatedAt ? (
                <ul className="space-y-1 text-ink">
                  {data.profile.headline && <li className="break-words">{data.profile.headline}</li>}
                  {data.profile.location && <li>{data.profile.location}</li>}
                  {data.profile.phone && <li>{formatPhone(data.profile.phone)}</li>}
                  {data.profile.yearsExperience !== null && <li>{data.profile.yearsExperience} years of experience</li>}
                  {data.profile.skills.length > 0 && (
                    <li className="break-words">Skills: {data.profile.skills.map((s) => s.name).join(', ')}</li>
                  )}
                </ul>
              ) : (
                <p className="text-ink-muted">No profile details yet.</p>
              )}
            </section>

            <section aria-label="Account history" className="space-y-1">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">History</h3>
              {data.audit.length === 0 ? (
                <p className="text-ink-muted">No changes recorded.</p>
              ) : (
                <ol className="divide-y divide-border">
                  {data.audit.map((a) => (
                    <li key={a.id} className="py-2">
                      <p className="flex items-start gap-2 break-words text-ink">
                        <AuditSeverityBadge entry={a} />
                        <span className="min-w-0">{a.summary}</span>
                      </p>
                      <p className="text-xs text-ink-muted">
                        {formatDateTime(a.timestampUtc, zone)} · by {ROLE_LABELS[a.actorRole] ?? a.actorRole}
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        )}

        <ConfirmDialog
          open={confirmRevoke}
          title={`Revoke the invite for ${user?.email ?? 'this person'}?`}
          description="The pending account is removed and the invite link stops working. You can invite them again later."
          confirmLabel="Revoke invite"
          isLoading={revoke.isPending}
          onCancel={() => setConfirmRevoke(false)}
          onConfirm={() =>
            user &&
            revoke.mutate(user.id, {
              onSuccess: () => {
                setConfirmRevoke(false);
                onMessage(`Revoked the invite for ${user.email}.`);
                onClose();
              },
              onError: (err) => {
                setConfirmRevoke(false);
                setActionError(getErrorMessage(err));
              },
            })
          }
        />
        <ConfirmDialog
          open={confirmClearName}
          title={`Clear the username ${user?.username ? formatHandle(user.username) : ''}?`}
          description="Other candidates see “Booked” on their slot until they choose a new username. They must choose one at their next visit before booking or asking for a swap. Their bookings and requests are not changed."
          confirmLabel="Clear username"
          isLoading={clearName.isPending}
          onCancel={() => setConfirmClearName(false)}
          onConfirm={() =>
            user &&
            clearName.mutate(user.id, {
              onSuccess: () => {
                setConfirmClearName(false);
                onMessage(`Cleared the username of ${user.email}. They will choose a new one at their next visit.`);
                void refetch();
              },
              onError: (err) => {
                setConfirmClearName(false);
                setActionError(getErrorMessage(err));
              },
            })
          }
        />
      </DialogContent>
    </Dialog>
  );
}
