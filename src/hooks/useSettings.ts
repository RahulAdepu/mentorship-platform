import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type { PlatformSettings } from '@/types/domain';

export function useSettings(token: string | null) {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => apiClient.getSettings(token!).then(unwrap),
    enabled: !!token,
  });
}

export function useUpdateSettings(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<PlatformSettings>) => apiClient.updateSettings(token!, patch).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  });
}
