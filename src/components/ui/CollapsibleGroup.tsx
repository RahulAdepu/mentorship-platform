import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

interface CollapsibleGroupProps {
  /** Group title, e.g. the date "Sat, Jan 2". Rendered as an <h2> that wraps the toggle button. */
  title: string;
  /** Short count text shown beside the title, e.g. "3 bookings". */
  countLabel?: string;
  /** Whether the group starts open. Local state only, nothing is persisted. */
  defaultOpen?: boolean;
  /** The group's rows. */
  children: ReactNode;
  className?: string;
}

/**
 * A titled section that opens and closes (an accordion with one item).
 *
 * Accessibility: the header is a real <button> with aria-expanded and aria-controls pointing at the
 * panel's id. A closed panel stays in the DOM (so it can animate) but is `inert` and `invisible`,
 * so it cannot be focused or read while closed.
 *
 * Motion: the panel's height animates through grid rows (0fr -> 1fr), CSS only. The global
 * prefers-reduced-motion rule in src/styles/index.css cuts the transition for people who ask for it.
 *
 * Remount with a new `key` to reset the open state (e.g. when a filter changes).
 */
export function CollapsibleGroup({
  title,
  countLabel,
  defaultOpen = true,
  children,
  className,
}: CollapsibleGroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  // React 18 has no `inert` prop, so set the DOM property directly.
  useEffect(() => {
    if (panelRef.current) panelRef.current.inert = !open;
  }, [open]);

  return (
    <section aria-label={title} className={cn('space-y-2', className)}>
      <h2 className="text-sm font-semibold text-ink">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
          className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl px-1 text-left transition-colors duration-150 hover:text-ink-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0">
            {title}
            {countLabel && <span className="ml-2 font-normal text-ink-muted">{countLabel}</span>}
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn('h-4 w-4 shrink-0 text-ink-muted transition-transform duration-200', open && 'rotate-180')}
          />
        </button>
      </h2>
      <div
        id={panelId}
        ref={panelRef}
        className={cn(
          'grid transition-[grid-template-rows,opacity,visibility] duration-200 ease-out',
          open ? 'visible grid-rows-[1fr] opacity-100' : 'invisible grid-rows-[0fr] opacity-0',
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-3">{children}</div>
        </div>
      </div>
    </section>
  );
}
