import { describe, expect, it } from 'vitest';
import { emailApiUrl } from './email';

describe('emailApiUrl', () => {
  const sink = 'http://127.0.0.1:9999/emails';

  it('uses the mail sink only in development and test', () => {
    expect(emailApiUrl({ APP_ENV: 'development', EMAIL_API_URL: sink })).toBe(sink);
    expect(emailApiUrl({ APP_ENV: 'test', EMAIL_API_URL: sink })).toBe(sink);
  });

  it('ignores the override in deployed environments', () => {
    expect(emailApiUrl({ APP_ENV: 'staging', EMAIL_API_URL: sink })).toBe('https://api.resend.com/emails');
    expect(emailApiUrl({ APP_ENV: 'production', EMAIL_API_URL: sink })).toBe('https://api.resend.com/emails');
    expect(emailApiUrl({ APP_ENV: 'development' })).toBe('https://api.resend.com/emails');
  });
});
