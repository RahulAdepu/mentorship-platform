// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { D1ApiAdapter, resolveApiBaseUrl } from '@/services/adapters/d1Adapter';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('resolveApiBaseUrl', () => {
  it('keeps absolute http(s) URLs, without a trailing slash', () => {
    expect(resolveApiBaseUrl('https://api.example.com/')).toBe('https://api.example.com');
    expect(resolveApiBaseUrl(' http://127.0.0.1:8787 ')).toBe('http://127.0.0.1:8787');
    expect(resolveApiBaseUrl('https://example.com/base/')).toBe('https://example.com/base');
  });

  it('falls back to same origin for empty or invalid values, warning once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveApiBaseUrl(undefined)).toBe('');
    expect(resolveApiBaseUrl('')).toBe('');
    expect(warn).not.toHaveBeenCalled();

    expect(resolveApiBaseUrl('unset')).toBe('');
    expect(resolveApiBaseUrl('/api')).toBe('');
    expect(resolveApiBaseUrl('ftp://example.com')).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('"unset"');
  });

  it('makes a D1ApiAdapter built with "unset" call same-origin paths', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchMock = vi.fn(async () => Response.json({ ok: true, requestId: 'r', data: { sent: true } }));
    vi.stubGlobal('fetch', fetchMock);

    await new D1ApiAdapter('unset').requestOtp({ email: 'a@example.com' });
    expect(fetchMock).toHaveBeenCalledWith('/auth/request-otp', expect.anything());
  });
});

describe('D1ApiAdapter error mapping', () => {
  it('reports a non-JSON response with its HTTP status, not as a network error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>Method Not Allowed</html>', { status: 405 })),
    );
    const res = await new D1ApiAdapter('').requestOtp({ email: 'a@example.com' });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('INTERNAL_ERROR');
    expect(res.error.message).toBe('Unexpected server response (405).');
  });

  it('reports JSON without the API envelope with its HTTP status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ hello: 'world' }, { status: 502 })),
    );
    const res = await new D1ApiAdapter('').health();
    expect(res.ok ? null : res.error.message).toBe('Unexpected server response (502).');
  });

  it('keeps "Network error" for fetch failures only', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const res = await new D1ApiAdapter('').health();
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error.code).toBe('INTEGRATION_FAILED');
    expect(res.error.message).toMatch(/^Network error/);
  });
});

describe('D1ApiAdapter swap requests', () => {
  const stub = (data: unknown) => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ ok: true, requestId: 'r', data }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('lists incoming swaps', async () => {
    const fetchMock = stub([]);
    await new D1ApiAdapter('').listIncomingSwapRequests('t');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/bookings/switch-requests/incoming');
    expect(fetchMock.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET');
  });

  it('posts the answer to a swap', async () => {
    const fetchMock = stub({});
    await new D1ApiAdapter('').respondToSwapRequest('t', { switchRequestId: 'swr_1', decision: 'ACCEPT' });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/bookings/switch-requests/swr_1/respond');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ decision: 'ACCEPT' });
  });
});
