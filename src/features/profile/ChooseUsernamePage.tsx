import { useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { SiteFooter } from '@/components/layout/SiteFooter';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { useAuth } from '@/features/auth/AuthContext';
import { getHomeRouteForRole } from '@/lib/rbac';
import { UsernameForm } from './UsernameForm';

/**
 * All a candidate sees until they choose a username (docs/USERNAMES.md). ProtectedRoute shows it in
 * place of every signed-in page.
 */
export function ChooseUsernamePage() {
  const { updateLocalUser, logout } = useAuth();
  const navigate = useNavigate();

  return (
    <>
      <main className="mx-auto max-w-md space-y-4 px-4 py-12">
        <Card className="space-y-4">
          <div>
            <h1 className="text-xl font-semibold text-ink">Choose your username</h1>
            <p className="mt-1 text-sm text-ink-muted">
              Other candidates see this instead of your name, for example on a slot you book. You need one before you
              can book. After this, you can change it once every 30 days.
            </p>
          </div>
          <UsernameForm
            current=""
            submitLabel="Save username"
            onSaved={(user) => {
              navigate(getHomeRouteForRole(user.role), { replace: true });
              updateLocalUser(user);
            }}
          />
        </Card>
        <Button variant="ghost" onClick={() => void logout()} leftIcon={<LogOut aria-hidden="true" />}>
          Sign out
        </Button>
      </main>
      <SiteFooter />
    </>
  );
}
