/**
 * Weekly database backups (docs/BACKUPS.md): the shapes the API returns to the Tech Ops "Backups"
 * tab, shared by the Worker (api/src/routes/backups.ts) and the frontend.
 */

/** How many complete backups are kept; older ones are deleted after a new backup succeeds. */
export const BACKUP_RETENTION_COUNT = 12;

/** A manual "Run backup now" is refused this soon after the previous run started. */
export const BACKUP_MANUAL_COOLDOWN_MINUTES = 10;

/** Human-readable schedule, shown in the UI and docs (scheduled.ts: Sundays, first tick from 04:00 UTC). */
export const BACKUP_SCHEDULE_TEXT = 'Every Sunday at 04:00 UTC (09:30 IST)';

export type BackupTrigger = 'scheduled' | 'manual';

/** One backup folder in R2. COMPLETE has a manifest; INCOMPLETE is a run in progress or one that failed. */
export interface BackupSummaryDTO {
  id: string;
  status: 'COMPLETE' | 'INCOMPLETE';
  startedAt: string | null;
  finishedAt: string | null;
  trigger: BackupTrigger | null;
  /** Bytes stored in R2 (compressed, and encrypted when encryption is on). Null when unknown. */
  sizeBytes: number | null;
  files: number | null;
  totalRows: number | null;
  tables: Array<{ name: string; rows: number }>;
  encrypted: boolean;
  /** Last migration applied when the backup was taken. */
  schemaVersion: string | null;
}

/** The current or most recent run, from system_settings. */
export interface BackupRunDTO {
  id: string;
  status: 'RUNNING' | 'DONE' | 'FAILED';
  trigger: BackupTrigger;
  startedAt: string;
  finishedAt: string | null;
  startedByName: string | null;
  tablesDone: number;
  tablesTotal: number;
  rows: number;
  /** Last error (FAILED, or a RUNNING run that will retry). */
  error: string | null;
}

export interface BackupListDTO {
  /** False when the Worker has no R2 bucket bound as BACKUPS. */
  configured: boolean;
  environment: string;
  schedule: string;
  retentionCount: number;
  /** Application-level encryption key set (BACKUP_ENCRYPTION_KEY). */
  encryption: boolean;
  current: BackupRunDTO | null;
  backups: BackupSummaryDTO[];
}

export interface BackupStartDTO {
  id: string;
  status: BackupRunDTO['status'];
  /** True when the whole backup finished in this request (small databases); otherwise the cron finishes it. */
  finished: boolean;
}
