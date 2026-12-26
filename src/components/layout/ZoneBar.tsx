import { Globe2 } from 'lucide-react';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { cn } from '@/lib/utils';

/** "Times in Eastern Time (Toronto)" plus a compact "Show IST" switch (hidden for viewers in India). */
export function ZoneBar({ className }: { className?: string }) {
  const { label, showIst, canToggle, setShowIst } = useDisplayZone();
  return (
    <div className={cn('flex items-center justify-between gap-3 text-xs text-ink-muted', className)}>
      <p className="flex min-w-0 items-center gap-1.5" data-testid="zone-label">
        <Globe2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate">Times in {label}</span>
      </p>
      {canToggle && (
        // The whole control is the switch (one tap target). Its name avoids the word "Show" so it never
        // collides with page fields labelled "Show".
        <button
          type="button"
          role="switch"
          aria-checked={showIst}
          aria-label="Display times in IST"
          onClick={() => setShowIst(!showIst)}
          className="flex min-h-[32px] shrink-0 items-center gap-2 rounded-md px-1 font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span aria-hidden="true">Show IST</span>
          <span
            aria-hidden="true"
            className={cn(
              'relative inline-flex h-5 w-9 items-center rounded-full transition-colors',
              showIst ? 'bg-brand-600' : 'bg-surface-muted ring-1 ring-inset ring-border',
            )}
          >
            <span
              className={cn(
                'inline-block h-4 w-4 rounded-full bg-white shadow transition-transform',
                showIst ? 'translate-x-[18px]' : 'translate-x-0.5',
              )}
            />
          </span>
        </button>
      )}
    </div>
  );
}
