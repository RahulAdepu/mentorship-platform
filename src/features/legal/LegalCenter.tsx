import { useEffect, type MouseEvent, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useParams } from 'react-router-dom';
import { ArrowLeft, CalendarClock, FileText, Printer } from 'lucide-react';
import { SiteFooter } from '@/components/layout/SiteFooter';
import { useAuth } from '@/features/auth/AuthContext';
import { cn } from '@/lib/utils';
import { LEGAL_DOCUMENTS } from './documents';
import { formatLegalDate, LEGAL_DOCS, LEGAL_INFO, legalPath, type LegalDocMeta } from './legalInfo';

const isLegalSlug = (s: string | undefined): s is LegalDocMeta['slug'] => LEGAL_DOCS.some((d) => d.slug === s);

/** Brand, a way back, the page, and the shared footer. Used signed in or signed out. */
function LegalLayout({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth();
  return (
    <div className="flex min-h-screen flex-col bg-surface text-ink print:bg-white print:text-black">
      <header className="border-b border-border bg-surface-elevated print:hidden">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-3 md:px-8">
          <Link to="/" className="flex min-h-[44px] min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white">
              <CalendarClock className="h-4 w-4" aria-hidden="true" />
            </span>
            <span className="truncate text-sm font-bold text-ink">{LEGAL_INFO.serviceName}</span>
          </Link>
          <Link
            to={isAuthenticated ? '/' : '/login'}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-brand-700 hover:bg-surface-muted dark:text-brand-300"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {isAuthenticated ? 'Back to the platform' : 'Sign in'}
          </Link>
        </div>
      </header>
      <div className="flex-1">{children}</div>
      <SiteFooter />
    </div>
  );
}

function OtherDocuments({ current }: { current?: string }) {
  return (
    <nav aria-label="Legal documents" className="print:hidden">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">Legal documents</p>
      <ul className="space-y-0.5">
        {LEGAL_DOCS.map((d) => (
          <li key={d.slug}>
            <NavLink
              to={legalPath(d.slug)}
              aria-current={d.slug === current ? 'page' : undefined}
              className={cn(
                'flex min-h-[40px] items-center rounded-md px-2.5 text-sm',
                d.slug === current
                  ? 'bg-brand-50 font-medium text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
                  : 'text-ink-muted hover:bg-surface-muted hover:text-ink',
              )}
            >
              {d.title}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** In-page links must not touch the URL hash: the app's router lives there. */
function jumpTo(e: MouseEvent<HTMLAnchorElement>, id: string) {
  e.preventDefault();
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  el.focus({ preventScroll: true });
}

function LegalDocument({ meta }: { meta: LegalDocMeta }) {
  const sections = LEGAL_DOCUMENTS[meta.slug];

  useEffect(() => {
    const previous = document.title;
    document.title = `${meta.title} · ${LEGAL_INFO.serviceName}`;
    document.documentElement.scrollTop = 0;
    return () => {
      document.title = previous;
    };
  }, [meta]);

  return (
    <LegalLayout>
      <div className="mx-auto w-full max-w-6xl px-4 py-8 md:px-8 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-12">
        <aside className="hidden lg:block">
          <div className="sticky top-6">
            <OtherDocuments current={meta.slug} />
          </div>
        </aside>

        <main id="main" className="min-w-0">
          <article className="mx-auto max-w-3xl" aria-labelledby="legal-title">
            <header className="border-b border-border pb-6">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-brand-700 dark:text-brand-300 print:text-black">
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                Legal
              </p>
              <h1 id="legal-title" className="mt-2 text-3xl font-semibold tracking-tight text-ink md:text-4xl">
                {meta.title}
              </h1>
              <p className="mt-2 text-sm text-ink-muted">{meta.summary}</p>
              <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                <div className="flex gap-1.5">
                  <dt className="text-ink-muted">Effective:</dt>
                  <dd className="font-medium text-ink">
                    <time dateTime={LEGAL_INFO.effectiveDate}>{formatLegalDate(LEGAL_INFO.effectiveDate)}</time>
                  </dd>
                </div>
                <div className="flex gap-1.5">
                  <dt className="text-ink-muted">Last updated:</dt>
                  <dd className="font-medium text-ink">
                    <time dateTime={LEGAL_INFO.lastUpdated}>{formatLegalDate(LEGAL_INFO.lastUpdated)}</time>
                  </dd>
                </div>
              </dl>
              <button
                type="button"
                onClick={() => window.print()}
                className="mt-4 inline-flex min-h-[36px] items-center gap-1.5 rounded-md border border-border px-3 text-sm text-ink-muted hover:bg-surface-muted hover:text-ink print:hidden"
              >
                <Printer className="h-4 w-4" aria-hidden="true" />
                Print or save as PDF
              </button>
            </header>

            <nav
              aria-label="On this page"
              className="my-6 rounded-lg border border-border bg-surface-elevated p-4 print:break-inside-avoid print:bg-transparent"
            >
              <p className="mb-2 text-sm font-semibold text-ink">Contents</p>
              <ol className="list-decimal space-y-1 pl-5 text-sm marker:text-ink-muted sm:columns-2 sm:gap-8">
                {sections.map((s) => (
                  <li key={s.id} className="break-inside-avoid">
                    <a
                      href={`#${s.id}`}
                      onClick={(e) => jumpTo(e, s.id)}
                      className="text-brand-700 hover:underline dark:text-brand-300 print:text-black"
                    >
                      {s.heading}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>

            <div className="space-y-10">
              {sections.map((s, i) => (
                <section key={s.id} aria-labelledby={s.id}>
                  <h2
                    id={s.id}
                    tabIndex={-1}
                    className="scroll-mt-6 text-xl font-semibold tracking-tight text-ink outline-none"
                  >
                    <span className="mr-2 text-ink-muted">{i + 1}.</span>
                    {s.heading}
                  </h2>
                  <div className="mt-3 space-y-4">{s.body}</div>
                </section>
              ))}
            </div>
          </article>

          <div className="mx-auto mt-12 max-w-3xl border-t border-border pt-6 lg:hidden">
            <OtherDocuments current={meta.slug} />
          </div>
        </main>
      </div>
    </LegalLayout>
  );
}

function LegalIndex() {
  useEffect(() => {
    const previous = document.title;
    document.title = `Legal · ${LEGAL_INFO.serviceName}`;
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <LegalLayout>
      <main id="main" className="mx-auto w-full max-w-3xl px-4 py-8 md:px-8">
        <h1 className="text-3xl font-semibold tracking-tight text-ink md:text-4xl">Legal</h1>
        <p className="mt-2 text-sm text-ink-muted">
          Policies for the {LEGAL_INFO.serviceName}. Last updated {formatLegalDate(LEGAL_INFO.lastUpdated)}.
        </p>
        <ul className="mt-6 grid gap-3 sm:grid-cols-2">
          {LEGAL_DOCS.map((d) => (
            <li key={d.slug}>
              <Link
                to={legalPath(d.slug)}
                className="block h-full rounded-lg border border-border bg-surface-elevated p-4 transition-colors hover:border-brand-400"
              >
                <span className="block font-semibold text-ink">{d.title}</span>
                <span className="mt-1 block text-sm text-ink-muted">{d.summary}</span>
              </Link>
            </li>
          ))}
        </ul>
      </main>
    </LegalLayout>
  );
}

function LegalDocRoute() {
  const { slug } = useParams();
  const meta = isLegalSlug(slug) ? LEGAL_DOCS.find((d) => d.slug === slug) : undefined;
  if (!meta) return <Navigate to="/legal" replace />;
  return <LegalDocument meta={meta} />;
}

export function LegalCenter() {
  return (
    <Routes>
      <Route index element={<LegalIndex />} />
      <Route path=":slug" element={<LegalDocRoute />} />
    </Routes>
  );
}
