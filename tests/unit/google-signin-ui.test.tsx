import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/features/auth/AuthContext';
import { LoginPage } from '@/features/auth/LoginPage';
import { fetchGoogleEnabled, GOOGLE_ERROR_MESSAGES, googleStartUrl } from '@/features/auth/googleSignIn';

const google = vi.hoisted(() => ({ enabled: false }));

vi.mock('@/features/auth/googleSignIn', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/auth/googleSignIn')>();
  return { ...actual, useGoogleEnabled: () => google.enabled };
});

function renderLogin(entry: string | { pathname: string; search?: string; state?: unknown } = '/login') {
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

describe('Continue with Google', () => {
  beforeEach(() => {
    google.enabled = false;
  });

  it('is hidden when the backend has not enabled Google sign-in', async () => {
    renderLogin();
    expect(await screen.findByRole('button', { name: /send verification code/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /continue with google/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('separator', { name: 'or' })).not.toBeInTheDocument();
  });

  it('shows the button above an "or" divider and the email form when enabled', async () => {
    google.enabled = true;
    renderLogin();
    const link = await screen.findByRole('link', { name: /continue with google/i });
    expect(link).toHaveAttribute('href', '/auth/google');
    expect(screen.getByRole('separator', { name: 'or' })).toBeInTheDocument();
    const emailButton = screen.getByRole('button', { name: /send verification code/i });
    expect(link.compareDocumentPosition(emailButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('passes the page the user was going to, and shows a loading state on click', async () => {
    google.enabled = true;
    renderLogin({ pathname: '/login', state: { from: '/candidate/slots' } });
    const link = await screen.findByRole('link', { name: /continue with google/i });
    expect(link).toHaveAttribute('href', '/auth/google?next=%2Fcandidate%2Fslots');
    // jsdom does not navigate; prevent the attempt so it does not log an error.
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(await screen.findByText(/redirecting to google/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /redirecting to google/i })).toHaveAttribute('aria-busy', 'true');
  });

  it.each([
    ['not_allowed', /not registered on the platform/i],
    ['not_verified', /has not verified the email/i],
    ['suspended', /account is suspended/i],
    ['cancelled', /sign-in was cancelled/i],
    ['expired', /took too long/i],
    ['failed', /did not complete/i],
    ['something-unknown', /did not complete/i],
  ])('explains ?error=%s from the callback', async (code, message) => {
    renderLogin(`/login?error=${code}`);
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('has a message for every error code the API sends', () => {
    for (const code of [
      'not_allowed',
      'not_registered',
      'not_verified',
      'suspended',
      'cancelled',
      'expired',
      'unavailable',
      'failed',
    ]) {
      expect(GOOGLE_ERROR_MESSAGES[code]).toBeTruthy();
    }
  });

  it('only forwards plain in-app return paths', () => {
    expect(googleStartUrl('/admin/users')).toBe('/auth/google?next=%2Fadmin%2Fusers');
    expect(googleStartUrl('//evil.com')).toBe('/auth/google');
    expect(googleStartUrl('https://evil.com')).toBe('/auth/google');
    expect(googleStartUrl('/login')).toBe('/auth/google');
    expect(googleStartUrl(null)).toBe('/auth/google');
  });

  it('reports Google as disabled in the in-browser demo mode (no backend)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    expect(await fetchGoogleEnabled()).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
