import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors', {
  variants: {
    tone: {
      neutral: 'bg-surface-muted text-ink-muted',
      brand: 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200',
      success: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
      warning: 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
      danger: 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300',
    },
  },
  defaultVariants: { tone: 'neutral' },
});

export type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}

export { Badge, badgeVariants };
