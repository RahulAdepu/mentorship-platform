import { useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { useAuth } from '@/features/auth/AuthContext';
import { hasPermission, ROLE_LABELS } from '@/lib/rbac';
import { CANONICAL_TIMEZONE } from '@/lib/timezone';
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
