import { lazy, type ComponentType } from 'react';

/**
 * Every page is its own chunk, downloaded the first time it is visited, so signing in does not
 * download every portal. Code several pages share (components, hooks) lands in common chunks that
 * Vite splits out automatically.
 */
function page<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] })));
}

export const pages = {
  LoginPage: page(() => import('@/features/auth/LoginPage'), 'LoginPage'),
  AdminDashboardPage: page(() => import('@/features/admin/AdminDashboardPage'), 'AdminDashboardPage'),
  BookingsPage: page(() => import('@/features/admin/BookingsPage'), 'BookingsPage'),
  SettingsPage: page(() => import('@/features/admin/SettingsPage'), 'SettingsPage'),
  UsersPage: page(() => import('@/features/admin/UsersPage'), 'UsersPage'),
  AccessRequestsPage: page(() => import('@/features/admin/AccessRequestsPage'), 'AccessRequestsPage'),
  ScheduleManagerPage: page(() => import('@/features/booking/ScheduleManagerPage'), 'ScheduleManagerPage'),
  CandidateBookingPage: page(() => import('@/features/booking/CandidateBookingPage'), 'CandidateBookingPage'),
  CandidateDashboardPage: page(() => import('@/features/candidate/CandidateDashboardPage'), 'CandidateDashboardPage'),
  CandidateHistoryPage: page(() => import('@/features/candidate/CandidateHistoryPage'), 'CandidateHistoryPage'),
  EvaluationsPage: page(() => import('@/features/interviewer/EvaluationsPage'), 'EvaluationsPage'),
  InterviewerSchedulePage: page(
    () => import('@/features/interviewer/InterviewerSchedulePage'),
    'InterviewerSchedulePage',
  ),
  OpsPage: page(() => import('@/features/ops/OpsPage'), 'OpsPage'),
  MyProfilePage: page(() => import('@/features/profile/MyProfilePage'), 'MyProfilePage'),
  ReportsPage: page(() => import('@/features/reports/ReportsPage'), 'ReportsPage'),
};
