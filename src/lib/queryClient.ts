import { MutationCache, QueryClient } from '@tanstack/react-query';
import { isPermanentError } from '@/lib/errorMessages';

// Nearly every server-side change appends an audit entry, so refresh the audit trail after any mutation.
const mutationCache = new MutationCache({
  onSuccess: () => {
    void queryClient.invalidateQueries({ queryKey: ['audit-log'] });
  },
});

/**
 * Data older than STALE_TIME_MS is refetched when the tab regains focus, the network reconnects or
 * a screen mounts, so a booking another admin just made shows up without a manual refresh.
 */
export const STALE_TIME_MS = 5_000;

export const queryClient: QueryClient = new QueryClient({
  mutationCache,
  defaultOptions: {
    queries: {
      staleTime: STALE_TIME_MS,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      // Retry once for flaky networks, but not for answers that cannot change (signed out, no access...).
      retry: (failureCount, error) => !isPermanentError(error) && failureCount < 1,
    },
  },
});
