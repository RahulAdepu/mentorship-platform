import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type {
  CreateChangeRequestPayload,
  UpdateChangeRequestPayload,
  CreateDemoPayload,
  UpdateDemoPayload,
} from '@/services/contract';

export function useChangeRequests(token: string | null) {
  return useQuery({
    queryKey: ['change-requests'],
    queryFn: () => apiClient.listChangeRequests(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useCreateChangeRequest(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateChangeRequestPayload) => apiClient.createChangeRequest(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['change-requests'] }),
  });
}

export function useUpdateChangeRequest(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateChangeRequestPayload) => apiClient.updateChangeRequest(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['change-requests'] }),
  });
}

export function useDemos(token: string | null) {
  return useQuery({
    queryKey: ['demos'],
    queryFn: () => apiClient.listDemos(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useCreateDemo(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateDemoPayload) => apiClient.createDemo(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['demos'] }),
  });
}

export function useUpdateDemo(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateDemoPayload) => apiClient.updateDemo(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['demos'] }),
  });
}
