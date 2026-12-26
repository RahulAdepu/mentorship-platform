export interface Env {
  DB: D1Database;
  APP_ENV: string;
  CORS_ORIGIN: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  SESSION_SECRET: string;
  OTP_PEPPER: string;
  FOUNDER_EMAIL: string;
  RESEND_API_KEY: string;
  /** Sender for outgoing mail; must be on a domain verified in Resend. */
  EMAIL_FROM?: string;
  /** Local/test only: send mail to this URL instead of Resend (ignored unless APP_ENV is development or test). */
  EMAIL_API_URL?: string;
  /**
   * Frontend URL linked from emails (falls back to CORS_ORIGIN when unset). Google sign-in uses it, and
   * only it, for the redirect URI `${APP_URL}/auth/callback`; Google stays disabled without it.
   */
  APP_URL?: string;
  GOOGLE_CALENDAR_CREDENTIALS?: string;
  GOOGLE_CALENDAR_ID?: string;
  /**
   * Optional Cloudflare Turnstile for the access-request form (docs/ACCESS_REQUESTS.md). Both must be
   * set to turn it on; without them the form relies on the other bot filters.
   */
  TURNSTILE_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  /** Local measurement only (docs/PERFORMANCE.md): '1' adds D1 query stats; ignored outside development/test. */
  DB_STATS?: string;
}

export interface ActorInfo {
  id: string;
  email: string;
  fullName: string;
  role: 'FOUNDER' | 'CO_FOUNDER' | 'INTERVIEWER' | 'CANDIDATE';
  status: 'ACTIVE' | 'SUSPENDED' | 'INVITED';
  timezone: string;
}
