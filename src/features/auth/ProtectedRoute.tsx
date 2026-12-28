import type { ReactNode } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { LoadingState } from '@/components/feedback/States';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { getHomeRouteForRole } from '@/lib/rbac';
import type { Role } from '@/types/domain';
import { useAuth } from '@/features/auth/AuthContext';
import { ChooseUsernamePage } from '@/features/profile/ChooseUsernamePage';

export function ProtectedRoute({ allowedRoles, children }: { allowedRoles?: readonly Role[]; children: ReactNode }) {
  const { user, isLoading, isAuthenticated } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  if (isLoading) {
    return <LoadingState label="Verifying session..." />;
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  // A candidate chooses a username before anything else (docs/USERNAMES.md). Staff are never asked.
  if (user.role === 'CANDIDATE' && !user.username) {
    return <ChooseUsernamePage />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    const homeRoute = getHomeRouteForRole(user.role);
    return (
      <div className="mx-auto max-w-lg py-12">
        <EmptyState
          icon={<ShieldAlert className="h-6 w-6 text-red-600" aria-hidden="true" />}
          title="Access restricted"
          description="Your role does not have permission to view this portal. All sensitive endpoints are also enforced server-side."
          action={
            <Button variant="primary" onClick={() => navigate(homeRoute, { replace: true })}>
              Go to my portal
            </Button>
          }
        />
      </div>
    );
  }

  return <>{children}</>;
}
