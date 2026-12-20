import { MutationCache, QueryClient } from '@tanstack/react-query';

// Nearly every server-side change appends an audit entry, so refresh the audit trail after any mutation.
const mutationCache = new MutationCache({
  onSuccess: () => {
    void queryClient.invalidateQueries({ queryKey: ['audit-log'] });
  },
});

export const queryClient: QueryClient = new QueryClient({
  mutationCache,
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});
