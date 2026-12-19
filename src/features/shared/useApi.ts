import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/AuthContext';
import type { ApiResult } from '@/services/contract';

type Data<T> = { [K in keyof T]: T[K] extends Promise<ApiResult<infer D>> ? D : never };

/** Runs several API calls together; the first failure wins. */
async function settle<T extends Record<string, Promise<ApiResult<unknown>>>>(
  calls: T,
): Promise<{ data: Data<T> | null; error: string | null }> {
  const entries = await Promise.all(Object.entries(calls).map(async ([k, p]) => [k, await p] as const));
  const out: Record<string, unknown> = {};
  for (const [key, res] of entries) {
    if (!res.ok) return { data: null, error: res.error.message };
    out[key] = res.data;
  }
  return { data: out as Data<T>, error: null };
}

/**
 * Loads page data. `load` must be stable (module-level or useCallback).
 * Old data stays on screen while reloading, and late responses are dropped.
 */
export function useLoad<T extends Record<string, Promise<ApiResult<unknown>>>>(load: (token: string) => T) {
  const { token } = useAuth();
  const [data, setData] = useState<Data<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!token) return;
    const run = ++latest.current;
    const res = await settle(load(token));
    if (run !== latest.current) return;
    setError(res.error);
    if (res.data) setData(res.data);
  }, [token, load]);

  useEffect(() => {
    void reload();
    return () => {
      latest.current += 1;
    };
  }, [reload]);

  return { data, error, reload };
}

/** Runs one change at a time and keeps its outcome for display. */
export function useAction() {
  const { token } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = useCallback(
    async <T,>(
      key: string,
      call: (token: string) => Promise<ApiResult<T>>,
      success: string | ((data: T) => string),
    ): Promise<T | null> => {
      if (!token) return null;
      setBusy(key);
      setError(null);
      setNotice(null);
      const res = await call(token);
      setBusy(null);
      if (!res.ok) {
        setError(res.error.message);
        return null;
      }
      setNotice(typeof success === 'string' ? success : success(res.data));
      return res.data;
    },
    [token],
  );

  const clear = useCallback(() => {
    setError(null);
    setNotice(null);
  }, []);

  return { busy, error, notice, run, clear };
}
