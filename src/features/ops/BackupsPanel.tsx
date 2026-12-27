import { useState } from 'react';
import { DatabaseBackup, Lock, PlayCircle } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/feedback/States';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { ConfirmButton } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { useBackups, useRunBackup } from '@/hooks/useBackups';
import { formatDateTime } from '@/lib/datetime';
import { getErrorMessage } from '@/lib/errorMessages';
import { plural } from '@/lib/plural';
import type { BackupRunDTO, BackupSummaryDTO } from '@/services/contract';

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'Size unknown';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const rows = (n: number) => plural(n, 'row').replace(/^\d+/, n.toLocaleString('en-US'));

function RunStatus({ run, zone }: { run: BackupRunDTO; zone: string }) {
  if (run.status === 'RUNNING') {
    return (
      <Alert tone="info" title="Backup in progress">
        Started {formatDateTime(run.startedAt, zone)}
        {run.startedByName ? ` by ${run.startedByName}` : ' (scheduled)'}: {run.tablesDone} of {run.tablesTotal} tables,{' '}
        {rows(run.rows)} so far. It continues on its own every 5 minutes.
        {run.error && <span className="mt-1 block">Last attempt failed and will be retried: {run.error}</span>}
      </Alert>
    );
  }
  if (run.status === 'FAILED') {
    return (
      <Alert tone="error" title="The last backup failed">
        {formatDateTime(run.startedAt, zone)}: {run.error ?? 'Unknown error.'} Founders were emailed. Older backups were
        kept.
      </Alert>
    );
  }
  return null;
}

function BackupCard({ backup, zone }: { backup: BackupSummaryDTO; zone: string }) {
  const complete = backup.status === 'COMPLETE';
  return (
    <Card className="space-y-2 p-4 text-sm" data-testid="backup-row">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-ink">
            {backup.startedAt ? formatDateTime(backup.startedAt, zone) : backup.id}
          </span>
          <Badge tone={complete ? 'success' : 'warning'}>{complete ? 'Complete' : 'Incomplete'}</Badge>
          {backup.trigger && <Badge tone="neutral">{backup.trigger === 'manual' ? 'Manual' : 'Weekly'}</Badge>}
          {backup.encrypted && (
            <Badge tone="brand">
              <Lock className="mr-1 h-3 w-3" aria-hidden="true" />
              Encrypted
            </Badge>
          )}
        </div>
        <span className="font-mono text-xs text-ink-muted">{backup.id}</span>
      </div>
      {complete ? (
        <p className="text-ink-muted">
          {rows(backup.totalRows ?? 0)} · {plural(backup.tables.length, 'table')} · {formatBytes(backup.sizeBytes)}
          {backup.schemaVersion && ` · schema ${backup.schemaVersion.replace(/\.sql$/, '')}`}
        </p>
      ) : (
        <p className="text-ink-muted">
          Still running, or stopped before it finished. Not usable for a restore; removed after the next complete
          backup.
        </p>
      )}
      {complete && backup.tables.length > 0 && (
        <details className="text-ink-muted">
          <summary className="cursor-pointer select-none text-ink">Rows per table</summary>
          <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
            {backup.tables.map((t) => (
              <li key={t.name} className="flex justify-between gap-3">
                <span className="truncate font-mono text-xs">{t.name}</span>
                <span className="tabular-nums">{t.rows.toLocaleString('en-US')}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

/**
 * Tech Ops > Backups (docs/BACKUPS.md): the weekly R2 backups of this environment's database.
 * Admins see the list; only the Founder (canRun) can start one by hand.
 */
export function BackupsPanel({ token, zone, canRun }: { token: string | null; zone: string; canRun: boolean }) {
  const query = useBackups(token);
  const runBackup = useRunBackup(token);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  if (query.isLoading) return <LoadingState label="Loading backups..." />;
  if (query.error || !query.data) {
    return <ErrorState title="Couldn't load backups" error={query.error} onRetry={() => void query.refetch()} />;
  }
  const data = query.data;
  const running = data.current?.status === 'RUNNING';

  async function start() {
    setNotice(null);
    try {
      const res = await runBackup.mutateAsync();
      setNotice({
        tone: 'success',
        text: res.finished
          ? `Backup ${res.id} finished.`
          : `Backup ${res.id} started. It finishes on its own within a few minutes.`,
      });
    } catch (e) {
      setNotice({ tone: 'error', text: getErrorMessage(e) });
    }
  }

  return (
    <div className="space-y-3">
      <Card className="space-y-3 p-4 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="flex items-center gap-2 font-semibold text-ink">
              <DatabaseBackup className="h-4 w-4" aria-hidden="true" />
              Database backups
            </h2>
            <p className="text-ink-muted">
              {data.schedule}. Keeps the last {data.retentionCount}. Stored privately in Cloudflare R2
              {data.encryption ? ', encrypted with the backup key' : ' (encrypted at rest by R2)'}.
            </p>
          </div>
          {canRun && data.configured && (
            <ConfirmButton
              tone="primary"
              disabled={running || runBackup.isPending}
              leftIcon={<PlayCircle className="h-4 w-4" aria-hidden="true" />}
              title="Back up the database now?"
              description={`Copies every table of the ${data.environment} database to the backup bucket. It counts toward the ${data.retentionCount} kept backups, so the oldest may be removed. You can do this once every 10 minutes.`}
              confirmLabel="Run backup"
              onConfirm={start}
            >
              Run backup now
            </ConfirmButton>
          )}
        </div>
        {!data.configured && (
          <Alert tone="warning" title="Backups are not configured">
            This environment ({data.environment}) has no backup bucket, so nothing is being backed up. The developer
            needs to create the R2 bucket and deploy (docs/BACKUPS.md). D1 Time Travel still covers recent mistakes.
          </Alert>
        )}
      </Card>

      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      {data.current && <RunStatus run={data.current} zone={zone} />}

      {data.configured && data.backups.length === 0 && (
        <EmptyState
          title="No backups yet"
          description={canRun ? 'The first one runs on Sunday, or start one now.' : 'The first one runs on Sunday.'}
          icon={<DatabaseBackup className="h-6 w-6" aria-hidden="true" />}
        />
      )}
      {data.backups.map((b) => (
        <BackupCard key={b.id} backup={b} zone={zone} />
      ))}
    </div>
  );
}
