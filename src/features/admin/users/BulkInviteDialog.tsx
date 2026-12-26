import { useMemo, useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select, type SelectOption } from '@/components/ui/Select';
import { Textarea } from '@/components/ui/Textarea';
import { getErrorMessage } from '@/lib/errorMessages';
import { ROLE_LABELS } from '@/lib/rbac';
import { useBulkInvite } from '@/hooks/useUsers';
import type { BulkInviteResultDTO } from '@/services/contract';
import type { Role } from '@/types/domain';
import { BULK_INVITE_MAX, parseBulkInvite } from '../../../../shared/identity';

const OUTCOME_TEXT: Record<BulkInviteResultDTO['results'][number]['outcome'], string> = {
  INVITED: 'Invited',
  RESENT: 'Invite re-sent',
  EXISTS: 'Not invited',
  INVALID: 'Not invited',
};

/**
 * Paste a list ("Name <email>", "Name, email" or spreadsheet columns), see which lines are valid
 * and why the others are not, then invite the valid ones with one role.
 */
export function BulkInviteDialog({
  open,
  token,
  roleOptions,
  onClose,
  onDone,
}: {
  open: boolean;
  token: string | null;
  roleOptions: readonly SelectOption[];
  onClose: () => void;
  onDone: (summary: string) => void;
}) {
  const [text, setText] = useState('');
  const [role, setRole] = useState<Role>('CANDIDATE');
  const [step, setStep] = useState<'edit' | 'preview'>('edit');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BulkInviteResultDTO | null>(null);
  const bulk = useBulkInvite(token);

  const lines = useMemo(() => parseBulkInvite(text), [text]);
  const valid = lines.filter((l) => !l.error);
  const invalid = lines.length - valid.length;

  function reset() {
    setText('');
    setStep('edit');
    setError(null);
    setResult(null);
    setRole('CANDIDATE');
  }

  function close() {
    reset();
    onClose();
  }

  function submit() {
    setError(null);
    bulk.mutate(
      { role, invites: valid.map((l) => ({ fullName: l.fullName, email: l.email })) },
      {
        onSuccess: (data) => {
          setResult(data);
          const parts = [`Invited ${data.invited}`];
          if (data.resent) parts.push(`re-sent ${data.resent}`);
          if (data.failed) parts.push(`${data.failed} not invited`);
          onDone(`Bulk invite: ${parts.join(', ')}.`);
        },
        onError: (err) => setError(getErrorMessage(err)),
      },
    );
  }

  return (
    <Modal
      open={open}
      title="Bulk invite"
      description={`One person per line, up to ${BULK_INVITE_MAX}: "Name <email>", "Name, email" or two spreadsheet columns.`}
      onClose={close}
    >
      {error && <Alert tone="error">{error}</Alert>}

      {result ? (
        <div className="space-y-3">
          <Alert tone={result.failed ? 'warning' : 'success'} title="Bulk invite finished">
            {result.invited} invited, {result.resent} re-sent, {result.failed} not invited.
          </Alert>
          <ul className="max-h-72 divide-y divide-border overflow-y-auto text-sm" aria-label="Invite results">
            {result.results.map((r, i) => (
              <li key={`${r.email}-${i}`} className="flex items-start gap-2 py-2">
                {r.outcome === 'INVITED' || r.outcome === 'RESENT' ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                ) : (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink" title={r.email}>
                    {r.email}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {OUTCOME_TEXT[r.outcome]}
                    {r.message ? `: ${r.message}` : ''}
                  </p>
                </div>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={reset}>
              Invite more
            </Button>
            <Button onClick={close}>Done</Button>
          </div>
        </div>
      ) : step === 'edit' ? (
        <div className="space-y-4">
          <Textarea
            label="People to invite"
            rows={8}
            maxLength={40000}
            value={text}
            placeholder={'Neha Sharma <neha@example.com>\nRavi Kumar, ravi@example.com'}
            onChange={(e) => setText(e.target.value)}
            hint={
              lines.length
                ? `${valid.length} ready, ${invalid} with problems.`
                : 'Paste from a spreadsheet or type one per line.'
            }
          />
          <Select
            label="Role for everyone"
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
            options={roleOptions}
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button disabled={!lines.length} onClick={() => setStep('preview')}>
              Preview
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-ink" aria-live="polite">
            {valid.length} of {lines.length} {lines.length === 1 ? 'line is' : 'lines are'} ready to invite as{' '}
            {ROLE_LABELS[role]}.{invalid > 0 && ' Lines with problems will be skipped.'}
          </p>
          <ul className="max-h-72 divide-y divide-border overflow-y-auto text-sm" aria-label="Invite preview">
            {lines.map((l) => (
              <li key={l.line} className="flex items-start gap-2 py-2">
                {l.error ? (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-ink" title={l.raw}>
                    <span className="text-xs text-ink-muted">Line {l.line}: </span>
                    {l.error ? l.raw : `${l.fullName} <${l.email}>`}
                  </p>
                  {l.error && <p className="text-xs font-medium text-red-600 dark:text-red-400">{l.error}</p>}
                </div>
              </li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setStep('edit')}>
              Back
            </Button>
            <Button disabled={!valid.length} isLoading={bulk.isPending} onClick={submit}>
              {`Invite ${valid.length} ${valid.length === 1 ? 'person' : 'people'}`}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
