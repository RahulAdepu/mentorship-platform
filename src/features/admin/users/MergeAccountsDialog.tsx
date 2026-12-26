import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowLeftRight, CheckCircle2, GitMerge, Search, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/Modal';
import { LoadingState } from '@/components/feedback/States';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { useUserDetail, useUserSearch } from '@/hooks/useUsers';
import { MergeApiError, mergePreviewKey, useMergeAccounts, useMergePreview } from '@/hooks/useAccountMerge';
import { formatDateTime } from '@/lib/datetime';
import { getErrorMessage } from '@/lib/errorMessages';
import { ROLE_LABELS } from '@/lib/rbac';
import { cn } from '@/lib/utils';
import type {
  MergePreviewDTO,
  MergeResultDTO,
  ProfileChoice,
  ProfileChoices,
  ProfileMergeField,
} from '@/services/contract';
import type { UserDTO } from '@/types/domain';
import { normalizeEmail } from '@/lib/validators';
import { STATUS_BADGE_TONE, useDebounced } from './userUi';

type Step = 'pick' | 'preview' | 'confirm' | 'done';
const STEPS: Array<{ id: Exclude<Step, 'done'>; label: string }> = [
  { id: 'pick', label: 'Choose accounts' },
  { id: 'preview', label: 'Review' },
  { id: 'confirm', label: 'Confirm' },
];
const STATUS_TEXT = { ACTIVE: 'Active', INVITED: 'Invited', SUSPENDED: 'Suspended' } as const;

/**
 * "Merge accounts" wizard (docs/ACCOUNT_MERGE.md): pick the account to keep and the duplicate,
 * review what moves and how clashes are resolved, then type the duplicate's email to confirm.
 * Founder only; the server enforces every rule again.
 */
export function MergeAccountsDialog({
  open,
  token,
  actor,
  initialRemoveId,
  onClose,
  onMerged,
  onOpenUser,
}: {
  open: boolean;
  token: string | null;
  actor: UserDTO | null;
  /** Pre-selects the duplicate ("Merge into…" from the user drawer). */
  initialRemoveId?: string | null;
  onClose: () => void;
  onMerged: (message: string) => void;
  onOpenUser: (userId: string) => void;
}) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>('pick');
  const [keep, setKeep] = useState<UserDTO | null>(null);
  const [remove, setRemove] = useState<UserDTO | null>(null);
  const [choices, setChoices] = useState<ProfileChoices>({});
  const [confirmText, setConfirmText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<MergeResultDTO | null>(null);
  const initial = useUserDetail(token, open && initialRemoveId ? initialRemoveId : null);

  useEffect(() => {
    if (!open) return;
    setStep('pick');
    setKeep(null);
    setRemove(null);
    setChoices({});
    setConfirmText('');
    setError(null);
    setNotice(null);
    setResult(null);
  }, [open, initialRemoveId]);

  useEffect(() => {
    if (open && initialRemoveId && initial.data?.user && !remove) setRemove(initial.data.user);
  }, [open, initialRemoveId, initial.data, remove]);

  const previewQuery = useMergePreview(
    token,
    keep?.id ?? null,
    remove?.id ?? null,
    open && (step === 'preview' || step === 'confirm'),
  );
  const preview = previewQuery.data;
  const merge = useMergeAccounts(token);

  function swap() {
    setKeep(remove);
    setRemove(keep);
    setChoices({});
  }

  function goPreview() {
    setError(null);
    setNotice(null);
    setStep('preview');
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!preview || !keep || !remove) return;
    setError(null);
    merge.mutate(
      {
        keepId: keep.id,
        removeId: remove.id,
        confirmEmail: confirmText,
        keepVersion: preview.keep.version,
        removeVersion: preview.remove.version,
        profileChoices: choices,
      },
      {
        onSuccess: (res) => {
          setResult(res);
          setStep('done');
          onMerged(
            `Merged ${res.removedEmail} into ${res.keep.email}. Both addresses now sign in to ${res.keep.fullName}.`,
          );
        },
        onError: (err) => {
          if (err instanceof MergeApiError && err.preview) {
            // Someone changed one of the accounts: show the fresh preview and review again.
            qc.setQueryData(mergePreviewKey(keep.id, remove.id), err.preview);
            setNotice(getErrorMessage(err));
            setConfirmText('');
            setStep('preview');
            return;
          }
          setError(getErrorMessage(err));
        },
      },
    );
  }

  const stepIndex = STEPS.findIndex((s) => s.id === step);
  const isSelf = (u: UserDTO | null) => !!u && u.id === actor?.id;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !merge.isPending && onClose()}>
      <DialogContent className="max-w-3xl gap-5 sm:p-6">
        <DialogHeader className="pr-6">
          <DialogTitle className="flex items-center gap-2">
            <GitMerge className="h-5 w-5 text-brand-600 dark:text-brand-300" aria-hidden="true" />
            Merge accounts
          </DialogTitle>
          <DialogDescription>
            One person, two accounts. Everything from the duplicate moves to the account you keep, and the duplicate can
            no longer sign in. This cannot be undone.
          </DialogDescription>
        </DialogHeader>

        {step !== 'done' && (
          <ol className="flex flex-wrap items-center gap-2 text-xs" aria-label="Merge steps">
            {STEPS.map((s, i) => (
              <li
                key={s.id}
                aria-current={s.id === step ? 'step' : undefined}
                className={cn(
                  'flex items-center gap-1.5 rounded-full border px-2.5 py-1',
                  s.id === step
                    ? 'border-brand-500 bg-brand-50 font-semibold text-brand-800 dark:bg-brand-950/50 dark:text-brand-100'
                    : i < stepIndex
                      ? 'border-border text-ink'
                      : 'border-border text-ink-muted',
                )}
              >
                <span aria-hidden="true">{i < stepIndex ? '✓' : i + 1}</span>
                <span>
                  <span className="sr-only">Step {i + 1}: </span>
                  {s.label}
                </span>
              </li>
            ))}
          </ol>
        )}

        {step === 'pick' && (
          <div className="space-y-4">
            <div className="grid items-start gap-3 md:grid-cols-[1fr_auto_1fr]">
              <AccountPicker
                token={token}
                label="Account to keep"
                tone="keep"
                value={keep}
                excludeId={remove?.id}
                onChange={setKeep}
              />
              <div className="flex justify-center md:pt-8">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={swap}
                  disabled={!keep && !remove}
                  leftIcon={<ArrowLeftRight className="h-4 w-4" aria-hidden="true" />}
                  aria-label="Swap which account is kept and which is removed"
                >
                  Swap
                </Button>
              </div>
              <AccountPicker
                token={token}
                label="Duplicate to remove"
                tone="remove"
                value={remove}
                excludeId={keep?.id}
                onChange={setRemove}
              />
            </div>
            {keep && remove && keep.role !== remove.role && (
              <Alert tone="warning">
                The accounts have different roles ({ROLE_LABELS[keep.role]} and {ROLE_LABELS[remove.role]}). Change one
                account's role so both match, then merge.
              </Alert>
            )}
            {isSelf(remove) && <Alert tone="warning">You cannot merge away the account you are signed in with.</Alert>}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button onClick={goPreview} disabled={!keep || !remove || keep.id === remove.id}>
                Review merge
              </Button>
            </div>
          </div>
        )}

        {step === 'preview' && (
          <div className="space-y-4">
            {notice && <Alert tone="warning">{notice}</Alert>}
            {previewQuery.isLoading || !preview ? (
              previewQuery.error ? (
                <Alert tone="error">{getErrorMessage(previewQuery.error)}</Alert>
              ) : (
                <LoadingState label="Checking both accounts..." />
              )
            ) : (
              <PreviewBody
                preview={preview}
                choices={choices}
                onChoice={(f, v) => setChoices((c) => ({ ...c, [f]: v }))}
              />
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setStep('pick')}>
                Back
              </Button>
              <Button
                onClick={() => {
                  setError(null);
                  setStep('confirm');
                }}
                disabled={!preview?.canMerge}
              >
                Continue
              </Button>
            </div>
          </div>
        )}

        {step === 'confirm' && preview && (
          <form onSubmit={submit} className="space-y-4" noValidate>
            <Alert tone="warning" title="This cannot be undone">
              <p>
                <strong className="break-all">{preview.remove.user.email}</strong> is merged into{' '}
                <strong className="break-all">{preview.keep.user.email}</strong>.{' '}
                {totalMoved(preview) > 0
                  ? `${totalMoved(preview)} ${totalMoved(preview) === 1 ? 'record moves' : 'records move'}`
                  : 'Nothing needs to move'}
                {preview.conflicts.length > 0 &&
                  `, ${preview.conflicts.length} ${preview.conflicts.length === 1 ? 'clash is' : 'clashes are'} resolved as shown`}
                . The duplicate is suspended and its sessions end
                {preview.sessionsToRevoke > 0 ? ` (${preview.sessionsToRevoke} signed-in)` : ''}; its old address keeps
                working as a second sign-in address for the kept account.
              </p>
            </Alert>
            {error && <Alert tone="error">{error}</Alert>}
            <Input
              label={`Type ${preview.remove.user.email} to confirm`}
              type="email"
              autoComplete="off"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder={preview.remove.user.email}
              hint="This is the account that will be removed."
            />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setStep('preview')} disabled={merge.isPending}>
                Back
              </Button>
              <Button
                type="submit"
                variant="danger"
                isLoading={merge.isPending}
                disabled={normalizeEmail(confirmText) !== normalizeEmail(preview.remove.user.email)}
                leftIcon={<GitMerge className="h-4 w-4" aria-hidden="true" />}
              >
                Merge accounts
              </Button>
            </div>
          </form>
        )}

        {step === 'done' && result && (
          <div className="space-y-4" role="status">
            <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-100">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-semibold">Accounts merged</p>
                <p className="mt-1 text-sm">
                  {result.keep.fullName} now signs in with{' '}
                  {result.signInEmails.map((e, i) => (
                    <span key={e}>
                      {i > 0 && (i === result.signInEmails.length - 1 ? ' or ' : ', ')}
                      <strong className="break-all">{e}</strong>
                    </span>
                  ))}
                  .
                </p>
              </div>
            </div>
            {result.moved.length > 0 && (
              <ul className="grid gap-1 text-sm sm:grid-cols-2">
                {result.moved.map((m) => (
                  <li key={m.key} className="flex justify-between gap-3 rounded-md bg-surface-muted px-3 py-1.5">
                    <span className="text-ink-muted">{m.label}</span>
                    <span className="font-medium tabular-nums text-ink">{m.count}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={onClose}>
                Done
              </Button>
              <Button
                onClick={() => {
                  onClose();
                  onOpenUser(result.keep.id);
                }}
              >
                Open {result.keep.fullName}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const totalMoved = (p: MergePreviewDTO) => p.moves.reduce((n, m) => n + m.count, 0);

function ToneLabel({ tone }: { tone: 'keep' | 'remove' }) {
  return tone === 'keep' ? (
    <Badge tone="success" className="gap-1 font-semibold uppercase tracking-wide">
      <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> Keep
    </Badge>
  ) : (
    <Badge tone="danger" className="gap-1 font-semibold uppercase tracking-wide">
      <X className="h-3 w-3" aria-hidden="true" /> Remove
    </Badge>
  );
}

/** Search-as-you-type account picker with the chosen account shown as a card. */
function AccountPicker({
  token,
  label,
  tone,
  value,
  excludeId,
  onChange,
}: {
  token: string | null;
  label: string;
  tone: 'keep' | 'remove';
  value: UserDTO | null;
  excludeId?: string;
  onChange: (u: UserDTO | null) => void;
}) {
  const { zone } = useDisplayZone();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search.trim());
  const query = useMemo(() => ({ search: debounced, sort: 'name' as const, pageSize: 8, page: 1 }), [debounced]);
  const results = useUserSearch(value ? null : token, query);
  const detail = useUserDetail(token, value?.id ?? null);
  const items = (results.data?.items ?? []).filter((u) => u.id !== excludeId);
  const listId = `${tone}-account-results`;

  return (
    <section
      aria-label={label}
      className={cn(
        'min-w-0 space-y-2 rounded-xl border p-3',
        tone === 'keep' ? 'border-emerald-300 dark:border-emerald-800' : 'border-red-300 dark:border-red-800',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">{label}</h3>
        <ToneLabel tone={tone} />
      </div>
      {value ? (
        <div className="space-y-2">
          <AccountFacts user={value} bookings={detail.data?.stats.bookingsTotal} zone={zone} />
          <Button variant="ghost" size="sm" onClick={() => onChange(null)}>
            Change
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          <Input
            label={`Search ${tone === 'keep' ? 'the account to keep' : 'the duplicate'}`}
            type="search"
            placeholder="Name or email..."
            value={search}
            maxLength={100}
            onChange={(e) => setSearch(e.target.value)}
            aria-controls={listId}
          />
          {results.isLoading ? (
            <p className="text-xs text-ink-muted">Searching…</p>
          ) : items.length === 0 ? (
            <p className="flex items-center gap-1.5 text-xs text-ink-muted">
              <Search className="h-3.5 w-3.5" aria-hidden="true" /> No matching accounts.
            </p>
          ) : (
            <ul id={listId} className="max-h-56 space-y-1 overflow-y-auto" aria-label={`${label}: results`}>
              {items.map((u) => (
                <li key={u.id}>
                  <button
                    type="button"
                    onClick={() => onChange(u)}
                    className="w-full rounded-md border border-transparent px-2 py-1.5 text-left hover:border-border hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <span className="block truncate text-sm font-medium text-ink">{u.fullName}</span>
                    <span className="block truncate text-xs text-ink-muted">
                      {u.email} · {ROLE_LABELS[u.role]} · {STATUS_TEXT[u.status]}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function AccountFacts({ user, bookings, zone }: { user: UserDTO; bookings?: number; zone: string }) {
  return (
    <div className="min-w-0 space-y-1.5 text-sm">
      <p className="truncate font-semibold text-ink" title={user.fullName}>
        {user.fullName}
      </p>
      <p className="break-all text-ink-muted">{user.email}</p>
      <div className="flex flex-wrap gap-1.5">
        <Badge tone="brand">{ROLE_LABELS[user.role]}</Badge>
        <Badge tone={STATUS_BADGE_TONE[user.status]}>{STATUS_TEXT[user.status]}</Badge>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        <dt className="text-ink-muted">Last sign-in</dt>
        <dd className="text-ink">{user.lastLoginAt ? formatDateTime(user.lastLoginAt, zone) : 'Never'}</dd>
        <dt className="text-ink-muted">Created</dt>
        <dd className="text-ink">{user.createdAt ? formatDateTime(user.createdAt, zone) : '—'}</dd>
        <dt className="text-ink-muted">Bookings</dt>
        <dd className="text-ink tabular-nums">{bookings ?? '…'}</dd>
      </dl>
    </div>
  );
}

function PreviewBody({
  preview,
  choices,
  onChoice,
}: {
  preview: MergePreviewDTO;
  choices: ProfileChoices;
  onChoice: (field: ProfileMergeField, value: ProfileChoice) => void;
}) {
  const { zone } = useDisplayZone();
  const differing = preview.profile.fields.filter((f) => f.differs);
  return (
    <div className="space-y-4">
      {preview.blockers.length > 0 && (
        <Alert tone="error" title="These accounts can't be merged yet">
          <ul className="list-disc space-y-1 pl-4">
            {preview.blockers.map((b) => (
              <li key={b.code}>{b.message}</li>
            ))}
          </ul>
        </Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {(['keep', 'remove'] as const).map((side) => {
          const s = preview[side];
          return (
            <section
              key={side}
              aria-label={side === 'keep' ? 'Account to keep' : 'Duplicate to remove'}
              className={cn(
                'min-w-0 space-y-2 rounded-xl border p-3',
                side === 'keep'
                  ? 'border-emerald-300 bg-emerald-50/40 dark:border-emerald-800 dark:bg-emerald-950/20'
                  : 'border-red-300 bg-red-50/40 dark:border-red-800 dark:bg-red-950/20',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">
                  {side === 'keep' ? 'Stays, receives everything' : 'Suspended after the merge'}
                </span>
                <ToneLabel tone={side} />
              </div>
              <AccountFacts user={s.user} bookings={s.bookingsTotal} zone={zone} />
              <p className="text-xs text-ink-muted">
                {s.upcomingBookings} upcoming · {s.hasProfile ? 'has a profile' : 'no profile'}
                {s.aliases.length > 0 && ` · also signs in with ${s.aliases.join(', ')}`}
              </p>
            </section>
          );
        })}
      </div>

      <section aria-labelledby="merge-moves" className="space-y-2">
        <h3 id="merge-moves" className="text-sm font-semibold text-ink">
          What moves to the kept account
        </h3>
        {preview.moves.length === 0 ? (
          <p className="text-sm text-ink-muted">Nothing to move: the duplicate has no bookings or other records.</p>
        ) : (
          <ul className="grid gap-1 text-sm sm:grid-cols-2">
            {preview.moves.map((m) => (
              <li key={m.key} className="flex justify-between gap-3 rounded-md bg-surface-muted px-3 py-1.5">
                <span className="text-ink-muted">{m.label}</span>
                <span className="font-medium tabular-nums text-ink">{m.count}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {preview.conflicts.length > 0 && (
        <section aria-labelledby="merge-conflicts" className="space-y-2">
          <h3 id="merge-conflicts" className="text-sm font-semibold text-ink">
            Clashes and how they are resolved
          </h3>
          <ul className="space-y-2">
            {preview.conflicts.map((c, i) => (
              <li key={`${c.kind}-${c.entityId ?? i}`} className="rounded-md border border-border p-2.5 text-sm">
                <p className="text-ink">{c.message}</p>
                <p className="mt-0.5 text-ink-muted">
                  <span className="font-medium text-ink">Resolution: </span>
                  {c.resolution}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {differing.length > 0 && (
        <section aria-labelledby="merge-profile" className="space-y-2">
          <h3 id="merge-profile" className="text-sm font-semibold text-ink">
            Profile: choose which value to keep
          </h3>
          <p className="text-xs text-ink-muted">
            Pre-selected: the kept account's value, or the duplicate's when the kept one is empty. Fields that match are
            not shown.
          </p>
          <div className="space-y-2">
            {differing.map((f) => {
              const value = choices[f.field] ?? f.defaultChoice;
              return (
                <fieldset key={f.field} className="min-w-0 rounded-md border border-border p-2.5">
                  <legend className="px-1 text-xs font-semibold text-ink">{f.label}</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(['keep', 'remove'] as const).map((side) => (
                      <label
                        key={side}
                        className={cn(
                          'flex min-w-0 cursor-pointer items-start gap-2 rounded-md border p-2 text-sm',
                          value === side ? 'border-brand-500 bg-brand-50/60 dark:bg-brand-950/40' : 'border-border',
                        )}
                      >
                        <input
                          type="radio"
                          name={`profile-${f.field}`}
                          value={side}
                          checked={value === side}
                          onChange={() => onChoice(f.field, side)}
                          className="mt-0.5"
                        />
                        <span className="min-w-0">
                          <span className="block text-xs text-ink-muted">
                            {side === 'keep' ? 'Kept account' : 'Duplicate'}
                          </span>
                          <span className="block break-words text-ink">
                            {(side === 'keep' ? f.keepValue : f.removeValue) || (
                              <em className="text-ink-muted">empty</em>
                            )}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              );
            })}
          </div>
        </section>
      )}

      {preview.warnings.length > 0 && (
        <Alert tone="warning">
          <ul className="list-disc space-y-1 pl-4">
            {preview.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Alert>
      )}

      {preview.canMerge && (
        <p className="text-sm text-ink-muted">
          After the merge, the person signs in with{' '}
          <span className="break-all font-medium text-ink">{preview.signInEmailsAfter.join(' or ')}</span>.
        </p>
      )}
    </div>
  );
}
