import { useEffect, useState } from 'react';
import { apiClient } from '@/services/apiClient';

/**
 * Google sign-in is a full-page round trip through the Worker: /auth/google -> Google -> /auth/callback,
 * which sets the session cookie and redirects back into the app. It always goes through this origin
 * (Vercel / Vite proxy /auth to the Worker): the redirect URI registered with Google is
 * `${APP_URL}/auth/callback`, and the flow cookie must be set on the same origin as the callback.
 */
export const GOOGLE_START_PATH = '/auth/google';

/** Error codes the callback sends back as `/#/login?error=<code>`. */
export const GOOGLE_ERROR_MESSAGES: Record<string, string> = {
  not_allowed:
    'This Google account is not registered on the platform. Ask an administrator to invite this email address, or sign in with the email you were invited with.',
  // The verified-but-unknown case: the login page shows the "Request access" panel under this message.
  not_registered:
    "This Google account isn't on the platform yet. You can ask an administrator for access below, or sign in with the email you were invited with.",
  not_verified: 'Google has not verified the email address on this account. Use the email code below instead.',
  suspended: 'This account is suspended. Contact an administrator if you think this is a mistake.',
  cancelled: 'Google sign-in was cancelled. You can try again or use an email code.',
  expired: 'The Google sign-in took too long or was started in another tab. Please try again.',
  unavailable: 'Google sign-in is not available right now. Use the email code below.',
  failed: 'Google sign-in did not complete. Please try again or use an email code.',
};

export function googleErrorMessage(code: string | null): string | null {
  if (!code) return null;
  return GOOGLE_ERROR_MESSAGES[code] ?? GOOGLE_ERROR_MESSAGES.failed!;
}

/** True only when the backend says Google is configured. The in-browser demo adapter has no backend. */
export async function fetchGoogleEnabled(): Promise<boolean> {
  if (apiClient.mode !== 'd1') return false;
  try {
    const res = await fetch('/auth/config', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean; data?: { googleEnabled?: unknown } };
    return body.ok === true && body.data?.googleEnabled === true;
  } catch {
    return false;
  }
}

export function useGoogleEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    fetchGoogleEnabled().then((value) => {
      if (active) setEnabled(value);
    });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}

/** Hash-router path to return to after sign-in; the server validates it again. */
export function googleStartUrl(next?: string | null): string {
  if (next && /^\/[A-Za-z0-9_\-/]*$/.test(next) && !next.startsWith('//') && next !== '/login') {
    return `${GOOGLE_START_PATH}?next=${encodeURIComponent(next)}`;
  }
  return GOOGLE_START_PATH;
}
