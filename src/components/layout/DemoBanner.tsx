import { FlaskConical } from 'lucide-react';
import { isLocalDevAdapter } from '@/services/apiClient';

export function DemoBanner() {
  if (!isLocalDevAdapter) return null;

  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/70 dark:text-amber-200"
    >
      <FlaskConical className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>
        <strong>Local Dev Adapter Active:</strong> Data is in-memory only. Gmail OTP, Calendar sync,
        and Google Sheets storage are simulated until connected to your GAS deployment.
      </span>
    </div>
  );
}
