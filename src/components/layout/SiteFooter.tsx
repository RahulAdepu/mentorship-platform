import { Link } from 'react-router-dom';
import { LEGAL_INFO, legalPath, type LegalSlug } from '@/features/legal/legalInfo';
import { cn } from '@/lib/utils';

const FOOTER_LINKS: Array<{ slug: LegalSlug; label: string }> = [
  { slug: 'terms', label: 'Terms' },
  { slug: 'privacy', label: 'Privacy' },
  { slug: 'cookies', label: 'Cookies' },
  { slug: 'accessibility', label: 'Accessibility' },
  { slug: 'acceptable-use', label: 'Acceptable use' },
  { slug: 'copyright', label: 'Legal notice' },
];

/** Copyright line, legal links and developer credit; shown on every page, signed in or not. */
export function SiteFooter({ className }: { className?: string }) {
  return (
    <footer
      className={cn('border-t border-border/50 px-4 py-6 text-xs text-ink-muted md:px-8 print:border-0', className)}
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <p>
          © {LEGAL_INFO.copyrightYear} {LEGAL_INFO.owner}. All rights reserved.
        </p>
        <nav aria-label="Legal" className="print:hidden">
          <ul className="flex flex-wrap gap-x-4 gap-y-1">
            {FOOTER_LINKS.map((l) => (
              <li key={l.slug}>
                <Link
                  to={legalPath(l.slug)}
                  className="inline-flex min-h-[32px] items-center hover:text-ink hover:underline underline-offset-2"
                >
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <p>
          Developed by {LEGAL_INFO.owner} ·{' '}
          <a
            href={LEGAL_INFO.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-ink-muted underline underline-offset-2 hover:text-ink"
          >
            <span className="sr-only">{LEGAL_INFO.owner} on </span>GitHub
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        </p>
      </div>
    </footer>
  );
}
