import { GasApiAdapter } from '@/services/adapters/gasAdapter';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import type { ApiAdapter } from '@/services/contract';

function createApiClient(): ApiAdapter {
  const mode = import.meta.env.VITE_API_MODE === 'gas' ? 'gas' : 'local';
  if (mode === 'gas') {
    return new GasApiAdapter(String(import.meta.env.VITE_GAS_WEB_APP_URL ?? ''));
  }
  return new LocalDevAdapter();
}

export const apiClient: ApiAdapter = createApiClient();
export const isLocalDevAdapter = apiClient.mode === 'local';
