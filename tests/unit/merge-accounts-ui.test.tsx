import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';
import { apiClient } from '@/services/apiClient';
import { MergeAccountsDialog } from '@/features/admin/users/MergeAccountsDialog';
import type { UserDTO } from '@/types/domain';

const DUP_EMAIL = 'ananya.verma.work@example.com';
const KEEP_EMAIL = 'candidate@example.com';

const START = Date.now();
let clock = 0;
async function signIn(
  adapter: { requestOtp: LocalDevAdapter['requestOtp']; verifyOtp: LocalDevAdapter['verifyOtp'] },
  email: string,
) {
  clock += 60_000; // past the demo OTP cooldown, also across tests (each restores real timers)
  vi.setSystemTime(START + clock);
  const otp = await adapter.requestOtp({ email });
  if (!otp.ok) throw new Error(otp.error.message);
  const s = await adapter.verifyOtp({ email, code: otp.data.devPreviewCode!, timezone: 'Asia/Kolkata' });
  if (!s.ok) throw new Error(s.error.message);
  return s.data;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('demo backend: account merge mirrors the Worker', () => {
  it('previews, refuses bad requests, merges, hides the duplicate and signs in with the old email', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const adapter = new LocalDevAdapter();
    const founder = await signIn(adapter, 'founder@example.com');
    const page = await adapter.searchUsers(founder.token, { search: 'ananya', pageSize: 10 });
    if (!page.ok) throw new Error('search');
    const keep = page.data.items.find((u) => u.email === KEEP_EMAIL)!;
    const dup = page.data.items.find((u) => u.email === DUP_EMAIL)!;
    expect(keep && dup).toBeTruthy();

    // Co-founders cannot merge.
    const co = await signIn(adapter, 'cofounder@example.com');
    const denied = await adapter.previewAccountMerge(co.token, keep.id, dup.id);
    expect(denied.ok ? null : denied.error.code).toBe('FORBIDDEN');

    const self = await adapter.previewAccountMerge(founder.token, keep.id, keep.id);
    expect(self.ok && self.data.blockers.map((b) => b.code)).toEqual(['SAME_ACCOUNT']);
    const mismatch = await adapter.previewAccountMerge(founder.token, keep.id, 'usr_interviewer_01');
    expect(mismatch.ok && mismatch.data.blockers.map((b) => b.code)).toEqual(['ROLE_MISMATCH']);

    const preview = await adapter.previewAccountMerge(founder.token, keep.id, dup.id);
    if (!preview.ok) throw new Error(preview.error.message);
    expect(preview.data.canMerge).toBe(true);
    expect(preview.data.moves.map((m) => m.key)).toContain('user_profiles.user_id');

    const wrong = await adapter.mergeAccounts(founder.token, {
      keepId: keep.id,
      removeId: dup.id,
      confirmEmail: KEEP_EMAIL,
      keepVersion: preview.data.keep.version,
      removeVersion: preview.data.remove.version,
    });
    expect(wrong.ok ? null : wrong.error.code).toBe('VALIDATION_ERROR');
    const stale = await adapter.mergeAccounts(founder.token, {
      keepId: keep.id,
      removeId: dup.id,
      confirmEmail: DUP_EMAIL,
      keepVersion: 'old',
      removeVersion: preview.data.remove.version,
    });
    expect(stale.ok ? null : stale.error.code).toBe('CONFLICT');
    expect(stale.ok ? null : stale.error.details?.preview?.keep.user.id).toBe(keep.id);

    const done = await adapter.mergeAccounts(founder.token, {
      keepId: keep.id,
      removeId: dup.id,
      confirmEmail: DUP_EMAIL.toUpperCase(),
      keepVersion: preview.data.keep.version,
      removeVersion: preview.data.remove.version,
    });
    if (!done.ok) throw new Error(done.error.message);
    expect(done.data.signInEmails).toEqual([KEEP_EMAIL, DUP_EMAIL]);

    const after = await adapter.searchUsers(founder.token, { search: 'ananya', pageSize: 10 });
    expect(after.ok && after.data.items.map((u) => u.email)).toEqual([KEEP_EMAIL]);
    const withMerged = await adapter.searchUsers(founder.token, { search: 'ananya', pageSize: 10, showMerged: true });
    expect(withMerged.ok && withMerged.data.items.find((u) => u.id === dup.id)?.mergedIntoId).toBe(keep.id);

    const viaOld = await signIn(adapter, DUP_EMAIL);
    expect(viaOld.user.id).toBe(keep.id);
    const detail = await adapter.getUserDetail(founder.token, keep.id);
    expect(detail.ok && detail.data.aliases).toEqual([DUP_EMAIL]);
    expect(detail.ok && detail.data.audit.some((a) => a.action === 'users.merge' && a.severity === 'CRITICAL')).toBe(
      true,
    );
  });
});

describe('Merge accounts wizard', () => {
  function renderWizard(token: string, actor: UserDTO, props: Partial<Parameters<typeof MergeAccountsDialog>[0]> = {}) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onMerged = vi.fn();
    const onOpenUser = vi.fn();
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={qc}>
        <MergeAccountsDialog
          open
          token={token}
          actor={actor}
          onClose={onClose}
          onMerged={onMerged}
          onOpenUser={onOpenUser}
          {...props}
        />
      </QueryClientProvider>,
    );
    return { onMerged, onOpenUser, onClose };
  }

  async function pick(sectionName: RegExp, search: string, email: RegExp) {
    const section = screen.getByRole('region', { name: sectionName });
    fireEvent.change(within(section).getByRole('searchbox'), { target: { value: search } });
    fireEvent.click(await within(section).findByRole('button', { name: email }, { timeout: 3000 }));
  }

  it('walks through pick, swap, preview (KEEP/REMOVE, moves, profile choice), typed confirm and success', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Both accounts get a profile, so the wizard asks which headline to keep.
    const cand = await signIn(apiClient as LocalDevAdapter, KEEP_EMAIL);
    const saved = await apiClient.updateMyProfile(cand.token, {
      headline: 'Keep headline',
      bio: '',
      location: '',
      phone: null,
      linkedinUrl: null,
      githubUrl: null,
      portfolioUrl: null,
      yearsExperience: null,
      skills: [],
      experience: [],
      education: [],
    });
    expect(saved.ok).toBe(true);
    const founder = await signIn(apiClient as LocalDevAdapter, 'founder@example.com');
    const { onMerged, onOpenUser } = renderWizard(founder.token, founder.user);

    expect(screen.getByRole('heading', { name: /merge accounts/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /review merge/i })).toBeDisabled();

    // Pick them the wrong way round, then swap.
    await pick(/account to keep/i, 'work', /ananya\.verma\.work@example\.com/i);
    await pick(/duplicate to remove/i, 'candidate@', /candidate@example\.com/i);
    fireEvent.click(screen.getByRole('button', { name: /swap which account/i }));
    const keepSection = screen.getByRole('region', { name: /account to keep/i });
    expect(within(keepSection).getByText(KEEP_EMAIL)).toBeInTheDocument();
    expect(within(keepSection).getByText('Keep')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /review merge/i }));
    expect(await screen.findByRole('heading', { name: /what moves to the kept account/i })).toBeInTheDocument();
    const removeCard = screen.getByRole('region', { name: /duplicate to remove/i });
    expect(within(removeCard).getByText('Remove')).toBeInTheDocument();
    expect(within(removeCard).getByText(DUP_EMAIL)).toBeInTheDocument();
    expect(screen.getByText(/after the merge, the person signs in with/i)).toHaveTextContent(DUP_EMAIL);
    const headline = screen.getByRole('group', { name: 'Headline' });
    const [keepRadio, dupRadio] = within(headline).getAllByRole('radio');
    expect(keepRadio).toBeChecked(); // the kept account's value wins by default
    fireEvent.click(dupRadio!);
    expect(dupRadio).toBeChecked();
    // Empty on the kept account: the duplicate's location is pre-selected.
    expect(within(screen.getByRole('group', { name: 'Location' })).getAllByRole('radio')[1]).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    const mergeButton = screen.getByRole('button', { name: /^merge accounts$/i });
    expect(mergeButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/type ananya\.verma\.work@example\.com to confirm/i), {
      target: { value: 'wrong@example.com' },
    });
    expect(mergeButton).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/to confirm/i), { target: { value: DUP_EMAIL } });
    expect(mergeButton).toBeEnabled();
    fireEvent.click(mergeButton);

    expect(await screen.findByText(/accounts merged/i)).toBeInTheDocument();
    await waitFor(() => expect(onMerged).toHaveBeenCalledWith(expect.stringContaining(DUP_EMAIL)));
    fireEvent.click(screen.getByRole('button', { name: /open ananya verma/i }));
    expect(onOpenUser).toHaveBeenCalledWith('usr_candidate_01');
    const profile = await apiClient.getMyProfile(cand.token);
    expect(profile.ok && profile.data.headline).toBe('Frontend engineer (work account)');
    expect(profile.ok && profile.data.location).toBe('New York, USA');
  });

  it('shows blockers and keeps Continue disabled for accounts with different roles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const founder = await signIn(apiClient as LocalDevAdapter, 'founder@example.com');
    renderWizard(founder.token, founder.user);
    await pick(/account to keep/i, 'rohan', /interviewer@example\.com/i);
    await pick(/duplicate to remove/i, 'dev.patel', /dev\.patel@example\.com/i);
    expect(screen.getByText(/different roles/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /review merge/i }));
    expect(await screen.findByText(/can't be merged yet/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /continue/i })).toBeDisabled();
  });

  it('pre-selects the duplicate when opened from the drawer ("Merge into…")', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const founder = await signIn(apiClient as LocalDevAdapter, 'founder@example.com');
    renderWizard(founder.token, founder.user, { initialRemoveId: 'usr_candidate_02' });
    const removeSection = screen.getByRole('region', { name: /duplicate to remove/i });
    expect(await within(removeSection).findByText('dev.patel@example.com')).toBeInTheDocument();
  });
});
