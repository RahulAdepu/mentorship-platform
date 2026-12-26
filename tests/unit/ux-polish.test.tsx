import { useQuery } from '@tanstack/react-query';
import { QueryClientProvider, focusManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { pages } from '@/app/pages';
import { ErrorState } from '@/components/feedback/States';
import { ConfirmButton } from '@/components/ui/ConfirmDialog';
import { ApiError } from '@/hooks/helpers';
import { friendlyMessage, getErrorMessage, isPermanentError } from '@/lib/errorMessages';
import { plural } from '@/lib/plural';
import { queryClient, STALE_TIME_MS } from '@/lib/queryClient';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';

async function loginAs(adapter: LocalDevAdapter, email: string) {
  const otp = await adapter.requestOtp({ email });
  if (!otp.ok || !otp.data.devPreviewCode) throw new Error(`no OTP for ${email}`);
  const session = await adapter.verifyOtp({ email, code: otp.data.devPreviewCode, timezone: 'Asia/Kolkata' });
  if (!session.ok) throw new Error(`login failed for ${email}`);
  return session.data;
}

/** Signs in through the real login page (local demo backend shows the code on screen). */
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
const go = (name: RegExp) => fireEvent.click(screen.getAllByRole('link', { name })[0]!);

beforeAll(() => void vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  queryClient.clear();
});

describe('friendly error messages', () => {
  it('never shows a raw code, and keeps specific server wording where it helps', () => {
    expect(friendlyMessage('INTERNAL_ERROR', 'Unexpected server response (502).')).toBe(
      'Something went wrong on our side. Please try again.',
    );
    expect(friendlyMessage('BUSY_RETRY', 'SQLITE_BUSY')).toBe('The server is busy. Please try again in a moment.');
    expect(friendlyMessage('SLOT_FULL', 'This slot just filled up.')).toBe('This slot just filled up.');
    expect(friendlyMessage('SLOT_FULL', 'SLOT_FULL')).toBe('That slot has just filled up. Please pick another one.');
    expect(friendlyMessage('VALIDATION_ERROR', '')).toBe('Some details are not valid. Please check and try again.');
    expect(friendlyMessage('RATE_LIMITED', undefined)).toMatch(/too many attempts/i);
    expect(friendlyMessage(undefined, 'TypeError: x is undefined')).toBe('Something went wrong. Please try again.');
    expect(friendlyMessage('SOMETHING_NEW', 'SOMETHING_NEW')).toBe('Something went wrong. Please try again.');
  });

  it('reads codes from thrown errors and anything else', () => {
    expect(getErrorMessage(new ApiError('FORBIDDEN', 'Only a Founder can do that.'))).toBe(
      'Only a Founder can do that.',
    );
    expect(getErrorMessage(new ApiError('INTERNAL_ERROR', 'boom'))).toMatch(/on our side/);
    expect(getErrorMessage(new Error('Failed to fetch'))).toBe('Something went wrong. Please try again.');
    expect(getErrorMessage({ message: '[object Object]' })).toBe('Something went wrong. Please try again.');
    expect(getErrorMessage(null)).toBe('Something went wrong. Please try again.');
    expect(getErrorMessage('Plain words from somewhere')).toBe('Plain words from somewhere');
  });

  it('only marks answers that cannot change as permanent', () => {
    expect(isPermanentError(new ApiError('FORBIDDEN', 'x'))).toBe(true);
    expect(isPermanentError(new ApiError('UNAUTHORIZED', 'x'))).toBe(true);
    expect(isPermanentError(new ApiError('INTERNAL_ERROR', 'x'))).toBe(false);
    expect(isPermanentError(new Error('x'))).toBe(false);
  });
});

describe('plural', () => {
  it('pluralises counts', () => {
    expect(plural(1, 'row')).toBe('1 row');
    expect(plural(0, 'row')).toBe('0 rows');
    expect(plural(2, 'person', 'people')).toBe('2 people');
  });

  it('the demo backend logs "Exported 1 row", not "1 rows"', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const day = new Date().toISOString().slice(0, 10);
    const file = await adapter.exportReport(founder.token, { kind: 'interviewers', fromDateIst: day, toDateIst: day });
    expect(file.ok).toBe(true);
    const audit = await adapter.listIdentityAudit(founder.token);
    if (!audit.ok || !file.ok) throw new Error('unexpected');
    const summary = audit.data.find((a) => a.action === 'reports.export')!.summary;
    expect(summary).toMatch(new RegExp(`^Exported ${plural(file.data.rows.length, 'row')} \\(`));
    expect(summary).not.toMatch(/\b1 rows\b/);
  });
});

describe('query freshness', () => {
  it('refetches stale data when the window regains focus', async () => {
    expect(queryClient.getDefaultOptions().queries?.refetchOnWindowFocus).toBe(true);
    expect(STALE_TIME_MS).toBeLessThanOrEqual(10_000);

    let calls = 0;
    function Probe() {
      const { data } = useQuery({ queryKey: ['focus-probe'], queryFn: async () => ++calls });
      return <p>value {data ?? '-'}</p>;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('value 1')).toBeInTheDocument();

    // Still fresh: a focus does nothing.
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(calls).toBe(1);

    // Once stale, coming back to the tab fetches again.
    vi.setSystemTime(Date.now() + STALE_TIME_MS + 1);
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    expect(await screen.findByText('value 2')).toBeInTheDocument();
    focusManager.setFocused(undefined);
  });

  it('does not retry answers that cannot change', () => {
    const retry = queryClient.getDefaultOptions().queries?.retry as (n: number, e: unknown) => boolean;
    expect(retry(0, new ApiError('FORBIDDEN', 'no'))).toBe(false);
    expect(retry(0, new ApiError('INTERNAL_ERROR', 'flaky'))).toBe(true);
    expect(retry(1, new ApiError('INTERNAL_ERROR', 'flaky'))).toBe(false);
  });
});

describe('shared states and confirmations', () => {
  it('ErrorState shows friendly text and a Retry button', () => {
    const onRetry = vi.fn();
    render(
      <ErrorState error={new ApiError('INTERNAL_ERROR', 'Unexpected server response (500).')} onRetry={onRetry} />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong on our side. Please try again.');
    expect(screen.queryByText(/INTERNAL_ERROR|500/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('ConfirmButton runs the action only after confirming', async () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmButton title="Delete it?" confirmLabel="Delete" onConfirm={onConfirm}>
        Delete
      </ConfirmButton>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete it?' });
    expect(within(dialog).getByRole('button', { name: 'Go back' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('code splitting', () => {
  it('every page is lazy-loaded and resolves to a component', async () => {
    for (const [name, Page] of Object.entries(pages)) {
      expect((Page as unknown as { $$typeof: symbol }).$$typeof, name).toBe(Symbol.for('react.lazy'));
    }
  });
});

describe('users page', () => {
  it('the demo backend refuses to let anyone suspend themselves', async () => {
    const adapter = new LocalDevAdapter();
    const cofounder = await loginAs(adapter, 'cofounder@example.com');
    const result = await adapter.updateUserStatus(cofounder.token, { userId: cofounder.user.id, status: 'SUSPENDED' });
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error).toMatchObject({
        code: 'FORBIDDEN',
        message: 'You cannot change your own account status. Ask another administrator.',
      }); // same text as the Worker
  });

  it("disables the founder's own Suspend button and confirms before suspending anyone else", async () => {
    await signIn('founder@example.com');
    go(/users and access/i);
    await screen.findByLabelText('Role for interviewer@example.com');
    const rowFor = (email: string) =>
      screen
        .getAllByText(email)
        .map((el) => el.closest('tr'))
        .find(Boolean)!;
    const selfRow = rowFor('founder@example.com');
    expect(within(selfRow).getByRole('button', { name: 'Suspend' })).toBeDisabled();
    expect(within(selfRow).getByRole('button', { name: 'Suspend' })).toHaveAttribute(
      'title',
      'You cannot suspend your own account',
    );

    const otherRow = rowFor('interviewer@example.com');
    fireEvent.click(within(otherRow).getByRole('button', { name: 'Suspend' }));
    const dialog = await screen.findByRole('dialog', { name: /^Suspend .*\?$/ });
    expect(dialog).toHaveTextContent('interviewer@example.com will be signed out everywhere');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    expect(within(otherRow).getByText('Active')).toBeInTheDocument();

    fireEvent.click(within(otherRow).getByRole('button', { name: 'Suspend' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Suspend user' }));
    expect(
      await screen.findByText('Suspended interviewer@example.com and revoked active sessions.'),
    ).toBeInTheDocument();
    fireEvent.click(within(otherRow).getByRole('button', { name: 'Reactivate' }));
    // Reactivating asks too (owner request: confirm both directions).
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: /^Reactivate .*\?$/ })).getByRole('button', {
        name: 'Reactivate user',
      }),
    );
    expect(await screen.findByText('Reactivated interviewer@example.com.')).toBeInTheDocument();
  });
});

describe('schedule page', () => {
  it('asks before regenerating a day and before closing bookings; break rows keep the delete button inline', async () => {
    await signIn('founder@example.com');
    go(/schedule and slots/i);
    expect(await screen.findByRole('heading', { name: /schedule and slot controls/i })).toBeInTheDocument();

    for (const row of await screen.findAllByTestId('break-row')) {
      expect(row.className).not.toMatch(/flex-wrap/);
      expect(row.textContent).toMatch(/IST/);
      expect(within(row).getByRole('button', { name: /^Remove / }).className).toMatch(/shrink-0/);
    }

    const generate = screen.queryByRole('button', { name: 'Generate from template' });
    if (generate) {
      fireEvent.click(generate); // creating a day is not destructive
      expect(await screen.findByText(/^Generated \d+ slots? \(including panel breaks\)/)).toBeInTheDocument();
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Regenerate unbooked day' }));
    const regen = await screen.findByRole('dialog', { name: /^Regenerate \d{4}-\d{2}-\d{2}\?$/ });
    fireEvent.click(within(regen).getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Close bookings' }));
    const close = await screen.findByRole('dialog', { name: 'Close bookings?' });
    fireEvent.click(within(close).getByRole('button', { name: 'Close bookings' }));
    expect(await screen.findByText('Bookings are now closed.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open bookings' })); // opening needs no confirmation
    expect(await screen.findByText('Bookings are now open to candidates.')).toBeInTheDocument();
  });
});

describe('candidate waiting list', () => {
  it('asks before leaving a waiting list', async () => {
    await signIn('candidate@example.com');
    go(/history and results/i);
    fireEvent.click(await screen.findByRole('tab', { name: /waiting list/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Join waiting list' }));
    expect(await screen.findByText(/^Joined waitlist for/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    const dialog = await screen.findByRole('dialog', { name: 'Leave the waiting list?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay in line' }));
    expect(screen.queryByText('Removed from waiting list.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Leave waiting list' }));
    expect(await screen.findByText('Removed from waiting list.')).toBeInTheDocument();
  });
});
