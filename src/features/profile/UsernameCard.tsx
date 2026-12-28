import { Card, CardHeader } from '@/components/ui/Card';
import { useAuth } from '@/features/auth/AuthContext';
import type { UserDTO } from '@/types/domain';
import { formatHandle, usernameTooSoonMessage } from '../../../shared/username';
import { UsernameForm } from './UsernameForm';

/** A candidate's @username on My profile, changeable once every 30 days (docs/USERNAMES.md). */
export function UsernameCard({ user, onSaved }: { user: UserDTO & { username: string }; onSaved: () => void }) {
  const { updateLocalUser } = useAuth();
  const lockedUntil = user.usernameChangeableAt;

  return (
    <Card className="space-y-4">
      <CardHeader title="Username" description="Other candidates see this instead of your name." />
      <p className="text-base font-semibold text-ink">{formatHandle(user.username)}</p>
      <p className="text-sm text-ink-muted">
        {lockedUntil ? usernameTooSoonMessage(lockedUntil) : 'You can change it once every 30 days.'}
      </p>
      <UsernameForm
        current={user.username}
        submitLabel="Change username"
        disabled={Boolean(lockedUntil)}
        onSaved={(updated) => {
          updateLocalUser(updated);
          onSaved();
        }}
      />
    </Card>
  );
}
