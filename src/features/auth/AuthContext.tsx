import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { detectBrowserTimeZone, shouldAutoUpdateTimezone } from '@/lib/datetime';
import { apiClient } from '@/services/apiClient';
import { queryClient } from '@/lib/queryClient';
import type { ApiResult, RequestOtpResponse } from '@/services/contract';
import type { SessionDTO, UserDTO } from '@/types/domain';

const SESSION_KEY = 'miop_session_token_v1';

/**
 * The D1 Worker keeps the session in an HttpOnly cookie. The app must not copy the raw token into
 * script-readable storage (that would undo HttpOnly), and must restore the session from the cookie
 * so a new tab or window stays signed in. This placeholder stands in for the token in that mode.
 */
const COOKIE_SESSION = apiClient.mode === 'd1';
const COOKIE_SESSION_TOKEN = 'http-only-cookie';

interface AuthContextValue {
  user: UserDTO | null;
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  requestOtp: (email: string) => Promise<ApiResult<RequestOtpResponse>>;
  verifyOtp: (email: string, code: string) => Promise<ApiResult<SessionDTO>>;
  refreshSession: () => Promise<void>;
  updateLocalUser: (updated: UserDTO) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readStoredToken(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (token) {
      sessionStorage.setItem(SESSION_KEY, token);
    } else {
      sessionStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // Ignore storage failures in restricted browsing modes.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserDTO | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const syncedFor = useRef<string | null>(null);

  /**
   * Profiles start on Asia/Kolkata. Once per signed-in user, adopt the browser's zone when the stored
   * one is still that default (or was itself detected earlier), so emails and reminders use the right
   * zone too. A zone picked in My Profile ('manual') is never touched; the server enforces the same.
   */
  const syncTimezone = useCallback((sessionToken: string, signedIn: UserDTO) => {
    if (syncedFor.current === signedIn.id) return;
    syncedFor.current = signedIn.id;
    const browserZone = detectBrowserTimeZone();
    if (!shouldAutoUpdateTimezone(signedIn.timezoneSource, signedIn.timezone, browserZone)) return;
    void apiClient.syncTimezone(sessionToken, { timezone: browserZone }).then((result) => {
      if (result.ok && result.data.applied) {
        setUser((current) => (current?.id === result.data.user.id ? result.data.user : current));
      }
    });
  }, []);

  useEffect(() => {
    let active = true;
    if (COOKIE_SESSION) writeStoredToken(null); // drop a raw token an older build may have stored
    const stored = COOKIE_SESSION ? COOKIE_SESSION_TOKEN : readStoredToken();

    if (!stored) {
      setIsLoading(false);
      return;
    }

    apiClient.getSession(stored).then((result) => {
      if (!active) return;
      if (result.ok) {
        setToken(stored);
        setUser(result.data);
        syncTimezone(stored, result.data);
      } else {
        writeStoredToken(null);
        setToken(null);
        setUser(null);
      }
      setIsLoading(false);
    });

    return () => {
      active = false;
    };
  }, [syncTimezone]);

  const requestOtp = useCallback((email: string) => {
    return apiClient.requestOtp({ email });
  }, []);

  const verifyOtp = useCallback(
    async (email: string, code: string) => {
      const result = await apiClient.verifyOtp({
        email,
        code,
        timezone: detectBrowserTimeZone(),
      });
      if (result.ok) {
        queryClient.clear();
        const sessionToken = COOKIE_SESSION ? COOKIE_SESSION_TOKEN : result.data.token;
        if (!COOKIE_SESSION) writeStoredToken(sessionToken);
        setToken(sessionToken);
        setUser(result.data.user);
        syncTimezone(sessionToken, result.data.user);
      }
      return result;
    },
    [syncTimezone],
  );

  const refreshSession = useCallback(async () => {
    if (!token) return;
    const result = await apiClient.getSession(token);
    if (result.ok) {
      setUser(result.data);
    } else {
      queryClient.clear();
      writeStoredToken(null);
      setToken(null);
      setUser(null);
    }
  }, [token]);

  const updateLocalUser = useCallback((updated: UserDTO) => {
    setUser(updated);
  }, []);

  const logout = useCallback(async () => {
    if (token) {
      await apiClient.logout(token);
    }
    // Query keys aren't per-user; drop cached data so the next person can't see it.
    queryClient.clear();
    writeStoredToken(null);
    syncedFor.current = null;
    setToken(null);
    setUser(null);
  }, [token]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      isLoading,
      isAuthenticated: Boolean(user && token),
      requestOtp,
      verifyOtp,
      refreshSession,
      updateLocalUser,
      logout,
    }),
    [user, token, isLoading, requestOtp, verifyOtp, refreshSession, updateLocalUser, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
