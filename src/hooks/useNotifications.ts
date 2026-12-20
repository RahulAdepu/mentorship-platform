import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';

export function useNotifications(token: string | null) {
  return useQuery({
    queryKey: ['notifications'],
    queryFn: () => apiClient.listNotifications(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useRetryNotification(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (notificationId: string) => apiClient.retryNotification(token!, notificationId).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

export function useProcessNotifications(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.processNotifications(token!).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}
