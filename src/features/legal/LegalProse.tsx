import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { legalPath, LEGAL_INFO, type LegalSlug } from './legalInfo';

/** Small typography kit for the legal pages (the project has no typography plugin). */

export function P({ children }: { children: ReactNode }) {
  return <p className="leading-7 text-ink">{children}</p>;
}

export function H3({ children }: { children: ReactNode }) {
  return <h3 className="pt-2 text-base font-semibold text-ink">{children}</h3>;
}

export function UL({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1.5 pl-6 leading-7 text-ink marker:text-ink-muted">{children}</ul>;
}

export function Strong({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-ink">{children}</strong>;
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-surface-muted px-4 py-3 text-sm leading-6 text-ink print:border-black/30 print:bg-transparent">
      {children}
    </div>
  );
}

export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border print:overflow-visible">
      <table className="w-full min-w-[32rem] border-collapse text-left text-sm print:min-w-0">
        <thead className="bg-surface-muted print:bg-transparent">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="border-b border-border px-3 py-2 font-semibold text-ink">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="align-top">
              {row.map((cell, j) => (
                <td key={j} className="border-b border-border px-3 py-2 leading-6 text-ink last:border-b-0">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const linkClass =
  'font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800 dark:text-brand-300 dark:hover:text-brand-200 print:text-black';

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={linkClass}>
      {children}
    </a>
  );
}

export function DocLink({ slug, children }: { slug: LegalSlug; children: ReactNode }) {
  return (
    <Link to={legalPath(slug)} className={linkClass}>
      {children}
    </Link>
  );
}

/** The one public contact route: the developer's GitHub profile. No email address is published. */
export function GitHubContact() {
  return (
    <>
      {LEGAL_INFO.owner} via GitHub at <ExternalLink href={LEGAL_INFO.githubUrl}>{LEGAL_INFO.githubLabel}</ExternalLink>
    </>
  );
}
