import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type {
  MarkAttendancePayload,
  SaveEvaluationPayload,
  PublishEvaluationPayload,
} from '@/services/contract';

export function useAssignedBookings(token: string | null) {
  return useQuery({
    queryKey: ['evaluations', 'assigned'],
    queryFn: () => apiClient.listAssignedBookings(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useEvaluations(token: string | null) {
  return useQuery({
    queryKey: ['evaluations'],
    queryFn: () => apiClient.listEvaluations(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useMarkAttendance(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: MarkAttendancePayload) => apiClient.markAttendance(token!, payload).then(unwrap),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['evaluations'] });
      qc.invalidateQueries({ queryKey: ['bookings'] });
    },
  });
}

export function useSaveEvaluation(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: SaveEvaluationPayload) => apiClient.saveEvaluation(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['evaluations'] }),
  });
}

export function usePublishEvaluation(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: PublishEvaluationPayload) => apiClient.publishEvaluation(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['evaluations'] }),
  });
}
