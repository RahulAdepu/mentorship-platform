import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/features/auth/AuthContext';
import { useSetUsername, useUsernameSuggestions } from '@/hooks/useProfile';
import { getErrorMessage } from '@/lib/errorMessages';
import type { UserDTO } from '@/types/domain';
import { USERNAME_MAX_LENGTH, USERNAME_RULES_TEXT, validateUsername } from '../../../shared/username';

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
  const ideas = useUsernameSuggestions(token, !disabled);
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
        // A longer name someone already holds (from before the 15 limit) must still fit.
        maxLength={Math.max(USERNAME_MAX_LENGTH, current.length)}
        disabled={disabled}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
      />
      {!disabled && ideas.data && ideas.data.suggestions.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p id="username-ideas" className="text-xs font-medium text-ink-muted">
              Ideas: tap one to use it, or type your own
            </p>
            <Button variant="ghost" size="sm" isLoading={ideas.isFetching} onClick={() => void ideas.refetch()}>
              More ideas
            </Button>
          </div>
          <div role="group" aria-labelledby="username-ideas" className="flex flex-wrap gap-2">
            {ideas.data.suggestions.map((idea) => {
              const active = value.trim() === idea;
              return (
                <button
                  key={idea}
                  type="button"
                  aria-pressed={active}
                  aria-label={`Use @${idea}`}
                  onClick={() => {
                    setValue(idea);
                    setError(null);
                  }}
                  className={`inline-flex min-h-[36px] items-center rounded-full border px-3 text-sm font-medium transition-colors ${
                    active
                      ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
                      : 'border-transparent bg-surface-muted text-ink-muted hover:text-ink'
                  }`}
                >
                  @{idea}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <Button type="submit" disabled={disabled} isLoading={save.isPending}>
        {submitLabel}
      </Button>
    </form>
  );
}
