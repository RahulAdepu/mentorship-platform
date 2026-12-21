import { Loader2, RefreshCw } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { getErrorMessage } from '@/lib/errorMessages';

export function LoadingState({ label = 'Loading...' }: { label?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[160px] flex-col items-center justify-center gap-3 text-sm text-ink-muted"
    >
      <Loader2 className="h-6 w-6 animate-spin text-brand-600" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

/**
 * A failed load. Pass the thrown `error` (API codes become friendly text) or a ready `message`,
 * and `onRetry` to offer a Retry button.
 */
export function ErrorState({
  title = 'Something went wrong',
  error,
  message,
  onRetry,
}: {
  title?: string;
  error?: unknown;
  message?: string;
  onRetry?: () => void;
}) {
  const text = message ?? getErrorMessage(error);
  return (
    <Alert tone="error" title={title}>
      <p>{text}</p>
      {onRetry && (
        <div className="mt-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={onRetry}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Retry
          </Button>
        </div>
      )}
    </Alert>
  );
}
