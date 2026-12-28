import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type {
  ManualBookingPayload,
  AssignInterviewerPayload,
  UpdateWaitlistStatusPayload,
  ReviewSwitchRequestPayload,
} from '@/services/contract';

export function useAllWaitlists(token: string | null) {
  return useQuery({
    queryKey: ['waitlists', 'all'],
    queryFn: () => apiClient.listAllWaitlists(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useAllSwitchRequests(token: string | null) {
  return useQuery({
    queryKey: ['switch-requests', 'all'],
    queryFn: () => apiClient.listAllSwitchRequests(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useManualBooking(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ManualBookingPayload) => apiClient.createManualBooking(token!, payload).then(unwrap),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['slots'] });
    },
  });
}

export function useAssignInterviewer(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: AssignInterviewerPayload) => apiClient.assignInterviewer(token!, payload).then(unwrap),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['evaluations'] });
    },
  });
}

export function useUpdateWaitlistStatus(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateWaitlistStatusPayload) => apiClient.updateWaitlistStatus(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['waitlists'] }),
  });
}

export function useReviewSwitchRequest(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: ReviewSwitchRequestPayload) => apiClient.reviewSwitchRequest(token!, payload).then(unwrap),
    onSettled: () => {
      // Refetch after a refusal too, so a stale request or slot list does not stay on screen.
      qc.invalidateQueries({ queryKey: ['switch-requests'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['slots'] });
    },
  });
}
