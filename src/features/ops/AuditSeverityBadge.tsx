import { Badge } from '@/components/ui/Badge';
import type { AuditEventDTO } from '@/types/domain';
import { auditSeverityOf } from '../../../shared/audit-severity';
import { SEVERITY_HELP, SEVERITY_LABEL, SEVERITY_TONE } from './auditSeverityUi';

/** The level as a text label (never colour alone), coloured red / amber / slate. */
export function AuditSeverityBadge({ entry }: { entry: Pick<AuditEventDTO, 'action' | 'severity'> }) {
  const severity = entry.severity ?? auditSeverityOf(entry.action);
  return (
    <Badge tone={SEVERITY_TONE[severity]} title={SEVERITY_HELP[severity]} className="shrink-0">
      {SEVERITY_LABEL[severity]}
    </Badge>
  );
}
