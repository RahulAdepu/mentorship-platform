import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';
import { LoadingState } from '@/components/feedback/States';
import { AppShell } from '@/components/layout/AppShell';
import { AuthProvider, useAuth } from '@/features/auth/AuthContext';
import { LoginPage } from '@/features/auth/LoginPage';
import { ProtectedRoute } from '@/features/auth/ProtectedRoute';
import { UsersPage } from '@/features/admin/UsersPage';
import { CandidateDashboardPage } from '@/features/candidate/CandidateDashboardPage';
import { CandidateHistoryPage } from '@/features/candidate/CandidateHistoryPage';
import { CandidateBookingPage } from '@/features/booking/CandidateBookingPage';
import { ScheduleManagerPage } from '@/features/booking/ScheduleManagerPage';
import {
  PortalHome,
  SecurityOverviewPage,
  UpcomingModulePage,
} from '@/features/portals/PortalOverview';
import { getHomeRouteForRole } from '@/lib/rbac';

function HomeRedirect() {
  const { user, isLoading, isAuthenticated } = useAuth();
  if (isLoading) return <LoadingState label="Loading platform..." />;
  if (!isAuthenticated || !user) return <Navigate to="/login" replace />;
  return <Navigate to={getHomeRouteForRole(user.role)} replace />;
}

export function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Routes>
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/login" element={<LoginPage />} />

            <Route
              path="/admin"
              element={
                <ProtectedRoute allowedRoles={['FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <PortalHome
                      title="Admin & Operations Portal"
                      subtitle="Platform administration, scheduling controls, and oversight."
                      nextPhase="Phase 2 — Identity & RBAC"
                      plannedModules={[
                        'Booking stats & controls',
                        'Slot & capacity manager',
                        'User & interviewer management',
                        'Reports & CSV exports',
                      ]}
                    />
                  </AppShell>
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/schedule"
              element={
                <ProtectedRoute allowedRoles={['FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <ScheduleManagerPage />
                  </AppShell>
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/users"
              element={
                <ProtectedRoute allowedRoles={['FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <UsersPage />
                  </AppShell>
                </ProtectedRoute>
              }
            />
            <Route
              path="/admin/settings"
              element={
                <ProtectedRoute allowedRoles={['FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <UpcomingModulePage
                      title="System Settings"
                      phase="Phase 6"
                      description="Configure booking open/close status, slot durations, buffers, cutoffs, and registration mode."
                    />
                  </AppShell>
                </ProtectedRoute>
              }
            />
            <Route
              path="/ops"
              element={
                <ProtectedRoute allowedRoles={['FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <UpcomingModulePage
                      title="Technical Operations"
                      phase="Phase 8"
                      description="Change Request (CR) lifecycle, technical demos, dev/QA notes, and audit trail."
                    />
                  </AppShell>
                </ProtectedRoute>
              }
            />
            <Route
              path="/reports"
              element={
                <ProtectedRoute allowedRoles={['FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <UpcomingModulePage
                      title="Reports & Analytics"
                      phase="Phase 10"
                      description="Booking metrics, attendance, outcomes, interviewer activity, and formula-safe CSV exports."
                    />
                  </AppShell>
                </ProtectedRoute>
              }
            />

            <Route
              path="/interviewer"
              element={
                <ProtectedRoute allowedRoles={['INTERVIEWER', 'FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <PortalHome
                      title="Interviewer Portal"
                      subtitle="Your assigned Saturday mentorship interviews and evaluations."
                      nextPhase="Phase 7 — Interviewer Portal"
                      plannedModules={[
                        'Assigned schedule',
                        'Candidate brief',
                        'Attendance tracking',
                        'Structured scorecards',
                      ]}
                    />
                  </AppShell>
                </ProtectedRoute>
              }
            />
            <Route
              path="/interviewer/evaluations"
              element={
                <ProtectedRoute allowedRoles={['INTERVIEWER', 'FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <UpcomingModulePage
                      title="Evaluations & Scorecards"
                      phase="Phase 7"
                      description="Submit structured ratings, private interviewer notes, and candidate-safe feedback."
                    />
                  </AppShell>
                </ProtectedRoute>
              }
            />

            <Route
              path="/candidate"
              element={
                <ProtectedRoute allowedRoles={['CANDIDATE', 'FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <CandidateDashboardPage />
                  </AppShell>
                </ProtectedRoute>
              }
            />
            <Route
              path="/candidate/slots"
              element={
                <ProtectedRoute allowedRoles={['CANDIDATE', 'FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <CandidateBookingPage />
                  </AppShell>
                </ProtectedRoute>
              }
            />
            <Route
              path="/candidate/history"
              element={
                <ProtectedRoute allowedRoles={['CANDIDATE', 'FOUNDER', 'CO_FOUNDER']}>
                  <AppShell>
                    <CandidateHistoryPage />
                  </AppShell>
                </ProtectedRoute>
              }
            />

            <Route
              path="/security"
              element={
                <ProtectedRoute>
                  <AppShell>
                    <SecurityOverviewPage />
                  </AppShell>
                </ProtectedRoute>
              }
            />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </HashRouter>
      </AuthProvider>
    </ErrorBoundary>
  );
}
export default App;
