import { Suspense, type ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';
import { LoadingState } from '@/components/feedback/States';
import { AppShell } from '@/components/layout/AppShell';
import { DisplayZoneProvider } from '@/components/layout/DisplayZoneProvider';
import { SiteFooter } from '@/components/layout/SiteFooter';
import { queryClient } from '@/lib/queryClient';
import { AuthProvider, useAuth } from '@/features/auth/AuthContext';
import { ProtectedRoute } from '@/features/auth/ProtectedRoute';
import { LegalRoutes } from '@/features/legal/LegalRoutes';
import { getHomeRouteForRole } from '@/lib/rbac';
import type { Role } from '@/types/domain';
import { pages } from './pages';

const ADMINS: Role[] = ['FOUNDER', 'CO_FOUNDER'];
const STAFF: Role[] = [...ADMINS, 'INTERVIEWER'];
const CANDIDATES: Role[] = [...ADMINS, 'CANDIDATE'];

const PAGES: Array<{ path: string; element: ReactNode; roles?: Role[] }> = [
  { path: '/admin', element: <pages.AdminDashboardPage />, roles: ADMINS },
  { path: '/admin/bookings', element: <pages.BookingsPage />, roles: ADMINS },
  { path: '/admin/schedule', element: <pages.ScheduleManagerPage />, roles: ADMINS },
  { path: '/admin/users', element: <pages.UsersPage />, roles: ADMINS },
  { path: '/admin/requests', element: <pages.AccessRequestsPage />, roles: ADMINS },
  { path: '/admin/settings', element: <pages.SettingsPage />, roles: ADMINS },
  { path: '/ops', element: <pages.OpsPage />, roles: ADMINS },
  { path: '/reports', element: <pages.ReportsPage />, roles: ADMINS },
  { path: '/interviewer', element: <pages.InterviewerSchedulePage />, roles: STAFF },
  { path: '/interviewer/evaluations', element: <pages.EvaluationsPage />, roles: STAFF },
  { path: '/candidate', element: <pages.CandidateDashboardPage />, roles: CANDIDATES },
  { path: '/candidate/slots', element: <pages.CandidateBookingPage />, roles: CANDIDATES },
  { path: '/candidate/history', element: <pages.CandidateHistoryPage />, roles: CANDIDATES },
  { path: '/profile', element: <pages.MyProfilePage /> },
];

/** Shown while a page's code downloads (each page is its own chunk). */
function PageFallback() {
  return <LoadingState label="Loading page..." />;
}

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
          <DisplayZoneProvider>
            <HashRouter>
              <Routes>
                <Route path="/" element={<HomeRedirect />} />
                <Route
                  path="/login"
                  element={
                    <>
                      <Suspense fallback={<PageFallback />}>
                        <pages.LoginPage />
                      </Suspense>
                      <SiteFooter />
                    </>
                  }
                />
                {/* Terms, privacy and other policies: public, no sign-in needed (src/features/legal). */}
                <Route path="/legal/*" element={<LegalRoutes />} />
                {PAGES.map(({ path, element, roles }) => (
                  <Route
                    key={path}
                    path={path}
                    element={
                      <ProtectedRoute allowedRoles={roles}>
                        {/* The shell (navigation) stays on screen while the page chunk loads. */}
                        <AppShell>
                          <Suspense fallback={<PageFallback />}>{element}</Suspense>
                        </AppShell>
                      </ProtectedRoute>
                    }
                  />
                ))}
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </HashRouter>
          </DisplayZoneProvider>
        </AuthProvider>
      </QueryClientProvider>
      <SpeedInsights />
    </ErrorBoundary>
  );
}
