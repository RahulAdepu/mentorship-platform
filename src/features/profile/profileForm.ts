import type { ProfileSkill, SkillLevel, UpdateMyProfilePayload, UserProfileDTO } from '@/services/contract';

export const SKILL_LEVEL_LABELS: Record<SkillLevel, string> = {
  BEGINNER: 'Beginner',
  INTERMEDIATE: 'Intermediate',
  ADVANCED: 'Advanced',
  EXPERT: 'Expert',
};

/** "2024-06" -> "Jun 2024". */
export function formatYearMonth(value: string): string {
  const [y, m] = value.split('-').map(Number);
  if (!y || !m) return value;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function isProfileEmpty(p: UserProfileDTO): boolean {
  return (
    !p.headline &&
    !p.bio &&
    !p.location &&
    !p.phone &&
    !p.linkedinUrl &&
    !p.githubUrl &&
    !p.portfolioUrl &&
    !p.resumeUrl &&
    p.yearsExperience === null &&
    !p.skills.length &&
    !p.experience.length &&
    !p.education.length
  );
}

/** Editable copy of a profile: every input is a string so half-typed values survive re-renders. */
export interface ProfileFormState {
  fullName: string;
  timezone: string;
  headline: string;
  bio: string;
  location: string;
  phone: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl: string;
  resumeUrl: string;
  yearsExperience: string;
  skills: ProfileSkill[];
  experience: Array<{ company: string; title: string; startDate: string; endDate: string; description: string }>;
  education: Array<{ institution: string; degree: string; field: string; startYear: string; endYear: string }>;
}

export function toFormState(p: UserProfileDTO): ProfileFormState {
  return {
    fullName: p.fullName,
    timezone: p.timezone,
    headline: p.headline,
    bio: p.bio,
    location: p.location,
    phone: p.phone ?? '',
    linkedinUrl: p.linkedinUrl ?? '',
    githubUrl: p.githubUrl ?? '',
    portfolioUrl: p.portfolioUrl ?? '',
    resumeUrl: p.resumeUrl ?? '',
    yearsExperience: p.yearsExperience === null ? '' : String(p.yearsExperience),
    skills: p.skills.map((s) => ({ ...s })),
    experience: p.experience.map((e) => ({ ...e, endDate: e.endDate ?? '' })),
    education: p.education.map((e) => ({
      ...e,
      startYear: String(e.startYear),
      endYear: e.endYear === null ? '' : String(e.endYear),
    })),
  };
}

/** '' -> null; anything else -> a number (NaN for junk, which validation then rejects). */
const optionalNumber = (v: string) => (v.trim() === '' ? null : Number(v));

export function toPayload(f: ProfileFormState): UpdateMyProfilePayload {
  return {
    fullName: f.fullName,
    timezone: f.timezone,
    headline: f.headline,
    bio: f.bio,
    location: f.location,
    phone: f.phone || null,
    linkedinUrl: f.linkedinUrl || null,
    githubUrl: f.githubUrl || null,
    portfolioUrl: f.portfolioUrl || null,
    resumeUrl: f.resumeUrl || null,
    yearsExperience: optionalNumber(f.yearsExperience),
    skills: f.skills,
    experience: f.experience.map((e) => ({ ...e, endDate: e.endDate || null })),
    education: f.education.map((e) => ({
      ...e,
      startYear: optionalNumber(e.startYear) ?? Number.NaN,
      endYear: optionalNumber(e.endYear),
    })),
  };
}
