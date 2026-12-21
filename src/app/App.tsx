import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';
import { LoadingState } from '@/components/feedback/States';
import { AppShell } from '@/components/layout/AppShell';
import { queryClient } from '@/lib/queryClient';
import { AdminDashboardPage } from '@/features/admin/AdminDashboardPage';
import { BookingsPage } from '@/features/admin/BookingsPage';
import { SettingsPage } from '@/features/admin/SettingsPage';
import { UsersPage } from '@/features/admin/UsersPage';
import { AuthProvider, useAuth } from '@/features/auth/AuthContext';
import { LoginPage } from '@/features/auth/LoginPage';
import { ProtectedRoute } from '@/features/auth/ProtectedRoute';
import { CandidateBookingPage } from '@/features/booking/CandidateBookingPage';
import { ScheduleManagerPage } from '@/features/booking/ScheduleManagerPage';
import { CandidateDashboardPage } from '@/features/candidate/CandidateDashboardPage';
import { CandidateHistoryPage } from '@/features/candidate/CandidateHistoryPage';
import { EvaluationsPage } from '@/features/interviewer/EvaluationsPage';
import { InterviewerSchedulePage } from '@/features/interviewer/InterviewerSchedulePage';
import { OpsPage } from '@/features/ops/OpsPage';
import { SecurityOverviewPage } from '@/features/portals/SecurityOverviewPage';
import { ReportsPage } from '@/features/reports/ReportsPage';
import { getHomeRouteForRole } from '@/lib/rbac';
import type { Role } from '@/types/domain';

const ADMINS: Role[] = ['FOUNDER', 'CO_FOUNDER'];
const STAFF: Role[] = [...ADMINS, 'INTERVIEWER'];
const CANDIDATES: Role[] = [...ADMINS, 'CANDIDATE'];

const PAGES: Array<{ path: string; element: ReactNode; roles?: Role[] }> = [
  { path: '/admin', element: <AdminDashboardPage />, roles: ADMINS },
  { path: '/admin/bookings', element: <BookingsPage />, roles: ADMINS },
  { path: '/admin/schedule', element: <ScheduleManagerPage />, roles: ADMINS },
  { path: '/admin/users', element: <UsersPage />, roles: ADMINS },
  { path: '/admin/settings', element: <SettingsPage />, roles: ADMINS },
  { path: '/ops', element: <OpsPage />, roles: ADMINS },
  { path: '/reports', element: <ReportsPage />, roles: ADMINS },
  { path: '/interviewer', element: <InterviewerSchedulePage />, roles: STAFF },
  { path: '/interviewer/evaluations', element: <EvaluationsPage />, roles: STAFF },
  { path: '/candidate', element: <CandidateDashboardPage />, roles: CANDIDATES },
  { path: '/candidate/slots', element: <CandidateBookingPage />, roles: CANDIDATES },
  { path: '/candidate/history', element: <CandidateHistoryPage />, roles: CANDIDATES },
  { path: '/security', element: <SecurityOverviewPage /> },
];

function HomeRedirect() {
  const { user, isLoading, isAuthenticated } = useAuth();
  if (isLoading) return <LoadingState label="Loading platform..." />;
  if (!isAuthenticated || !user) return <Navigate to="/login" replace />;
  return <Navigate to={getHomeRouteForRole(user.role)} replace />;
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <HashRouter>
            <Routes>
              <Route path="/" element={<HomeRedirect />} />
              <Route path="/login" element={<LoginPage />} />
              {PAGES.map(({ path, element, roles }) => (
                <Route
                  key={path}
                  path={path}
                  element={
                    <ProtectedRoute allowedRoles={roles}>
                      <AppShell>{element}</AppShell>
                    </ProtectedRoute>
                  }
                />
              ))}
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </HashRouter>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
export default App;
