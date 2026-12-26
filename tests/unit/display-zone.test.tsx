import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The browser zone the app sees; each test picks one.
const browser = vi.hoisted(() => ({ zone: 'America/Toronto' }));
vi.mock('@/lib/datetime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/datetime')>()),
  detectBrowserTimeZone: () => browser.zone,
}));

import { App } from '@/app/App';
import { DisplayZoneProvider } from '@/components/layout/DisplayZoneProvider';
import { ZoneBar } from '@/components/layout/ZoneBar';
import { formatSlot } from '@/lib/datetime';
import { queryClient } from '@/lib/queryClient';
import { SHOW_IST_KEY, useDisplayZone } from '@/hooks/useDisplayZone';
import { apiClient } from '@/services/apiClient';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';

const START = '2027-01-02T03:30:00Z'; // 9 AM IST, Fri 10:30 PM in Toronto
const END = '2027-01-02T04:30:00Z';

function SlotTime() {
  const { zone } = useDisplayZone();
  return <p data-testid="time">{formatSlot(START, END, zone)}</p>;
}

function renderWithZone() {
  return render(
    <DisplayZoneProvider>
      <ZoneBar />
      <SlotTime />
    </DisplayZoneProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  browser.zone = 'America/Toronto';
});
afterEach(cleanup);

describe('Show IST switch', () => {
  it('shows local time by default and switches every time on the page to IST', () => {
    renderWithZone();
    expect(screen.getByTestId('zone-label')).toHaveTextContent('Times in Eastern Time (Toronto)');
    expect(screen.getByTestId('time')).toHaveTextContent('Fri, Jan 1 · 10:30–11:30 PM');

    const toggle = screen.getByRole('switch', { name: 'Display times in IST' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('zone-label')).toHaveTextContent('Times in IST (India)');
    expect(screen.getByTestId('time')).toHaveTextContent('Sat, Jan 2 · 9–10 AM');
    expect(localStorage.getItem(SHOW_IST_KEY)).toBe('1');

    fireEvent.click(toggle);
    expect(screen.getByTestId('time')).toHaveTextContent('Fri, Jan 1 · 10:30–11:30 PM');
    expect(localStorage.getItem(SHOW_IST_KEY)).toBeNull();
  });

  it('remembers the choice across reloads', () => {
    renderWithZone();
    fireEvent.click(screen.getByRole('switch'));
    cleanup();
    renderWithZone();
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('time')).toHaveTextContent('Sat, Jan 2 · 9–10 AM');
  });

  it('has no switch for viewers in India (local time already is IST)', () => {
    browser.zone = 'Asia/Calcutta';
    renderWithZone();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByTestId('zone-label')).toHaveTextContent('Times in IST (India)');
    expect(screen.getByTestId('time')).toHaveTextContent('Sat, Jan 2 · 9–10 AM');
  });
});

describe('automatic profile time zone', () => {
  const sessionUser = async () => {
    const token = sessionStorage.getItem('miop_session_token_v1')!;
    const res = await apiClient.getSession(token);
    if (!res.ok) throw new Error('no session');
    return res.data;
  };

  async function signIn(email: string) {
    sessionStorage.clear();
    queryClient.clear();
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

  afterEach(() => vi.useRealTimers());

  it("replaces the untouched Asia/Kolkata default with the browser's zone after sign-in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await signIn('founder@example.com');
    expect(screen.getByTestId('zone-label')).toHaveTextContent('Times in Eastern Time (Toronto)');
    await waitFor(async () => expect(await sessionUser()).toMatchObject({ timezone: 'America/Toronto' }));
    expect((await sessionUser()).timezoneSource).toBe('auto');
  });

  it('never overwrites a zone the person picked in My Profile', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await signIn('candidate@example.com'); // seeded with a manual America/New_York
    await new Promise((r) => setTimeout(r, 50));
    expect(await sessionUser()).toMatchObject({ timezone: 'America/New_York', timezoneSource: 'manual' });
  });
});

describe('local demo adapter: syncTimezone rules', () => {
  async function tokenFor(api: LocalDevAdapter, email: string) {
    const otp = await api.requestOtp({ email });
    if (!otp.ok) throw new Error('otp');
    const s = await api.verifyOtp({ email, code: otp.data.devPreviewCode!, timezone: 'America/Toronto' });
    if (!s.ok) throw new Error('login');
    return s.data;
  }

  it('sign-in alone does not change the zone (like the Worker); default → auto; manual kept', async () => {
    const api = new LocalDevAdapter();
    const founder = await tokenFor(api, 'founder@example.com');
    expect(founder.user).toMatchObject({ timezone: 'Asia/Kolkata', timezoneSource: 'default' });

    const synced = await api.syncTimezone(founder.token, { timezone: 'America/Toronto' });
    expect(synced.ok && synced.data).toMatchObject({
      applied: true,
      user: { timezone: 'America/Toronto', timezoneSource: 'auto' },
    });

    const manual = await api.updateSelfProfile(founder.token, { fullName: 'Aarav Mehta', timezone: 'Europe/Paris' });
    expect(manual.ok && manual.data.timezoneSource).toBe('manual');
    const kept = await api.syncTimezone(founder.token, { timezone: 'America/Toronto' });
    expect(kept.ok && kept.data).toMatchObject({ applied: false, user: { timezone: 'Europe/Paris' } });

    const bad = await api.syncTimezone(founder.token, { timezone: 'Mars/Olympus' });
    expect(bad.ok).toBe(false);
  });
});
