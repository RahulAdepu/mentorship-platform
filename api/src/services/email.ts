export async function sendEmail(
  apiKey: string,
  to: string,
  subject: string,
  body: string,
): Promise<void> {
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'Mentorship Platform <noreply@mentorship.example.com>',
      to: [to],
      subject: subject.replace(/[\r\n]+/g, ' '),
      text: body,
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Resend API ${resp.status}: ${text.slice(0, 200)}`);
  }
}
