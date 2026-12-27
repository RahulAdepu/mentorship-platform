/**
 * The one shared layout for every email the platform sends (see docs/EMAILS.md).
 *
 * Callers describe WHAT to say (an `EmailContent`); `renderEmail` returns the subject, an HTML body
 * and a plain-text body. Rules this file enforces so individual templates cannot get them wrong:
 *
 * - Every dynamic value is HTML-escaped here. Templates pass raw strings, never HTML.
 * - Inline CSS only, single-column tables, max width 560px: works in Gmail, Outlook, Apple Mail and
 *   on phones. A small <style> block adds dark mode where clients support it (the inline colours are
 *   the safe light fallback).
 * - Links always go through `safeHref`: only http(s) URLs are ever emitted.
 * - The plain-text part reads well on its own and keeps the `Label: value` row format.
 */

/** App palette (docs/THEME.md): warm neutrals plus the brand blue. */
const COLOR = {
  page: '#fbfaf9',
  card: '#ffffff',
  text: '#1a1815',
  muted: '#6c6863',
  border: '#dddad6',
  soft: '#f6f5f3',
  brand: '#1e71ac',
};

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
import type { EmailAttachment } from './calendar';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
  /** Files sent with the email (e.g. the invite.ics for "Add to calendar"). */
  attachments?: EmailAttachment[];
}

export interface EmailContent {
  /** Subject line (one line; line breaks are stripped). */
  subject: string;
  /** Hidden inbox preview text, shown next to the subject in most clients. */
  preheader: string;
  /** Big heading at the top of the card. */
  heading: string;
  /** "Hi Asha," (optional). */
  greeting?: string;
  /** Short intro paragraphs. */
  intro: string[];
  /** A one-time code, shown big and monospaced right under the intro. */
  code?: { label: string; value: string };
  /** Details block: label/value rows. */
  rows?: Array<[string, string]>;
  /** A highlighted callout (important caveat, admin note, "this was moved"). */
  note?: string;
  /** A short "good to know" list. */
  tips?: { title: string; items: string[] };
  /** The one big button. Without a URL (app URL not configured) the label is printed as plain text. */
  cta?: { label: string; url: string | null };
  /** Small secondary links under the button ("Reschedule or cancel"). Entries without a URL are dropped. */
  links?: Array<{ label: string; url: string | null }>;
  /** App link for the footer; defaults to the button URL. */
  appUrl?: string | null;
  /** Closing paragraphs (security line, sign-off). */
  outro?: string[];
  /** Footer "You're getting this because…" sentence. */
  reason: string;
  /** Files to attach (passed through to the sender untouched). */
  attachments?: EmailAttachment[];
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** One line of text for subjects and plain-text bodies (no line breaks). */
export function oneLine(value: string, max = 200): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, max);
}

/** An escaped href, or null unless the URL is http(s). */
function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? escapeHtml(url) : null;
  } catch {
    return null;
  }
}

/** Join a base URL and a path ("/#/admin/requests"); null when there is no base. */
export function appLink(appUrl: string | null, path = ''): string | null {
  return appUrl ? `${appUrl.replace(/\/+$/, '')}${path}` : null;
}

// ── HTML pieces (each small, each returns a table row) ───────────────────────

const row = (inner: string, pad = '0 32px 16px') => `<tr><td class="px" style="padding:${pad}">${inner}</td></tr>`;

function paragraph(text: string, muted = false): string {
  const color = muted ? COLOR.muted : COLOR.text;
  const cls = muted ? 'mu' : 'tx';
  return `<p class="${cls}" style="margin:0;font-size:16px;line-height:1.55;color:${color}">${escapeHtml(text)}</p>`;
}

function codeBlock(code: { label: string; value: string }): string {
  return (
    `<p class="mu" style="margin:0 0 8px;font-size:13px;color:${COLOR.muted}">${escapeHtml(code.label)}</p>` +
    `<div class="soft bd tx" style="background:${COLOR.soft};border:1px solid ${COLOR.border};border-radius:12px;padding:16px;` +
    `text-align:center;font-family:SFMono-Regular,Menlo,Consolas,'Courier New',monospace;font-size:34px;` +
    `font-weight:700;letter-spacing:8px;color:${COLOR.text}">${escapeHtml(code.value)}</div>`
  );
}

function detailsBlock(rows: Array<[string, string]>): string {
  const body = rows
    .map(
      ([k, v]) =>
        `<tr><td class="mu" style="padding:6px 16px 6px 0;font-size:14px;color:${COLOR.muted};vertical-align:top;white-space:nowrap">${escapeHtml(k)}</td>` +
        `<td class="tx" style="padding:6px 0;font-size:15px;font-weight:600;color:${COLOR.text};vertical-align:top">${escapeHtml(v)}</td></tr>`,
    )
    .join('');
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="soft bd" ` +
    `style="background:${COLOR.soft};border:1px solid ${COLOR.border};border-radius:12px"><tr><td style="padding:12px 18px">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">${body}</table></td></tr></table>`
  );
}

function noteBlock(note: string): string {
  return (
    `<div class="tx" style="border-left:4px solid ${COLOR.brand};padding:4px 0 4px 14px;font-size:15px;line-height:1.5;` +
    `color:${COLOR.text}">${escapeHtml(note)}</div>`
  );
}

function tipsBlock(tips: { title: string; items: string[] }): string {
  const items = tips.items.map((t) => `<li style="margin:0 0 6px">${escapeHtml(t)}</li>`).join('');
  return (
    `<p class="tx" style="margin:0 0 6px;font-size:15px;font-weight:600;color:${COLOR.text}">${escapeHtml(tips.title)}</p>` +
    `<ul class="mu" style="margin:0;padding-left:20px;font-size:14px;line-height:1.5;color:${COLOR.muted}">${items}</ul>`
  );
}

/** A "bulletproof" pill button: a coloured table cell wrapping the link, so Outlook shows it too. */
function button(label: string, href: string): string {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto"><tr>` +
    `<td class="btn" align="center" bgcolor="${COLOR.brand}" style="border-radius:999px;background:${COLOR.brand}">` +
    `<a href="${href}" style="display:inline-block;padding:14px 32px;font-size:16px;font-weight:600;` +
    `color:#ffffff;text-decoration:none;border-radius:999px">${escapeHtml(label)}</a></td></tr></table>`
  );
}

/** Plain-URL fallback under the button (for clients that block buttons) plus optional small links. */
function belowButton(href: string, links: Array<{ label: string; url: string | null }>): string {
  const extra = links
    .map((l) => ({ label: l.label, href: safeHref(l.url) }))
    .filter((l) => l.href)
    .map((l) => `<a href="${l.href}" style="color:${COLOR.brand};text-decoration:underline">${escapeHtml(l.label)}</a>`)
    .join(' &nbsp;·&nbsp; ');
  return (
    `<p class="mu" style="margin:12px 0 0;text-align:center;font-size:12px;line-height:1.5;color:${COLOR.muted};word-break:break-all">` +
    `Or paste this link: <a href="${href}" style="color:${COLOR.brand}">${href}</a></p>` +
    (extra ? `<p style="margin:10px 0 0;text-align:center;font-size:14px">${extra}</p>` : '')
  );
}

/** Dark-mode overrides. Clients without support ignore this block and keep the inline light colours. */
const STYLE = `
@media (prefers-color-scheme: dark) {
  .bg { background:#11100f !important; }
  .card { background:#181715 !important; border-color:#3a3834 !important; }
  .soft { background:#1f1e1c !important; }
  .bd { border-color:#3a3834 !important; }
  .tx { color:#efeeec !important; }
  .mu { color:#9b9893 !important; }
  .btn { background:#2f81bd !important; }
}
@media only screen and (max-width:600px) {
  .px { padding-left:20px !important; padding-right:20px !important; }
}`;

/**
 * Brand header: logo + name at the top of every email. The logo is the PNG the web app hosts at
 * /brand/email-logo.png (PNG because many mail apps block SVG). Without an http(s) app URL we show the
 * name only, so an email never points at a broken image.
 */
function brandHeader(appUrl: string | null | undefined): string {
  let logo = '';
  try {
    const u = appUrl ? new URL(appUrl) : null;
    if (u && (u.protocol === 'https:' || u.protocol === 'http:')) {
      const src = escapeHtml(`${u.origin}/brand/email-logo.png`);
      logo = `<img src="${src}" width="32" height="32" alt="" style="display:inline-block;vertical-align:middle;border:0;border-radius:8px;margin-right:10px">`;
    }
  } catch {
    logo = '';
  }
  return (
    `<tr><td class="px" style="padding:24px 32px 0">${logo}` +
    `<span class="tx" style="vertical-align:middle;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:${COLOR.text}">Mentorship Platform</span>` +
    `</td></tr>`
  );
}

function htmlBody(c: EmailContent): string {
  const cta = c.cta?.url ? safeHref(c.cta.url) : null;
  const parts: string[] = [
    row(
      `<h1 class="tx" style="margin:0;font-size:26px;line-height:1.25;font-weight:700;color:${COLOR.text}">${escapeHtml(c.heading)}</h1>`,
      '20px 32px 16px',
    ),
  ];
  if (c.greeting) parts.push(row(paragraph(c.greeting)));
  for (const p of c.intro) parts.push(row(paragraph(p)));
  if (c.code) parts.push(row(codeBlock(c.code), '4px 32px 20px'));
  if (c.rows?.length) parts.push(row(detailsBlock(c.rows), '4px 32px 20px'));
  if (c.note) parts.push(row(noteBlock(c.note), '0 32px 20px'));
  if (cta && c.cta) parts.push(row(button(c.cta.label, cta) + belowButton(cta, c.links ?? []), '8px 32px 24px'));
  if (c.tips) parts.push(row(tipsBlock(c.tips), '0 32px 20px'));
  for (const p of c.outro ?? []) parts.push(row(paragraph(p, true)));

  const appHref = safeHref(c.appUrl ?? c.cta?.url);
  const appFoot = appHref
    ? `<p class="mu" style="margin:6px 0 0;font-size:12px;color:${COLOR.muted}"><a href="${appHref}" style="color:${COLOR.muted};text-decoration:underline">Open the Mentorship Platform</a></p>`
    : '';
  const footer =
    `<tr><td class="px bd" style="padding:20px 32px 28px;border-top:1px solid ${COLOR.border}">` +
    `<p class="mu" style="margin:0 0 6px;font-size:12px;line-height:1.5;color:${COLOR.muted}">${escapeHtml(c.reason)}</p>` +
    `${appFoot}</td></tr>`;

  return (
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">` +
    `<title>${escapeHtml(oneLine(c.subject, 180))}</title><style>${STYLE}</style></head>` +
    `<body class="bg" style="margin:0;padding:0;background:${COLOR.page}">` +
    // Hidden preheader: the inbox preview line. The trailing &zwnj;&nbsp; run stops clients from pulling in body text.
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all">${escapeHtml(c.preheader)}${'&zwnj;&nbsp;'.repeat(30)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="bg" style="background:${COLOR.page}">` +
    `<tr><td align="center" style="padding:24px 12px;font-family:${FONT}">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="card" ` +
    `style="max-width:560px;background:${COLOR.card};border:1px solid ${COLOR.border};border-radius:16px;text-align:left">` +
    brandHeader(c.appUrl ?? c.cta?.url) +
    parts.join('') +
    footer +
    `</table></td></tr></table></body></html>`
  );
}

function textBody(c: EmailContent): string {
  const cta = c.cta ? (c.cta.url ? `${c.cta.label}: ${c.cta.url}` : `${c.cta.label}.`) : null;
  const blocks: Array<string | null | undefined> = [
    c.greeting,
    ...c.intro,
    c.code ? `${c.code.label}: ${c.code.value}` : null,
    c.rows?.length ? c.rows.map(([k, v]) => `${k}: ${v}`).join('\n') : null,
    c.note,
    c.tips ? [c.tips.title, ...c.tips.items.map((t) => `- ${t}`)].join('\n') : null,
    cta,
    ...(c.links ?? []).filter((l) => l.url).map((l) => `${l.label}: ${l.url}`),
    ...(c.outro ?? []),
    `--\n${c.reason}`,
  ];
  return blocks.filter((b): b is string => !!b).join('\n\n');
}

/** Render a finished email. Values are one-lined where they must be (subject); HTML is escaped here. */
export function renderEmail(content: EmailContent): RenderedEmail {
  return {
    subject: oneLine(content.subject, 180),
    text: textBody(content),
    html: htmlBody(content),
    ...(content.attachments?.length ? { attachments: content.attachments } : {}),
  };
}
