export class EmailNotConfiguredError extends Error {
  constructor() {
    super('EMAIL_NOT_CONFIGURED: RESEND_API_KEY is not set');
    this.name = 'EmailNotConfiguredError';
  }
}

/** Resend's shared test sender: works without a verified domain, but only delivers to the Resend account owner. */
export const DEFAULT_EMAIL_FROM = 'Mentorship Platform <onboarding@resend.dev>';

export async function sendEmail(
  apiKey: string,
  to: string,
  subject: string,
  body: string,
  from: string = DEFAULT_EMAIL_FROM,
): Promise<void> {
  if (!apiKey) throw new EmailNotConfiguredError();
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from,
      to: [to],
      subject: subject.replace(/[\r\n]+/g, ' '),
      text: body,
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
