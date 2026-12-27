export class EmailNotConfiguredError extends Error {
  constructor() {
    super('EMAIL_NOT_CONFIGURED: RESEND_API_KEY is not set');
    this.name = 'EmailNotConfiguredError';
  }
}

/** Resend's shared test sender: works without a verified domain, but only delivers to the Resend account owner. */
export const DEFAULT_EMAIL_FROM = 'Mentorship Platform <onboarding@resend.dev>';

const RESEND_URL = 'https://api.resend.com/emails';

/** A mail-sink URL for local end-to-end tests; never honored in deployed environments. */
export function emailApiUrl(env: { APP_ENV?: string; EMAIL_API_URL?: string }): string {
  return env.EMAIL_API_URL && (env.APP_ENV === 'development' || env.APP_ENV === 'test')
    ? env.EMAIL_API_URL
    : RESEND_URL;
}

export async function sendEmail(
  apiKey: string,
  to: string,
  subject: string,
  body: string,
  from: string = DEFAULT_EMAIL_FROM,
  apiUrl: string = RESEND_URL,
  /** Optional HTML alternative; `body` stays the plain-text part. Callers must escape user text. */
  html?: string,
  /** Optional files, base64 content (Resend's attachment format), e.g. invite.ics. */
  attachments?: Array<{ filename: string; content: string }>,
): Promise<void> {
  if (!apiKey) throw new EmailNotConfiguredError();
  const resp = await fetch(apiUrl, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [to],
      subject: subject.replace(/[\r\n]+/g, ' '),
      text: body,
      ...(html ? { html } : {}),
      ...(attachments?.length ? { attachments } : {}),
    }),
  });
  if (!resp.ok) {
    // Only the status and Resend's error name: the message body can echo
    // email addresses, and this error is logged and stored in last_error.
    let name = 'unknown_error';
    try {
      name = String(((await resp.json()) as { name?: unknown }).name ?? name)
        .replace(/[^\w.-]/g, '')
        .slice(0, 60);
    } catch {
      /* non-JSON body */
    }
    throw new Error(`Resend API ${resp.status}: ${name}`);
  }
}
