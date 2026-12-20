/**
 * Barrel export — import any React Query hook from one place.
 *
 *   import { useSlots, useCreateBooking } from '@/hooks/useApi';
 */

// Slots
export { useSlots, useGenerateSlots, useUpdateSlot } from './useSlots';

// Bookings (candidate & admin)
export {
  useMyBookings,
  useAllBookings,
  useMyResults,
  useMyWaitlists,
  useMySwitchRequests,
  useCreateBooking,
  useCancelBooking,
  useRescheduleBooking,
  useJoinWaitlist,
  useLeaveWaitlist,
  useCreateSwitchRequest,
  useCancelSwitchRequest,
} from './useBookings';

// Users & identity
export {
  useUsers,
  useAuditLog,
  useInviteUser,
  useUpdateUserRole,
  useUpdateUserStatus,
  useTransferOwnership,
  useUpdateProfile,
} from './useUsers';

// Evaluations (interviewer)
export {
  useAssignedBookings,
  useEvaluations,
  useMarkAttendance,
  useSaveEvaluation,
  usePublishEvaluation,
} from './useEvaluations';

// Settings
export { useSettings, useUpdateSettings } from './useSettings';

// Admin portal (waitlist / switch / manual booking / interviewer assignment)
export {
  useAllWaitlists,
  useAllSwitchRequests,
  useManualBooking,
  useAssignInterviewer,
  useUpdateWaitlistStatus,
  useReviewSwitchRequest,
} from './useAdmin';

// Notifications
export { useNotifications, useRetryNotification, useProcessNotifications } from './useNotifications';

// Technical operations
export {
  useChangeRequests,
  useCreateChangeRequest,
  useUpdateChangeRequest,
  useDemos,
  useCreateDemo,
  useUpdateDemo,
} from './useOps';

// Reports
export { useReport, useExport } from './useReports';

// Helpers
export { unwrap, ApiError } from './helpers';
