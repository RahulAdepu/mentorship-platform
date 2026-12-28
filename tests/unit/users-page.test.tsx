import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { queryClient } from '@/lib/queryClient';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import { apiClient } from '@/services/apiClient';

/** Books the first open future interview slot for a demo account through the app's demo backend. */
async function bookUpcomingSlotFor(email: string) {
  const otp = await apiClient.requestOtp({ email });
  if (!otp.ok) throw new Error('otp');
  const s = await apiClient.verifyOtp({ email, code: otp.data.devPreviewCode!, timezone: 'Asia/Kolkata' });
  if (!s.ok) throw new Error('login');
  const slots = await apiClient.listSlots(s.data.token);
  if (!slots.ok) throw new Error('slots');
  const slot = slots.data.find(
    (x) =>
      x.slotType === 'INTERVIEW' &&
      x.status === 'OPEN' &&
      x.availableSeats > 0 &&
      Date.parse(x.startUtc) > Date.now() + 86_400_000,
  );
  if (!slot) throw new Error('no open slot');
  const b = await apiClient.createBooking(s.data.token, { slotId: slot.id, idempotencyKey: 'users-page-test' });
  if (!b.ok) throw new Error(b.error.message);
}

async function signIn(email: string) {
  sessionStorage.clear();
  window.location.hash = '#/login';
  render(<App />);
  vi.setSystemTime(Date.now() + 10_000); // past the OTP resend cooldown
  fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: /send verification code/i }));
  const preview = await screen.findByText(/local dev otp preview/i);
  const code = /\b\d{6}\b/.exec(preview.parentElement!.textContent!)![0];
  fireEvent.change(screen.getByLabelText(/6-digit verification code/i), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));
  await screen.findAllByRole('link', { name: /my profile/i });
}

async function openUsersPage() {
  await signIn('founder@example.com');
  fireEvent.click(screen.getAllByRole('link', { name: /users and access/i })[0]!);
  // The first render loads the whole app; give it room when the full suite runs in parallel.
  await screen.findByRole('navigation', { name: 'Pagination' }, { timeout: 5000 });
}

/** Searches so a person is on screen whatever page they would be on (earlier tests add users). */
async function show(email: string) {
  type('Search', email);
  await screen.findByLabelText(`Role for ${email}`);
}

/** The desktop table row for an email (the mobile list renders the same people again). */
const rowFor = (email: string) =>
  screen
    .getAllByText(email)
    .map((el) => el.closest('tr'))
    .find(Boolean)!;

const type = (label: string | RegExp, value: string, container: HTMLElement = document.body) =>
  fireEvent.change(within(container).getByLabelText(label), { target: { value } });

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe('Users page', () => {
  it('has Users and Identity audit tabs; the tab is in the URL and the audit shows identity events only', async () => {
    const spy = vi.spyOn(apiClient, 'searchAudit');
    await openUsersPage();
    const tablist = screen.getByRole('tablist', { name: 'Users page sections' });
    const usersTab = within(tablist).getByRole('tab', { name: 'Users' });
    const auditTab = within(tablist).getByRole('tab', { name: 'Identity audit' });
    expect(usersTab).toHaveAttribute('aria-selected', 'true');
    // The old bottom preview card is gone from the Users tab.
    expect(screen.queryByText('Recent Identity Audit Events')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Identity audit' })).not.toBeInTheDocument();

    // Radix tabs activate on mousedown.
    fireEvent.mouseDown(auditTab, { button: 0 });
    expect(await screen.findByRole('heading', { name: 'Identity audit' })).toBeInTheDocument();
    expect(window.location.hash).toMatch(/[?&]tab=audit\b/);
    expect(auditTab).toHaveAttribute('aria-selected', 'true');
    // The list and its actions belong to the Users tab only.
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite user' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Record')).not.toBeInTheDocument();

    const table = await screen.findByRole('table', { name: 'Identity events, newest first' });
    await waitFor(() =>
      expect(spy).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ action: 'auth.,users.,user.,ownership.,profile.,request.' }),
      ),
    );
    const actions = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.querySelectorAll('td')[3]!.textContent!);
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every((a) => /^(auth|users|user|ownership|profile|request)\./.test(a))).toBe(true);
    // The Action filter only offers identity actions.
    const options = [...(screen.getByLabelText('Action') as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toContain('users.merge');
    expect(options).not.toContain('bookings.create');

    // Survives a reload: a fresh render on the same URL opens the audit tab.
    cleanup();
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Identity audit' }, { timeout: 5000 })).toBeInTheDocument();

    // Keyboard: arrow back to Users and the list returns, and the URL drops the param.
    const tabs = screen.getByRole('tablist', { name: 'Users page sections' });
    act(() => within(tabs).getByRole('tab', { name: 'Identity audit' }).focus());
    fireEvent.keyDown(within(tabs).getByRole('tab', { name: 'Identity audit' }), { key: 'ArrowLeft' });
    await screen.findByRole('navigation', { name: 'Pagination' }, { timeout: 5000 });
    expect(window.location.hash).not.toMatch(/tab=audit/);
    spy.mockRestore();
  });

  it('shows counts per status and role; chips, search and sort narrow the list', async () => {
    await openUsersPage();
    await screen.findByLabelText('Role for interviewer@example.com');
    const statusGroup = screen.getByRole('group', { name: 'Filter by status' });
    const all = within(statusGroup).getByRole('button', { name: /All users/ });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(all).toHaveTextContent(/\d+/);

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Filter by role' })).getByRole('button', { name: /Interviewer/ }),
    );
    await waitFor(() => expect(screen.queryByLabelText('Role for founder@example.com')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Role for interviewer@example.com')).toBeInTheDocument();

    fireEvent.click(within(statusGroup).getByRole('button', { name: /All users/ }));
    type('Search', 'DEV.PATEL');
    await waitFor(() => expect(screen.queryByLabelText('Role for interviewer@example.com')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Role for dev.patel@example.com')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Username' })).toBeInTheDocument();
    expect(within(rowFor('dev.patel@example.com')).getByText('@dev_patel')).toBeInTheDocument();

    type('Search', 'nobody-matches-this');
    expect(await screen.findByText('No matching users')).toBeInTheDocument();
    type('Search', '');
    await screen.findByLabelText('Role for interviewer@example.com');

    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'name' } });
    await waitFor(() => {
      const names = Array.from(document.querySelectorAll('tbody tr td:first-child span[title]')).map((e) =>
        e.textContent!.toLowerCase(),
      );
      expect(names.length).toBeGreaterThan(1);
      expect(names).toEqual([...names].sort());
    });
  });

  it('validates invites with the shared rules and explains duplicates and re-invites', async () => {
    await openUsersPage();
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite user' });
    type('Full name', 'Ad\u200Bmin', dialog);
    type('Email address', 'neha@localhost', dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    expect(await within(dialog).findByText(/invisible character \(U\+200B\)/)).toBeInTheDocument();
    expect(within(dialog).getByText(/ending like \.com/)).toBeInTheDocument();

    type('Full name', 'Someone Else', dialog);
    type('Email address', 'INTERVIEWER@Example.com', dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    expect(
      await within(dialog).findByText('interviewer@example.com already has an account (active Interviewer).'),
    ).toBeInTheDocument();

    type('Full name', '  José   Ñúñez ', dialog);
    type('Email address', ' Jose@Example.com ', dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    expect(await screen.findByText('Invited jose@example.com as Candidate.')).toBeInTheDocument();
    expect(within(rowFor('jose@example.com')).getByText('José Ñúñez')).toBeInTheDocument();

    // Inviting the pending address again: too soon is refused, later it re-sends.
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    const again = await screen.findByRole('dialog', { name: 'Invite user' });
    type('Full name', 'Jose Again', again);
    type('Email address', 'jose@example.com', again);
    fireEvent.click(within(again).getByRole('button', { name: 'Send invite' }));
    expect(await within(again).findByText(/less than a minute ago/)).toBeInTheDocument();
    vi.setSystemTime(Date.now() + 61_000);
    fireEvent.click(within(again).getByRole('button', { name: 'Send invite' }));
    expect(await screen.findByText(/was already invited, so the invite was sent again/)).toBeInTheDocument();
  });

  it('bulk invite previews each line, invites the valid ones and pages past 25', async () => {
    await openUsersPage();
    fireEvent.click(screen.getByRole('button', { name: 'Bulk invite' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bulk invite' });
    const people = Array.from(
      { length: 28 },
      (_, i) => `Bulk Person ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? 'x' : ''} <bulk${i}@example.com>`,
    );
    type(
      'People to invite',
      [...people, 'Broken <not-an-email>', '<script>x</script> <x@example.com>', 'Dup <BULK0@example.com>'].join('\n'),
      dialog,
    );
    expect(within(dialog).getByText('28 ready, 3 with problems.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Preview' }));

    const preview = within(dialog).getByRole('list', { name: 'Invite preview' });
    expect(within(dialog).getByText(/28 of 31 lines are ready to invite as Candidate/)).toBeInTheDocument();
    expect(within(preview).getByText(/exactly one @/)).toBeInTheDocument();
    expect(within(preview).getByText(/can't contain "<"/)).toBeInTheDocument();
    expect(within(preview).getByText('Same email as line 1.')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Invite 28 people' }));
    expect(await within(dialog).findByText('28 invited, 0 re-sent, 0 not invited.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Bulk invite: Invited 28.')).toBeInTheDocument();

    const pager = screen.getByRole('navigation', { name: 'Pagination' });
    await waitFor(() => expect(within(pager).getByText(/Showing 1–25 of \d+/)).toBeInTheDocument());
    fireEvent.click(within(pager).getByRole('button', { name: /Next/ }));
    expect(await within(pager).findByText(/Page 2 of 2/)).toBeInTheDocument();
    expect(within(pager).getByRole('button', { name: /Next/ })).toBeDisabled();
  });

  it('confirms role changes and suspensions, warning about upcoming bookings', async () => {
    await openUsersPage();
    await show('dev.patel@example.com');
    fireEvent.change(screen.getByLabelText('Role for dev.patel@example.com'), { target: { value: 'INTERVIEWER' } });
    const confirm = await screen.findByRole('dialog', { name: 'Change Dev Patel to Interviewer?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Role for dev.patel@example.com')).toHaveValue('CANDIDATE');

    fireEvent.change(screen.getByLabelText('Role for dev.patel@example.com'), { target: { value: 'INTERVIEWER' } });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Change role' }));
    expect(await screen.findByText('Updated dev.patel@example.com to Interviewer.')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Role for dev.patel@example.com'), { target: { value: 'CANDIDATE' } });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Change role' }));
    await screen.findByText('Updated dev.patel@example.com to Candidate.');
    await show('founder@example.com');
    expect(screen.getByLabelText('Role for founder@example.com')).toBeDisabled(); // not your own role
    await show('candidate@example.com');

    // With an upcoming booking the suspend dialog says it is kept.
    await bookUpcomingSlotFor('candidate@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    fireEvent.click(within(rowFor('candidate@example.com')).getByRole('button', { name: 'Suspend' }));
    const suspend = await screen.findByRole('dialog', { name: /^Suspend .*\?$/ });
    expect(await within(suspend).findByText(/upcoming booking/)).toBeInTheDocument();
    fireEvent.click(within(suspend).getByRole('button', { name: 'Suspend user' }));
    expect(
      await screen.findByText(/Suspended candidate@example.com and revoked active sessions\./),
    ).toBeInTheDocument();
  });

  it('the detail drawer shows profile, stats and history, and edits name and email', async () => {
    await openUsersPage();
    await show('dev.patel@example.com');
    fireEvent.click(within(rowFor('dev.patel@example.com')).getByRole('button', { name: 'Details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Dev Patel' });
    expect(await within(drawer).findByText('Backend engineer moving into distributed systems')).toBeInTheDocument();
    expect(within(drawer).getByText('+442079460000')).toBeInTheDocument();
    expect(within(drawer).getByText(/total, \d+ upcoming/)).toBeInTheDocument();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Edit name or email' }));
    const form = within(drawer).getByRole('form', { name: 'Edit user details' });
    type('Email', 'Founder@Example.com', form);
    fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
    expect(
      await within(drawer).findByText('founder@example.com already has an account (active Founder).'),
    ).toBeInTheDocument();

    type('Full name', '  Dev   Patel-Shah ', form);
    type('Email', 'dev.patel@example.com', form);
    fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
    expect(await screen.findByText('Saved details for dev.patel@example.com.')).toBeInTheDocument();
    expect(await within(drawer).findByText(/Renamed dev\.patel@example\.com to "Dev Patel-Shah"/)).toBeInTheDocument();
  });

  it('revokes a pending invite from the drawer', async () => {
    await openUsersPage();
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Invite user' });
    type('Full name', 'Temp Person', dialog);
    type('Email address', 'temp@example.com', dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send invite' }));
    await screen.findByText('Invited temp@example.com as Candidate.');
    await show('temp@example.com');

    fireEvent.click(within(rowFor('temp@example.com')).getByRole('button', { name: 'Details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Temp Person' });
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Revoke invite' }));
    const confirm = await screen.findByRole('dialog', { name: 'Revoke the invite for temp@example.com?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Revoke invite' }));
    expect(await screen.findByText('Revoked the invite for temp@example.com.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByLabelText('Role for temp@example.com')).not.toBeInTheDocument());
  });

  it('a founder clears a username from the drawer after confirming', async () => {
    await openUsersPage();
    await show('candidate@example.com');
    fireEvent.click(within(rowFor('candidate@example.com')).getByRole('button', { name: 'Details' }));
    const drawer = await screen.findByRole('dialog', { name: 'Ananya Verma' });
    expect(await within(drawer).findByText('@ananya_v')).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: 'Clear username' }));
    const confirm = await screen.findByRole('dialog', { name: 'Clear the username @ananya_v?' });
    expect(within(confirm).getByText(/must choose one at their next visit/)).toBeInTheDocument();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Clear username' }));
    expect(
      await screen.findByText(
        'Cleared the username of candidate@example.com. They will choose a new one at their next visit.',
      ),
    ).toBeInTheDocument();
    expect(await within(drawer).findByText('Not chosen yet')).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Clear username' })).not.toBeInTheDocument();
    expect(
      await within(drawer).findByText('Cleared the username @ananya_v of candidate@example.com'),
    ).toBeInTheDocument();
  });
});

describe('demo backend mirrors the Worker for large lists and edge cases', () => {
  async function founder(adapter: LocalDevAdapter) {
    const otp = await adapter.requestOtp({ email: 'founder@example.com' });
    if (!otp.ok) throw new Error('otp');
    const s = await adapter.verifyOtp({
      email: 'founder@example.com',
      code: otp.data.devPreviewCode!,
      timezone: 'Asia/Kolkata',
    });
    if (!s.ok) throw new Error('login');
    return s.data.token;
  }

  it('pages 1200 users quickly with consistent counts', async () => {
    const adapter = new LocalDevAdapter();
    const token = await founder(adapter);
    const before = await adapter.searchUsers(token, { status: 'INVITED' });
    const alreadyInvited = before.ok ? before.data.total : 0;
    for (let batch = 0; batch < 6; batch++) {
      const invites = Array.from({ length: 200 }, (_, i) => ({
        fullName: 'Load Tester',
        email: `load${batch}-${i}@example.com`,
      }));
      const r = await adapter.bulkInviteUsers(token, { role: 'CANDIDATE', invites });
      expect(r.ok && r.data.invited).toBe(200);
    }
    const started = performance.now();
    const page = await adapter.searchUsers(token, { status: 'INVITED', sort: 'email', page: 48, pageSize: 25 });
    expect(performance.now() - started).toBeLessThan(200);
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.data.total).toBe(1200 + alreadyInvited);
    expect(page.data.items).toHaveLength(25);
    expect(page.data.counts.byStatus.INVITED).toBe(1200 + alreadyInvited);
    expect(page.data.items.map((u) => u.email)).toEqual([...page.data.items.map((u) => u.email)].sort());
  });

  it('refuses to remove accounts with history and the last Founder', async () => {
    const adapter = new LocalDevAdapter();
    const token = await founder(adapter);
    const users = await adapter.listUsers(token);
    if (!users.ok) throw new Error('list');
    const candidate = users.data.find((u) => u.email === 'candidate@example.com')!;
    const self = users.data.find((u) => u.email === 'founder@example.com')!;
    expect(await adapter.revokeInvite(token, candidate.id)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(await adapter.revokeInvite(token, self.id)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(await adapter.updateUserRole(token, { userId: self.id, role: 'CO_FOUNDER' })).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: expect.stringMatching(/only active Founder/) },
    });
  });
});
