import { D1ApiAdapter } from '@/services/adapters/d1Adapter';
import { GasApiAdapter } from '@/services/adapters/gasAdapter';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import type { ApiAdapter } from '@/services/contract';

function createApiClient(): ApiAdapter {
  const apiMode = import.meta.env.VITE_API_MODE;
  if (apiMode === 'd1') {
    return new D1ApiAdapter(String(import.meta.env.VITE_API_URL ?? ''));
  }
  if (apiMode === 'gas') {
    return new GasApiAdapter(String(import.meta.env.VITE_GAS_WEB_APP_URL ?? ''));
  }
  return new LocalDevAdapter();
}

export const apiClient: ApiAdapter = createApiClient();
export const isLocalDevAdapter = apiClient.mode === 'local';
