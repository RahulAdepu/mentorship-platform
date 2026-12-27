import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupsPanel } from '@/features/ops/BackupsPanel';
import { apiClient } from '@/services/apiClient';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import type { BackupListDTO } from '@/services/contract';

const list = (over: Partial<BackupListDTO> = {}): BackupListDTO => ({
  configured: true,
  environment: 'staging',
  schedule: 'Every Sunday at 04:00 UTC (09:30 IST)',
  retentionCount: 12,
  encryption: false,
  current: null,
  backups: [],
  ...over,
});

const ok = <T,>(data: T) => ({ ok: true as const, requestId: 'r', data });

function renderPanel(canRun = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BackupsPanel token="t" zone="Asia/Kolkata" canRun={canRun} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('BackupsPanel', () => {
  it('lists backups with size, rows, status and per-table counts', async () => {
    vi.spyOn(apiClient, 'listBackups').mockResolvedValue(
      ok(
        list({
          encryption: true,
          backups: [
            {
              id: '2026-12-27T0400Z',
              status: 'COMPLETE',
              startedAt: '2026-12-27T04:00:00.000Z',
              finishedAt: '2026-12-27T04:00:03.000Z',
              trigger: 'scheduled',
              sizeBytes: 2.5 * 1024 * 1024,
              files: 20,
              totalRows: 12345,
              tables: [
                { name: 'users', rows: 30 },
                { name: 'audit_logs', rows: 12315 },
              ],
              encrypted: true,
              schemaVersion: '0012_account_merge.sql',
            },
            {
              id: '2026-12-20T0400Z',
              status: 'INCOMPLETE',
              startedAt: '2026-12-20T04:00:00.000Z',
              finishedAt: null,
              trigger: null,
              sizeBytes: null,
              files: null,
              totalRows: null,
              tables: [],
              encrypted: false,
              schemaVersion: null,
            },
          ],
        }),
      ),
    );
    renderPanel();
    const rows = await screen.findAllByTestId('backup-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('Complete')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Weekly')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Encrypted')).toBeInTheDocument();
    expect(
      within(rows[0]!).getByText(/12,345 rows · 2 tables · 2\.5 MB · schema 0012_account_merge/),
    ).toBeInTheDocument();
    expect(within(rows[0]!).getByText('audit_logs')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Incomplete')).toBeInTheDocument();
    expect(screen.getByText(/encrypted with the backup key/)).toBeInTheDocument();
  });

  it('asks before running a backup and reports the result', async () => {
    vi.spyOn(apiClient, 'listBackups').mockResolvedValue(ok(list()));
    const run = vi
      .spyOn(apiClient, 'runBackup')
      .mockResolvedValue(ok({ id: '2026-12-28T1000Z', status: 'DONE' as const, finished: true }));
    renderPanel();
    expect(await screen.findByText('No backups yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run backup now' }));
    const dialog = await screen.findByRole('dialog', { name: 'Back up the database now?' });
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Run backup' }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Backup 2026-12-28T1000Z finished.')).toBeInTheDocument();
  });

  it('shows a server refusal (cooldown) as an error', async () => {
    vi.spyOn(apiClient, 'listBackups').mockResolvedValue(ok(list()));
    vi.spyOn(apiClient, 'runBackup').mockResolvedValue({
      ok: false,
      requestId: 'r',
      error: { code: 'RATE_LIMITED', message: 'A backup started less than 10 minutes ago. Try again later.' },
    });
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: 'Run backup now' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Run backup' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('hides the button for co-founders and while a run is in progress, and shows progress and failures', async () => {
    vi.spyOn(apiClient, 'listBackups').mockResolvedValue(
      ok(
        list({
          current: {
            id: '2026-12-27T0400Z',
            status: 'RUNNING',
            trigger: 'scheduled',
            startedAt: '2026-12-27T04:00:00.000Z',
            finishedAt: null,
            startedByName: null,
            tablesDone: 5,
            tablesTotal: 19,
            rows: 1200,
            error: null,
          },
        }),
      ),
    );
    const { unmount } = renderPanel(false);
    expect(await screen.findByText(/5 of 19 tables, 1,200 rows so far/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run backup now' })).not.toBeInTheDocument();
    unmount();

    renderPanel(true);
    expect((await screen.findByRole('button', { name: 'Run backup now' })).closest('button')).toBeDisabled();
  });

  it('shows the failure of the last run', async () => {
    vi.spyOn(apiClient, 'listBackups').mockResolvedValue(
      ok(
        list({
          current: {
            id: '2026-12-27T0400Z',
            status: 'FAILED',
            trigger: 'scheduled',
            startedAt: '2026-12-27T04:00:00.000Z',
            finishedAt: '2026-12-27T04:15:00.000Z',
            startedByName: null,
            tablesDone: 2,
            tablesTotal: 19,
            rows: 10,
            error: 'R2 put failed',
          },
        }),
      ),
    );
    renderPanel();
    expect(await screen.findByText('The last backup failed')).toBeInTheDocument();
    expect(screen.getByText(/R2 put failed/)).toBeInTheDocument();
  });

  it('says when backups are not configured, without a run button', async () => {
    vi.spyOn(apiClient, 'listBackups').mockResolvedValue(ok(list({ configured: false })));
    renderPanel();
    expect(await screen.findByText('Backups are not configured')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run backup now' })).not.toBeInTheDocument();
    expect(screen.queryByText('No backups yet')).not.toBeInTheDocument();
  });

  it('shows a load error with a retry', async () => {
    vi.spyOn(apiClient, 'listBackups').mockResolvedValue({
      ok: false,
      requestId: 'r',
      error: { code: 'FORBIDDEN', message: 'You do not have permission for this action.' },
    });
    renderPanel();
    expect(await screen.findByText("Couldn't load backups")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('local demo mode reports "not configured" and refuses to run', async () => {
    const local = new LocalDevAdapter();
    const otp = await local.requestOtp({ email: 'founder@example.com' });
    if (!otp.ok || !otp.data.devPreviewCode) throw new Error('no OTP');
    const session = await local.verifyOtp({
      email: 'founder@example.com',
      code: otp.data.devPreviewCode,
      timezone: 'Asia/Kolkata',
    });
    if (!session.ok) throw new Error('login failed');
    const token = session.data.token;
    expect(await local.listBackups(token)).toMatchObject({ ok: true, data: { configured: false, backups: [] } });
    expect(await local.runBackup(token)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
  });
});
