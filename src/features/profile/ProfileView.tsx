import type { ReactNode } from 'react';
import { Briefcase, ExternalLink, FileText, GraduationCap, Github, Globe, Linkedin, MapPin, Phone } from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { buttonVariants } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { ROLE_LABELS } from '@/lib/rbac';
import type { SkillLevel, UserProfileDTO } from '@/services/contract';
import { SKILL_LEVEL_LABELS, formatYearMonth } from './profileForm';

const SKILL_LEVEL_TONES: Record<SkillLevel, BadgeTone> = {
  BEGINNER: 'neutral',
  INTERMEDIATE: 'brand',
  ADVANCED: 'success',
  EXPERT: 'warning',
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase() || '?';
}

function ExternalLinkItem({ href, icon, label }: { href: string; icon: ReactNode; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="inline-flex items-center gap-1.5 text-sm text-brand-700 hover:underline dark:text-brand-300"
    >
      {icon}
      {label}
      <ExternalLink className="h-3 w-3" aria-hidden="true" />
    </a>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-ink-muted">{children}</p>;
}

/**
 * Read-only resume/skills profile. Used on My Profile (view mode) and in the staff "View profile" dialog.
 * `emptyHint` is shown in sections the owner has not filled in yet.
 */
export function ProfileView({
  profile,
  headerAction,
  emptyHint = 'Nothing added yet.',
}: {
  profile: UserProfileDTO;
  headerAction?: ReactNode;
  emptyHint?: string;
}) {
  const links = [
    profile.linkedinUrl && { href: profile.linkedinUrl, label: 'LinkedIn', icon: <Linkedin className="h-4 w-4" /> },
    profile.githubUrl && { href: profile.githubUrl, label: 'GitHub', icon: <Github className="h-4 w-4" /> },
    profile.portfolioUrl && { href: profile.portfolioUrl, label: 'Portfolio', icon: <Globe className="h-4 w-4" /> },
  ].filter(Boolean) as Array<{ href: string; label: string; icon: ReactNode }>;

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <div
            aria-hidden="true"
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-brand-100 text-lg font-semibold text-brand-700 dark:bg-brand-900/50 dark:text-brand-200"
          >
            {initials(profile.fullName)}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="break-words text-xl font-semibold text-ink">{profile.fullName}</h2>
                {profile.headline ? (
                  <p className="break-words text-sm text-ink">{profile.headline}</p>
                ) : (
                  <p className="text-sm text-ink-muted">No headline yet.</p>
                )}
              </div>
              {headerAction}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink-muted">
              <Badge tone="brand">{ROLE_LABELS[profile.role]}</Badge>
              {profile.location && (
                <span className="inline-flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  {profile.location}
                </span>
              )}
              {profile.yearsExperience !== null && (
                <span>
                  {profile.yearsExperience} {profile.yearsExperience === 1 ? 'year' : 'years'} of experience
                </span>
              )}
              <span className="break-all">{profile.email}</span>
              {profile.phone && (
                <span className="inline-flex items-center gap-1">
                  <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                  {profile.phone}
                </span>
              )}
            </div>
            {(links.length > 0 || profile.resumeUrl) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
                {links.map((l) => (
                  <ExternalLinkItem key={l.label} {...l} />
                ))}
                {profile.resumeUrl && (
                  <a
                    href={profile.resumeUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className={buttonVariants({ size: 'sm', variant: 'outline' })}
                  >
                    <FileText aria-hidden="true" />
                    View resume
                  </a>
                )}
              </div>
            )}
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="About" />
        {profile.bio ? (
          <p className="whitespace-pre-line break-words text-sm text-ink">{profile.bio}</p>
        ) : (
          <Empty>{emptyHint}</Empty>
        )}
      </Card>

      <Card>
        <CardHeader title="Skills" />
        {profile.skills.length ? (
          <ul className="flex flex-wrap gap-2" aria-label="Skills">
            {profile.skills.map((s) => (
              <li
                key={s.name}
                className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1 text-sm"
              >
                <span className="text-ink">{s.name}</span>
                <Badge tone={SKILL_LEVEL_TONES[s.level]}>{SKILL_LEVEL_LABELS[s.level]}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>{emptyHint}</Empty>
        )}
      </Card>

      <Card>
        <CardHeader title="Experience" />
        {profile.experience.length ? (
          <ol className="space-y-4">
            {profile.experience.map((e, i) => (
              <li key={i} className="flex gap-3">
                <Briefcase className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="break-words font-medium text-ink">
                    {e.title} · {e.company}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {formatYearMonth(e.startDate)} – {e.endDate ? formatYearMonth(e.endDate) : 'Present'}
                  </p>
                  {e.description && (
                    <p className="mt-1 whitespace-pre-line break-words text-sm text-ink">{e.description}</p>
                  )}
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>{emptyHint}</Empty>
        )}
      </Card>

      <Card>
        <CardHeader title="Education" />
        {profile.education.length ? (
          <ol className="space-y-4">
            {profile.education.map((e, i) => (
              <li key={i} className="flex gap-3">
                <GraduationCap className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="break-words font-medium text-ink">
                    {e.degree}
                    {e.field ? `, ${e.field}` : ''}
                  </p>
                  <p className="break-words text-sm text-ink">{e.institution}</p>
                  <p className="text-xs text-ink-muted">
                    {e.startYear} – {e.endYear ?? 'Present'}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <Empty>{emptyHint}</Empty>
        )}
      </Card>
    </div>
  );
}
