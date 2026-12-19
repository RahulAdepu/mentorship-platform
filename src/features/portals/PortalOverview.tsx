import { useState, type FormEvent } from 'react';
import { CheckCircle2, Clock, ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/features/auth/AuthContext';
import { hasPermission, ROLE_LABELS } from '@/lib/rbac';
import { CANONICAL_TIMEZONE, detectUserTimezone } from '@/lib/timezone';
import { apiClient } from '@/services/apiClient';
import type { Permission } from '@/types/domain';

const KEY_PERMISSIONS: Array<{ key: Permission; label: string }> = [
  { key: 'ownership.manage', label: 'Primary ownership transfer' },
  { key: 'users.manage', label: 'User & role management' },
  { key: 'slots.manage', label: 'Slot & capacity control' },
  { key: 'bookings.book_self', label: 'Self-service Saturday booking' },
  { key: 'evaluations.submit', label: 'Interview scorecard submission' },
  { key: 'evaluations.publish', label: 'Publish candidate feedback' },
  { key: 'ops.cr_manage', label: 'Change Request lifecycle' },
  { key: 'reports.export', label: 'Reports & CSV export' },
  { key: 'audit.view', label: 'Audit log access' },
];

export function PortalHome({
  title,
  subtitle,
  nextPhase,
  plannedModules,
}: {
  title: string;
  subtitle: string;
  nextPhase: string;
  plannedModules: string[];
}) {
  const { user } = useAuth();
  if (!user) return null;

  const detectedTz = detectUserTimezone();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-ink">{title}</h1>
          <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>
        </div>
        <Badge tone="brand">{ROLE_LABELS[user.role]} Portal</Badge>
      </div>

      <Alert tone="info" title="Phase 1 Foundation Active">
        Authentication, responsive navigation, design system, and role-gated routing are ready.
        Full domain workflows will be enabled sequentially starting with <strong>{nextPhase}</strong>.
      </Alert>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Card>
          <CardHeader title="Session Identity" description="Verified email account" />
          <p className="text-sm font-semibold text-ink">{user.fullName}</p>
          <p className="mt-0.5 truncate text-sm text-ink-muted">{user.email}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Badge tone="success">
              <CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" />
              Verified
            </Badge>
            <Badge tone="neutral">{ROLE_LABELS[user.role]}</Badge>
          </div>
        </Card>

        <Card>
          <CardHeader title="Timezone Context" description="Canonical + detected local" />
          <div className="space-y-1.5 text-sm">
            <p className="flex items-center gap-2 text-ink">
              <Clock className="h-4 w-4 text-brand-600" aria-hidden="true" />
              <span>Canonical: {CANONICAL_TIMEZONE} (IST)</span>
            </p>
            <p className="text-ink-muted">Detected browser TZ: {detectedTz}</p>
          </div>
        </Card>

        <Card className="sm:col-span-2 lg:col-span-1">
          <CardHeader title="Scheduling Window" description="Default policy" />
          <p className="text-sm font-medium text-ink">Saturdays · 9:00 AM – 8:00 PM IST</p>
          <p className="mt-1 text-xs text-ink-muted">
            45/60-min configurable slots with mandatory buffer time. Activated in Phase 4.
          </p>
        </Card>
      </div>

      <EmptyState
        title={`${nextPhase} modules queued`}
        description={`Upcoming features for this portal: ${plannedModules.join(' · ')}.`}
      />
    </div>
  );
}

export function SecurityOverviewPage() {
  const { user, token, updateLocalUser } = useAuth();
  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [timezone, setTimezone] = useState(user?.timezone ?? CANONICAL_TIMEZONE);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!user) return null;

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    if (!token) return;
    setError(null);
    setSuccess(null);
    setSaving(true);
    const res = await apiClient.updateSelfProfile(token, { fullName, timezone });
    setSaving(false);
    if (!res.ok) {
      setError(res.error.message);
      return;
    }
    updateLocalUser(res.data);
    setSuccess('Profile updated. Role and account status remain protected server-side.');
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">Security &amp; RBAC Overview</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Client-side permissions mirror the server policy for UX only. Authoritative enforcement
          runs server-side on every endpoint.
        </p>
      </div>

      <Card>
        <CardHeader
          title="My Profile"
          description="Only display name and preferred timezone are editable. Roles, status, and verification flags cannot be modified here."
        />
        <form onSubmit={handleSaveProfile} className="space-y-4">
          {error && <Alert tone="error">{error}</Alert>}
          {success && <Alert tone="success">{success}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Full name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
            />
            <Input
              label="Preferred timezone (IANA)"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              placeholder="Asia/Kolkata"
              required
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" isLoading={saving}>
              Save profile
            </Button>
          </div>
        </form>
      </Card>

      <Card>
        <CardHeader
          title={`Effective Permissions — ${ROLE_LABELS[user.role]}`}
          description="Defined in docs/RBAC_MATRIX.md"
          action={<ShieldCheck className="h-5 w-5 text-brand-600" aria-hidden="true" />}
        />
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {KEY_PERMISSIONS.map((perm) => {
            const allowed = hasPermission(user.role, perm.key);
            return (
              <div
                key={perm.key}
                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2.5 text-sm"
              >
                <span className="truncate text-ink">{perm.label}</span>
                <Badge tone={allowed ? 'success' : 'neutral'}>{allowed ? 'Allowed' : 'Denied'}</Badge>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

export function UpcomingModulePage({
  title,
  phase,
  description,
}: {
  title: string;
  phase: string;
  description: string;
}) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl font-bold tracking-tight text-ink">{title}</h1>
        <Badge tone="neutral">{phase}</Badge>
      </div>
      <EmptyState title={`Scheduled for ${phase}`} description={description} />
    </div>
  );
}
