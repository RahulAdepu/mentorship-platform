import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';

const BACKUPS_KEY = ['ops', 'backups'] as const;

/** Backups list (docs/BACKUPS.md). Refreshes every 15 s while a run is in progress. */
export function useBackups(token: string | null, enabled = true) {
  return useQuery({
    queryKey: BACKUPS_KEY,
    queryFn: () => apiClient.listBackups(token!).then(unwrap),
    enabled: enabled && !!token,
    refetchInterval: (query) => (query.state.data?.current?.status === 'RUNNING' ? 15_000 : false),
  });
}

export function useRunBackup(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiClient.runBackup(token!).then(unwrap),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: BACKUPS_KEY });
      void qc.invalidateQueries({ queryKey: ['audit-log'] });
    },
  });
}
