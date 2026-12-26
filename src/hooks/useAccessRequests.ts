import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import { unwrap } from './helpers';
import type {
  AccessRequestQuery,
  ApproveAccessRequestPayload,
  BulkDecideAccessRequestsPayload,
  DenyAccessRequestPayload,
} from '@/services/contract';

/** One page of the Access requests list; the previous page stays on screen while the next loads. */
export function useAccessRequests(token: string | null, query: AccessRequestQuery) {
  return useQuery({
    queryKey: ['access-requests', 'list', query],
    queryFn: () => apiClient.listAccessRequests(token!, query).then(unwrap),
    enabled: !!token,
    placeholderData: keepPreviousData,
  });
}

/** Pending count for the nav badge and the dashboard (admins only; refreshed every minute). */
export function useAccessRequestSummary(token: string | null, enabled = true) {
  return useQuery({
    queryKey: ['access-requests', 'summary'],
    queryFn: () => apiClient.getAccessRequestSummary(token!).then(unwrap),
    enabled: !!token && enabled,
    refetchInterval: 60_000,
  });
}

/** Every decision refreshes the requests, the users lists (an approval adds a user) and the audit preview. */
function useDecision<P, R>(fn: (payload: P) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['access-requests'] });
      void qc.invalidateQueries({ queryKey: ['users'] });
      void qc.invalidateQueries({ queryKey: ['audit-log'] });
    },
  });
}

export function useApproveAccessRequest(token: string | null) {
  return useDecision((p: ApproveAccessRequestPayload) => apiClient.approveAccessRequest(token!, p).then(unwrap));
}

export function useDenyAccessRequest(token: string | null) {
  return useDecision((p: DenyAccessRequestPayload) => apiClient.denyAccessRequest(token!, p).then(unwrap));
}

export function useBulkDecideAccessRequests(token: string | null) {
  return useDecision((p: BulkDecideAccessRequestsPayload) =>
    apiClient.bulkDecideAccessRequests(token!, p).then(unwrap),
  );
}
