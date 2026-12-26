import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { AuthProvider } from '@/features/auth/AuthContext';
import { LoginPage } from '@/features/auth/LoginPage';
import { apiClient } from '@/services/apiClient';
import type { AccessRequestStatusDTO } from '@/services/contract';

function renderLogin(entry = '/login') {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const status = (over: Partial<AccessRequestStatusDTO>): AccessRequestStatusDTO => ({
  state: 'FORM',
  email: 'new.person@gmail.com',
  fullName: 'New Person',
  source: 'GOOGLE',
  message: '',
  submittedAt: null,
  decidedAt: null,
  decisionNote: null,
  retryAfter: null,
  turnstileSiteKey: null,
  minFillSeconds: 0,
  ...over,
});

afterEach(() => vi.restoreAllMocks());

/** Request access with the email code (the demo adapter shows the code on screen). */
async function verifyByCode(email: string) {
  fireEvent.click(await screen.findByRole('button', { name: /^request access$/i }));
  fireEvent.change(screen.getByLabelText(/your email address/i), { target: { value: email } });
  fireEvent.click(screen.getByRole('button', { name: /email me a code/i }));
  const preview = await screen.findByText(/local dev code preview/i);
  const code = /\b\d{6}\b/.exec(preview.parentElement?.textContent ?? '')![0];
  fireEvent.change(screen.getByLabelText(/6-digit code from the email/i), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: /confirm email/i }));
}

describe('Request access on the login page', () => {
  it('verifies the email by code, sends the request, then shows it as waiting', async () => {
    renderLogin();
    await verifyByCode('Asha.New@example.com');

    expect(await screen.findByText('asha.new@example.com')).toBeInTheDocument();
    expect(screen.getByText(/verified by email code/i)).toBeInTheDocument();
    expect(screen.getByText(/administrators assign staff roles/i)).toBeInTheDocument();

    // Client-side checks first: name and consent.
    fireEvent.click(screen.getByRole('button', { name: /send request/i }));
    expect(await screen.findByText(/full name is required/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Asha New' } });
    fireEvent.change(screen.getByLabelText(/message for the team/i), { target: { value: 'Hello team' } });
    expect(screen.getByText('10/500')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /send request/i }));
    expect(await screen.findByText(/confirm the consent checkbox/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /administrators may see my name/i }));
    fireEvent.click(screen.getByRole('button', { name: /send request/i }));

    expect(await screen.findByRole('heading', { name: 'Request sent' })).toBeInTheDocument();
    expect(screen.getByText(/you'll get an email when an administrator reviews it/i)).toBeInTheDocument();

    // Asking again with the same email: the request is already waiting (and can be updated).
    fireEvent.click(screen.getByRole('button', { name: /back to sign in/i }));
    await verifyByCode('asha.new@example.com');
    expect(await screen.findByRole('heading', { name: /your request is waiting for review/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /update my message/i }));
    expect(screen.getByLabelText(/message for the team/i)).toHaveValue('Hello team');
    expect(screen.getByRole('button', { name: /update request/i })).toBeInTheDocument();
  });

  it('a member who asks is told to sign in instead (no code shown)', async () => {
    renderLogin();
    fireEvent.click(await screen.findByRole('button', { name: /^request access$/i }));
    fireEvent.change(screen.getByLabelText(/your email address/i), { target: { value: 'founder@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /email me a code/i }));
    expect(await screen.findByText(/already have an account\? we've emailed you instead/i)).toBeInTheDocument();
    expect(screen.queryByText(/local dev code preview/i)).not.toBeInTheDocument();
  });

  it('after Google (verified, unknown): explains, then shows the form prefilled with the Google name', async () => {
    vi.spyOn(apiClient, 'getAccessRequestStatus').mockResolvedValue({ ok: true, requestId: 'r', data: status({}) });
    renderLogin('/login?error=not_registered&request=1');
    expect(await screen.findByText(/isn't on the platform yet/i)).toBeInTheDocument();
    expect(await screen.findByLabelText(/full name/i)).toHaveValue('New Person');
    expect(screen.getByText(/verified with google/i)).toBeInTheDocument();
    // The honeypot is not reachable for people.
    const honeypot = document.querySelector('input[name="website"]')!;
    expect(honeypot).toHaveAttribute('tabindex', '-1');
    expect(honeypot.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it.each([
    [
      'DENIED with a shared note',
      status({
        state: 'DENIED',
        decidedAt: '2026-12-01T10:00:00.000Z',
        retryAfter: '2026-12-31T10:00:00.000Z',
        decisionNote: 'We are full this term.',
      }),
      [/your request was declined on/i, /we are full this term/i, /you can send a new request after/i],
    ],
    ['CLOSED', status({ state: 'CLOSED' }), [/not accepting requests right now/i]],
    [
      'PENDING',
      status({ state: 'PENDING', submittedAt: '2026-12-20T10:00:00.000Z' }),
      [/your request is waiting for review/i],
    ],
    ['REGISTERED', status({ state: 'REGISTERED' }), [/you already have an account/i]],
  ])('shows the %s state', async (_label, data, texts) => {
    vi.spyOn(apiClient, 'getAccessRequestStatus').mockResolvedValue({ ok: true, requestId: 'r', data });
    renderLogin('/login?error=not_registered&request=1');
    for (const t of texts) expect(await screen.findByText(t)).toBeInTheDocument();
  });

  it('a note is rendered as text, never as HTML', async () => {
    vi.spyOn(apiClient, 'getAccessRequestStatus').mockResolvedValue({
      ok: true,
      requestId: 'r',
      data: status({
        state: 'DENIED',
        decidedAt: '2026-12-01T10:00:00.000Z',
        decisionNote: '<img src=x onerror=alert(1)>',
      }),
    });
    renderLogin('/login?error=not_registered&request=1');
    expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });
});

// Radix tabs activate on mousedown, which fireEvent.click alone doesn't send.
function openTab(name: RegExp) {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

async function signInAsFounder() {
  window.location.hash = '#/login';
  render(<App />);
  fireEvent.change(await screen.findByLabelText(/email address/i), { target: { value: 'founder@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: /send verification code/i }));
  const preview = await screen.findByText(/local dev otp preview/i);
  const code = /\b\d{6}\b/.exec(preview.parentElement?.textContent ?? '')![0];
  fireEvent.change(screen.getByLabelText(/6-digit verification code/i), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));
  await screen.findByRole('heading', { name: /admin and operations portal/i });
}

describe('Access requests admin page', () => {
  it('shows pending requests with a nav badge, approves one with a role and denies one with a note', async () => {
    await signInAsFounder();
    // Dashboard task and the nav badge both show the pending requests.
    expect(await screen.findByText(/access requests? waiting for review/i)).toBeInTheDocument();
    const navLink = (await screen.findAllByRole('link', { name: /access requests/i }))[0]!;
    await waitFor(() => expect(within(navLink).getByLabelText(/pending/)).toBeInTheDocument());
    fireEvent.click(navLink);

    expect(await screen.findByRole('heading', { name: 'Access requests' })).toBeInTheDocument();
    const meera = await screen.findByRole('listitem', { name: /request from meera iyer/i });
    expect(within(meera).getByText('Google')).toBeInTheDocument();
    expect(within(meera).getByText(/requested/i)).toBeInTheDocument();
    const tomas = screen.getByRole('listitem', { name: /request from tomás berg/i });
    expect(within(tomas).getByText('Email code')).toBeInTheDocument();

    // Approve Meera as an Interviewer.
    fireEvent.click(within(meera).getByRole('button', { name: 'Approve' }));
    const approveDialog = await screen.findByRole('dialog');
    fireEvent.change(within(approveDialog).getByLabelText('Role'), { target: { value: 'INTERVIEWER' } });
    expect(within(approveDialog).getByText(/staff role/i)).toBeInTheDocument();
    fireEvent.click(within(approveDialog).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/meera iyer was approved and invited/i)).toBeInTheDocument();

    // Deny Tomás with a shared note.
    fireEvent.click(
      within(screen.getByRole('listitem', { name: /request from tomás berg/i })).getByRole('button', { name: 'Deny' }),
    );
    const denyDialog = await screen.findByRole('dialog');
    fireEvent.change(within(denyDialog).getByLabelText(/^note/i), { target: { value: 'Next batch opens in March.' } });
    fireEvent.click(within(denyDialog).getByRole('checkbox', { name: /include the note/i }));
    fireEvent.click(within(denyDialog).getByRole('button', { name: /deny request/i }));
    await waitFor(() =>
      expect(screen.queryByRole('listitem', { name: /request from tomás berg/i })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('listitem', { name: /request from meera iyer/i })).not.toBeInTheDocument();

    // The other filters show the decisions.
    openTab(/denied/i);
    expect(await screen.findByText(/next batch opens in march/i)).toBeInTheDocument();
    expect(screen.getByText(/shared with requester/i)).toBeInTheDocument();
    openTab(/approved/i);
    expect(await screen.findByText(/as interviewer/i)).toBeInTheDocument();
  });
});
