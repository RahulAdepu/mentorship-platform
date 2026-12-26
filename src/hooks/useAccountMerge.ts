import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/services/apiClient';
import type { ApiResult, MergeAccountsPayload, MergePreviewDTO } from '@/services/contract';
import { ApiError } from './helpers';

/** An API error that may carry a fresh merge preview (409 after a concurrent change). */
export class MergeApiError extends ApiError {
  readonly preview?: MergePreviewDTO;
  constructor(code: string, message: string, preview?: MergePreviewDTO) {
    super(code, message);
    this.preview = preview;
  }
}

function unwrapMerge<T>(result: ApiResult<T>): T {
  if (result.ok) return result.data;
  throw new MergeApiError(result.error.code, result.error.message, result.error.details?.preview);
}

export const mergePreviewKey = (keepId: string | null, removeId: string | null) =>
  ['users', 'merge-preview', keepId, removeId] as const;

/** What merging `removeId` into `keepId` would do (docs/ACCOUNT_MERGE.md). Always re-read, never cached long. */
export function useMergePreview(token: string | null, keepId: string | null, removeId: string | null, enabled = true) {
  return useQuery({
    queryKey: mergePreviewKey(keepId, removeId),
    queryFn: () => apiClient.previewAccountMerge(token!, keepId!, removeId!).then(unwrapMerge),
    enabled: enabled && !!token && !!keepId && !!removeId,
    staleTime: 0,
    gcTime: 0,
  });
}

export function useMergeAccounts(token: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: MergeAccountsPayload) => apiClient.mergeAccounts(token!, payload).then(unwrapMerge),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['users'] });
      void qc.invalidateQueries({ queryKey: ['audit-log'] });
    },
  });
}
