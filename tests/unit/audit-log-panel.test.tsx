import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditLogPanel } from '@/features/ops/AuditLogPanel';
import { AuditSeverityBadge } from '@/features/ops/AuditSeverityBadge';
import { apiClient } from '@/services/apiClient';
import { D1ApiAdapter } from '@/services/adapters/d1Adapter';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import type { AuditPageDTO, AuditQuery } from '@/services/contract';
import type { AuditEventDTO } from '@/types/domain';

const entry = (over: Partial<AuditEventDTO>): AuditEventDTO => ({
  id: 'aud_1',
  timestampUtc: '2026-12-20T09:30:00.000Z',
  actorId: 'usr_f',
  actorRole: 'FOUNDER',
  action: 'users.updateRole',
  entityType: 'user',
  entityId: 'usr_x',
  summary: 'Changed a@x.com role',
  severity: 'CRITICAL',
  ...over,
});

const ok = (data: AuditPageDTO) => ({ ok: true as const, requestId: 'r', data });

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AuditLogPanel token="t" zone="America/Toronto" names={new Map([['usr_f', 'Farah Founder']])} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AuditSeverityBadge', () => {
  it('shows the level as text with its colour tone, falling back to the action when severity is missing', () => {
    render(
      <>
        <AuditSeverityBadge entry={{ action: 'x', severity: 'CRITICAL' }} />
        <AuditSeverityBadge entry={{ action: 'bookings.create', severity: 'HIGH' }} />
        <AuditSeverityBadge entry={{ action: 'auth.login' }} />
      </>,
    );
    expect(screen.getByText('Critical').className).toMatch(/text-red-700/);
    expect(screen.getByText('High').className).toMatch(/text-amber-800/);
    expect(screen.getByText('Medium').className).toMatch(/text-ink-muted/);
    expect(screen.getByText('Critical')).toHaveAttribute('title', expect.stringMatching(/roles/i));
  });
});

describe('AuditLogPanel', () => {
  it('lists entries with badges, names and the time in the viewer zone', async () => {
    vi.spyOn(apiClient, 'searchAudit').mockResolvedValue(
      ok({
        items: [entry({}), entry({ id: 'aud_2', action: 'auth.login', severity: 'MEDIUM', summary: 'Signed in' })],
        nextCursor: null,
      }),
    );
    renderPanel();
    const table = await screen.findByRole('table', { name: 'Most recent changes, newest first' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3); // header + 2
    expect(rows[1]).toHaveTextContent('Critical');
    expect(rows[1]).toHaveTextContent('Farah Founder');
    expect(rows[1]).toHaveTextContent(/4:30 AM/); // 09:30 UTC in Toronto
    expect(rows[2]).toHaveTextContent('Medium');
    expect(screen.queryByRole('navigation', { name: 'Audit pages' })).not.toBeInTheDocument();
  });

  it('filter chips send the severity and restart from the newest page', async () => {
    const spy = vi
      .spyOn(apiClient, 'searchAudit')
      .mockImplementation(async (_t: string, q: AuditQuery) =>
        ok({ items: [entry({ id: `aud_${q.cursor ?? 'first'}` })], nextCursor: q.cursor ? null : 'c2' }),
      );
    renderPanel();
    await screen.findByRole('table');
    const all = screen.getByRole('button', { name: 'All' });
    expect(all).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Older' }));
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith('t', expect.objectContaining({ cursor: 'c2' })));
    expect(screen.getByText('Page 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Critical' }));
    await waitFor(() =>
      expect(spy).toHaveBeenLastCalledWith('t', expect.objectContaining({ severity: ['CRITICAL'], cursor: null })),
    );
    expect(screen.getByRole('button', { name: 'Critical' })).toHaveAttribute('aria-pressed', 'true');
    expect(all).toHaveAttribute('aria-pressed', 'false');
  });

  it('sends action, record and dates; refuses a reversed range without querying it', async () => {
    const spy = vi.spyOn(apiClient, 'searchAudit').mockResolvedValue(ok({ items: [], nextCursor: null }));
    renderPanel();
    await screen.findByText('No audit entries yet');
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'users.' } });
    fireEvent.change(screen.getByLabelText('Record'), { target: { value: 'user' } });
    fireEvent.change(screen.getByLabelText('From (UTC day)'), { target: { value: '2026-12-10' } });
    await waitFor(() =>
      expect(spy).toHaveBeenLastCalledWith(
        't',
        expect.objectContaining({ action: 'users.', entityType: 'user', from: '2026-12-10' }),
      ),
    );
    fireEvent.change(screen.getByLabelText('To (UTC day)'), { target: { value: '2026-12-01' } });
    expect(await screen.findByText(/start date must be on or before/i)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalledWith('t', expect.objectContaining({ to: '2026-12-01' }));

    expect(screen.getByText('No matching entries')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    await waitFor(() =>
      expect(spy).toHaveBeenLastCalledWith('t', expect.objectContaining({ action: undefined, from: undefined })),
    );
  });

  it('an action scope keeps every query inside it and hides the Record filter when asked', async () => {
    const spy = vi.spyOn(apiClient, 'searchAudit').mockResolvedValue(ok({ items: [], nextCursor: null }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AuditLogPanel
          token="t"
          zone="UTC"
          names={new Map()}
          actionScope={['users.', 'auth.']}
          showRecordFilter={false}
        />
      </QueryClientProvider>,
    );
    await screen.findByText('No audit entries yet');
    expect(spy).toHaveBeenLastCalledWith('t', expect.objectContaining({ action: 'users.,auth.' }));
    expect(screen.queryByLabelText('Record')).not.toBeInTheDocument();
    const values = [...(screen.getByLabelText('Action') as HTMLSelectElement).options].map((o) => o.value);
    expect(values).toEqual(expect.arrayContaining(['', 'users.', 'users.merge', 'auth.login']));
    expect(values.some((v) => v.startsWith('bookings.') || v.startsWith('request.'))).toBe(false);
    // Picking one action narrows to it; clearing goes back to the whole scope.
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'auth.login' } });
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith('t', expect.objectContaining({ action: 'auth.login' })));
    fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith('t', expect.objectContaining({ action: 'users.,auth.' })));
  });

  it('shows an error with Retry', async () => {
    const spy = vi
      .spyOn(apiClient, 'searchAudit')
      .mockResolvedValueOnce({ ok: false, requestId: 'r', error: { code: 'INTERNAL_ERROR', message: 'boom' } })
      .mockResolvedValue(ok({ items: [entry({})], nextCursor: null }));
    renderPanel();
    expect(await screen.findByText('Could not load the audit trail')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('searchAudit adapters', () => {
  it('D1 adapter sends the filters as query parameters and returns the cursor', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ ok: true, requestId: 'r', data: [entry({})], nextCursor: 'next' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const res = await new D1ApiAdapter('http://api.test').searchAudit('t', {
      severity: ['CRITICAL', 'HIGH'],
      action: 'users.',
      from: '2026-12-01',
      to: '2026-12-31',
      limit: 50,
      cursor: 'abc',
    });
    const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toBe('/api/users/audit');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      severity: 'CRITICAL,HIGH',
      action: 'users.',
      from: '2026-12-01',
      to: '2026-12-31',
      limit: '50',
      cursor: 'abc',
    });
    expect(res).toMatchObject({ ok: true, data: { items: [{ id: 'aud_1' }], nextCursor: 'next' } });
  });

  it('local adapter stamps severity and filters the same way', async () => {
    const adapter = new LocalDevAdapter();
    const otp = await adapter.requestOtp({ email: 'founder@example.com' });
    if (!otp.ok || !otp.data.devPreviewCode) throw new Error('no OTP');
    const session = await adapter.verifyOtp({
      email: 'founder@example.com',
      code: otp.data.devPreviewCode,
      timezone: 'Asia/Kolkata',
    });
    if (!session.ok) throw new Error('login failed');
    const medium = await adapter.searchAudit(session.data.token, { severity: ['MEDIUM'] });
    expect(medium.ok && medium.data.items.length).toBeGreaterThan(0);
    expect(medium.ok && medium.data.items.every((e) => e.severity === 'MEDIUM')).toBe(true);
    const logins = await adapter.searchAudit(session.data.token, { action: 'auth.', limit: 1 });
    expect(logins.ok && logins.data.items[0]?.action).toBe('auth.login');
    const scoped = await adapter.searchAudit(session.data.token, { action: 'auth., users.,bookings.create' });
    expect(scoped.ok && scoped.data.items.length).toBeGreaterThan(0);
    expect(
      scoped.ok && scoped.data.items.every((e) => /^(auth|users)\./.test(e.action) || e.action === 'bookings.create'),
    ).toBe(true);
    const none = await adapter.searchAudit(session.data.token, { severity: ['CRITICAL'], to: '2000-01-01' });
    expect(none.ok && none.data.items).toEqual([]);
  });
});
