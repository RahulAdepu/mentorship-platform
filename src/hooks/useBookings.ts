import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type {
  CreateBookingPayload,
  CancelBookingPayload,
  RescheduleBookingPayload,
  JoinWaitlistPayload,
  CreateSwitchRequestPayload,
  RespondSwapPayload,
} from '@/services/contract';

export function useMyBookings(token: string | null) {
  return useQuery({
    queryKey: ['bookings', 'mine'],
    queryFn: () => apiClient.listMyBookings(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useAllBookings(token: string | null, dateIst?: string) {
  return useQuery({
    queryKey: ['bookings', 'all', dateIst],
    queryFn: () => apiClient.listAllBookings(token!, dateIst).then(unwrap),
    enabled: !!token,
  });
}

export function useMyResults(token: string | null) {
  return useQuery({
    queryKey: ['bookings', 'results'],
    queryFn: () => apiClient.listMyPublishedResults(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useMyWaitlists(token: string | null) {
  return useQuery({
    queryKey: ['waitlists', 'mine'],
    queryFn: () => apiClient.listMyWaitlists(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useMySwitchRequests(token: string | null) {
  return useQuery({
    queryKey: ['switch-requests', 'mine'],
    queryFn: () => apiClient.listMySwitchRequests(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useIncomingSwapRequests(token: string | null) {
  return useQuery({
    queryKey: ['switch-requests', 'incoming'],
    queryFn: () => apiClient.listIncomingSwapRequests(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useCreateBooking(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateBookingPayload) => apiClient.createBooking(token!, payload).then(unwrap),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['slots'] });
    },
  });
}

export function useCancelBooking(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CancelBookingPayload) => apiClient.cancelBooking(token!, payload).then(unwrap),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['slots'] });
      // A cancelled or moved booking closes the requests that involve it (mine and incoming).
      qc.invalidateQueries({ queryKey: ['switch-requests'] });
    },
  });
}

export function useRescheduleBooking(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: RescheduleBookingPayload) => apiClient.rescheduleBooking(token!, payload).then(unwrap),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['slots'] });
      // A cancelled or moved booking closes the requests that involve it (mine and incoming).
      qc.invalidateQueries({ queryKey: ['switch-requests'] });
    },
  });
}

export function useJoinWaitlist(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: JoinWaitlistPayload) => apiClient.joinWaitlist(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['waitlists'] }),
  });
}

export function useLeaveWaitlist(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (waitlistId: string) => apiClient.leaveWaitlist(token!, waitlistId).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['waitlists'] }),
  });
}

export function useCreateSwitchRequest(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateSwitchRequestPayload) => apiClient.createSwitchRequest(token!, payload).then(unwrap),
    onSettled: () => qc.invalidateQueries({ queryKey: ['switch-requests'] }),
  });
}

export function useCancelSwitchRequest(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => apiClient.cancelSwitchRequest(token!, requestId).then(unwrap),
    onSettled: () => qc.invalidateQueries({ queryKey: ['switch-requests'] }),
  });
}

export function useRespondToSwap(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: RespondSwapPayload) => apiClient.respondToSwapRequest(token!, payload).then(unwrap),
    onSettled: () => {
      // Refetch after a refusal too ("already answered", window closed), so no stale card keeps a live button.
      // An accepted swap moves both bookings; 'switch-requests' covers both my requests and incoming ones.
      qc.invalidateQueries({ queryKey: ['slots'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
      qc.invalidateQueries({ queryKey: ['switch-requests'] });
    },
  });
}
