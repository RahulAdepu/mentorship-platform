import { D1ApiAdapter } from '@/services/adapters/d1Adapter';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import type { ApiAdapter } from '@/services/contract';

function createApiClient(): ApiAdapter {
  if (import.meta.env.VITE_API_MODE === 'd1') {
    // The adapter ignores anything that is not an absolute http(s) URL (e.g. a literal "unset").
    return new D1ApiAdapter(import.meta.env.VITE_API_URL);
  }
  return new LocalDevAdapter();
}

export const apiClient: ApiAdapter = createApiClient();
export const isLocalDevAdapter = apiClient.mode === 'local';
