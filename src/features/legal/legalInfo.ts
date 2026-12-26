/**
 * One place for the facts every legal page and the footer repeat. To change an effective date, the owner's
 * public contact or a retention period, edit it here (and docs/LEGAL.md), not in the page text.
 */
export const LEGAL_INFO = {
  owner: 'Rahul Adepu',
  githubUrl: 'https://github.com/RahulAdepu',
  githubLabel: 'github.com/RahulAdepu',
  serviceName: 'Mentorship Interview Platform',
  siteUrl: 'https://mentorship-platform-gilt.vercel.app',
  copyrightYear: 2026,
  /** ISO dates; shown as "26 December 2026". */
  effectiveDate: '2026-12-26',
  lastUpdated: '2026-12-26',
  minimumAge: 18,
  governingLaw: 'the Province of Ontario and the federal laws of Canada that apply there',
} as const;

export type LegalSlug = 'terms' | 'privacy' | 'cookies' | 'acceptable-use' | 'accessibility' | 'copyright';

export interface LegalDocMeta {
  slug: LegalSlug;
  title: string;
  /** Footer and navigation label. */
  short: string;
  summary: string;
}

export const LEGAL_DOCS: readonly LegalDocMeta[] = [
  {
    slug: 'terms',
    title: 'Terms of Service',
    short: 'Terms',
    summary: 'The agreement between you and the operator when you use the platform.',
  },
  {
    slug: 'privacy',
    title: 'Privacy Policy',
    short: 'Privacy',
    summary: 'What personal information the platform collects, why, where it is kept, and your rights.',
  },
  {
    slug: 'cookies',
    title: 'Cookie & Storage Notice',
    short: 'Cookies',
    summary: 'The one session cookie and the few browser storage entries the platform uses. No trackers.',
  },
  {
    slug: 'acceptable-use',
    title: 'Acceptable Use Policy',
    short: 'Acceptable use',
    summary: 'What you may and may not do on the platform.',
  },
  {
    slug: 'accessibility',
    title: 'Accessibility Statement',
    short: 'Accessibility',
    summary: 'Our accessibility target, what has been done, known limits and how to report a barrier.',
  },
  {
    slug: 'copyright',
    title: 'Copyright & Legal Notice',
    short: 'Legal notice',
    summary: 'Who owns the software, how it is licensed, and third-party notices.',
  },
];

export const legalPath = (slug: LegalSlug): string => `/legal/${slug}`;

/** "2026-12-26" → "26 December 2026" (fixed English format, independent of the viewer's locale). */
export function formatLegalDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  return `${d} ${months[(m ?? 1) - 1]} ${y}`;
}
