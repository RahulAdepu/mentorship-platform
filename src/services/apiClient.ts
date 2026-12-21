import { D1ApiAdapter } from '@/services/adapters/d1Adapter';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import type { ApiAdapter } from '@/services/contract';

function createApiClient(): ApiAdapter {
  if (import.meta.env.VITE_API_MODE === 'd1') {
    return new D1ApiAdapter(String(import.meta.env.VITE_API_URL ?? ''));
  }
  return new LocalDevAdapter();
}

export const apiClient: ApiAdapter = createApiClient();
export const isLocalDevAdapter = apiClient.mode === 'local';
