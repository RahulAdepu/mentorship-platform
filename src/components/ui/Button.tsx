import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:cursor-not-allowed',
  {
    variants: {
      variant: {
        primary: 'bg-brand-600 text-white shadow hover:bg-brand-700 active:bg-brand-800 disabled:bg-brand-300',
        default: 'bg-brand-600 text-white shadow hover:bg-brand-700 active:bg-brand-800 disabled:bg-brand-300',
        secondary: 'bg-surface-elevated text-ink border border-border shadow-sm hover:bg-surface-muted disabled:opacity-60',
        ghost: 'bg-transparent text-ink-muted hover:bg-surface-muted hover:text-ink disabled:opacity-50',
        danger: 'bg-red-600 text-white shadow-sm hover:bg-red-700 active:bg-red-800 disabled:bg-red-300',
        destructive: 'bg-red-600 text-white shadow-sm hover:bg-red-700 active:bg-red-800 disabled:bg-red-300',
        outline: 'border border-border bg-transparent shadow-sm hover:bg-surface-muted',
        link: 'text-brand-600 underline-offset-4 hover:underline',
      },
      size: {
        sm: 'min-h-[36px] px-3 py-1.5 text-sm',
        md: 'min-h-[44px] px-4 py-2 text-sm',
        lg: 'min-h-[48px] px-5 py-2.5 text-base',
        icon: 'h-9 w-9',
        default: 'min-h-[44px] px-4 py-2 text-sm',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  isLoading?: boolean;
  leftIcon?: React.ReactNode;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, isLoading = false, leftIcon, disabled, children, type = 'button', ...props }, ref) => {
    if (asChild) {
      return <Slot className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
    }
    return (
      <button
        type={type}
        disabled={disabled || isLoading}
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      >
        {isLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : leftIcon}
        <span>{children}</span>
      </button>
    );
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };
