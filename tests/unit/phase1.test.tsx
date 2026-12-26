import { describe, expect, it } from 'vitest';
import { getHomeRouteForRole, hasPermission } from '@/lib/rbac';
import { formatTimeRange } from '@/lib/datetime';
import { isSafeHttpUrl, isValidEmail, isValidOtp } from '@/lib/validators';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';

describe('Phase 1 — Validators', () => {
  it('validates emails accurately', () => {
    expect(isValidEmail('founder@example.com')).toBe(true);
    expect(isValidEmail('  USER@Domain.IO ')).toBe(true);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('a@b')).toBe(false);
  });

  it('validates 6-digit numeric OTP codes', () => {
    expect(isValidOtp('123456')).toBe(true);
    expect(isValidOtp('12345')).toBe(false);
    expect(isValidOtp('12ab56')).toBe(false);
  });

  it('blocks unsafe URL schemes', () => {
    expect(isSafeHttpUrl('https://meet.google.com/abc')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:5173')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
  });
});

describe('Phase 1 — RBAC UX Mirror', () => {
  it('enforces Founder-only ownership management', () => {
    expect(hasPermission('FOUNDER', 'ownership.manage')).toBe(true);
    expect(hasPermission('CO_FOUNDER', 'ownership.manage')).toBe(false);
    expect(hasPermission('INTERVIEWER', 'ownership.manage')).toBe(false);
    expect(hasPermission('CANDIDATE', 'ownership.manage')).toBe(false);
  });

  it('never grants candidates admin or private evaluation permissions', () => {
    expect(hasPermission('CANDIDATE', 'evaluations.view_private')).toBe(false);
    expect(hasPermission('CANDIDATE', 'settings.manage')).toBe(false);
    expect(hasPermission('CANDIDATE', 'audit.view')).toBe(false);
    expect(hasPermission('CANDIDATE', 'bookings.book_self')).toBe(true);
  });

  it('maps each role to its portal home route', () => {
    expect(getHomeRouteForRole('FOUNDER')).toBe('/admin');
    expect(getHomeRouteForRole('CO_FOUNDER')).toBe('/admin');
    expect(getHomeRouteForRole('INTERVIEWER')).toBe('/interviewer');
    expect(getHomeRouteForRole('CANDIDATE')).toBe('/candidate');
  });
});

describe('Phase 1 — Timezone Formatting', () => {
  it('formats canonical IST and remote DST timezones accurately', () => {
    // 2026-07-04 is Saturday in July (EDT = UTC-4, IST = UTC+5:30)
    const [s1, e1] = ['2026-07-04T04:30:00.000Z', '2026-07-04T05:30:00.000Z'];
    expect(formatTimeRange(s1, e1, 'Asia/Kolkata')).toBe('10–11 AM');
    expect(formatTimeRange(s1, e1, 'America/New_York')).toBe('12:30–1:30 AM');

    // 2026-12-19 is Saturday in December (EST = UTC-5, IST = UTC+5:30)
    const [s2, e2] = ['2026-12-19T09:30:00.000Z', '2026-12-19T10:30:00.000Z'];
    expect(formatTimeRange(s2, e2, 'Asia/Kolkata')).toBe('3–4 PM');
    expect(formatTimeRange(s2, e2, 'America/New_York')).toBe('4:30–5:30 AM');
  });
});

describe('Phase 1 — LocalDevAdapter Auth Flow', () => {
  it('issues OTP, verifies code, restores session, and revokes on logout', async () => {
    const adapter = new LocalDevAdapter();

    const otpRes = await adapter.requestOtp({ email: 'candidate@example.com' });
    expect(otpRes.ok).toBe(true);
    if (!otpRes.ok || !otpRes.data.devPreviewCode) throw new Error('Expected dev OTP');

    const badVerify = await adapter.verifyOtp({
      email: 'candidate@example.com',
      code: '000000' === otpRes.data.devPreviewCode ? '111111' : '000000',
      timezone: 'Asia/Kolkata',
    });
    expect(badVerify.ok).toBe(false);

    const okVerify = await adapter.verifyOtp({
      email: 'candidate@example.com',
      code: otpRes.data.devPreviewCode,
      timezone: 'America/New_York',
    });
    expect(okVerify.ok).toBe(true);
    if (!okVerify.ok) throw new Error('Expected session');

    const sessionRes = await adapter.getSession(okVerify.data.token);
    expect(sessionRes.ok).toBe(true);

    const logoutRes = await adapter.logout(okVerify.data.token);
    expect(logoutRes.ok).toBe(true);

    const afterLogout = await adapter.getSession(okVerify.data.token);
    expect(afterLogout.ok).toBe(false);
  });

  it('rejects uninvited emails by default', async () => {
    const adapter = new LocalDevAdapter();
    const res = await adapter.requestOtp({ email: 'stranger@example.com' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('FORBIDDEN');
    }
  });
});
