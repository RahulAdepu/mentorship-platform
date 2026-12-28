import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/features/auth/AuthContext';
import { useSetUsername } from '@/hooks/useProfile';
import { getErrorMessage } from '@/lib/errorMessages';
import type { UserDTO } from '@/types/domain';
import { USERNAME_RULES_TEXT, validateUsername } from '../../../shared/username';

/**
 * The username field and save button (docs/USERNAMES.md), used by the first-time screen and My profile.
 * The format is checked as you type; the server decides whether the name is free.
 */
export function UsernameForm({
  current,
  submitLabel,
  disabled = false,
  onSaved,
}: {
  current: string;
  submitLabel: string;
  disabled?: boolean;
  onSaved: (user: UserDTO) => void;
}) {
  const { token } = useAuth();
  const save = useSetUsername(token);
  const [value, setValue] = useState(current);
  const [error, setError] = useState<string | null>(null);
  // Nothing to complain about until the field differs from the saved name.
  const formatError = value.trim() && value !== current ? validateUsername(value, current) : null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const invalid = validateUsername(value, current);
    if (invalid) return setError(invalid);
    setError(null);
    try {
      onSaved(await save.mutateAsync(value.trim()));
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4" aria-label="Username">
      <Input
        label="Username"
        value={value}
        hint={USERNAME_RULES_TEXT}
        error={formatError ?? error ?? undefined}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={disabled}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
      />
      <Button type="submit" disabled={disabled} isLoading={save.isPending}>
        {submitLabel}
      </Button>
    </form>
  );
}
