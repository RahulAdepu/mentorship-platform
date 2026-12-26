import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import type { AuditQuery } from '@/services/contract';
import { unwrap } from './helpers';

/**
 * One filtered page of the audit log. Keyed under ['audit-log'], so every user change that
 * invalidates the audit preview (useUsers.ts) refreshes it too; the previous page stays on screen
 * while the next one loads.
 */
export function useAuditSearch(token: string | null, query: AuditQuery) {
  return useQuery({
    queryKey: ['audit-log', 'search', query],
    queryFn: () => apiClient.searchAudit(token!, query).then(unwrap),
    enabled: !!token,
    placeholderData: keepPreviousData,
  });
}
