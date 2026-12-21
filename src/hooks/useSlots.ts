import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type { GenerateSaturdaySlotsPayload, UpdateSlotPayload } from '@/services/contract';

export function useSlots(token: string | null, dateIst?: string) {
  return useQuery({
    queryKey: ['slots', dateIst],
    queryFn: () => apiClient.listSlots(token!, dateIst).then(unwrap),
    enabled: !!token,
  });
}

export function useGenerateSlots(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: GenerateSaturdaySlotsPayload) =>
      apiClient.generateSaturdaySlots(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['slots'] }),
  });
}

export function useUpdateSlot(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateSlotPayload) => apiClient.updateSlot(token!, payload).then(unwrap),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['slots'] }),
  });
}
