import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/Card';

export function Stat({
  label,
  value,
  note,
  className,
}: {
  label: string;
  value: string | number;
  note?: string;
  className?: string;
}) {
  return (
    <Card className={cn('border-0 bg-surface-muted p-5', className)}>
      <p className="text-sm text-ink-muted">{label}</p>
      <p className="mt-2 text-4xl font-semibold tracking-tight text-ink">{value}</p>
      {note && <p className="mt-1 text-xs text-ink-muted">{note}</p>}
    </Card>
  );
}
