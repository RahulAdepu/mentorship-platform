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
        <label className="flex shrink-0 cursor-pointer items-center gap-2 font-medium text-ink">
          <span>Show IST</span>
          <button
            type="button"
            role="switch"
            aria-checked={showIst}
            aria-label="Show times in IST"
            onClick={() => setShowIst(!showIst)}
            className={cn(
              'relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              showIst ? 'bg-brand-600' : 'bg-surface-muted ring-1 ring-inset ring-border',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'inline-block h-4 w-4 rounded-full bg-white shadow transition-transform',
                showIst ? 'translate-x-[18px]' : 'translate-x-0.5',
              )}
            />
          </button>
        </label>
      )}
    </div>
  );
}
