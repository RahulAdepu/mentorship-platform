import { ShieldCheck } from 'lucide-react';
import { AuditLogPanel } from '@/features/ops/AuditLogPanel';
import { useUsers } from '@/hooks/useUsers';
import { IDENTITY_AUDIT_SCOPE } from './userUi';

/** The Users page "Identity audit" tab: the shared audit panel narrowed to identity events. */
export function IdentityAuditTab({ token, zone }: { token: string | null; zone: string }) {
  const { data: people = [] } = useUsers(token);
  const names = new Map(people.map((u) => [u.id, u.fullName]));
  return (
    <section aria-labelledby="identity-audit-heading" className="space-y-4">
      <div className="flex items-start gap-3">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-brand-600 dark:text-brand-300" aria-hidden="true" />
        <div className="min-w-0">
          <h2 id="identity-audit-heading" className="text-base font-semibold text-ink">
            Identity audit
          </h2>
          <p className="mt-0.5 text-sm text-ink-muted">
            Sign-ins, invites, role, status and email changes, merges, ownership, profile edits and access request
            decisions, newest first.
          </p>
        </div>
      </div>
      <AuditLogPanel
        token={token}
        zone={zone}
        names={names}
        actionScope={IDENTITY_AUDIT_SCOPE}
        showRecordFilter={false}
        caption="Identity events, newest first"
      />
    </section>
  );
}
