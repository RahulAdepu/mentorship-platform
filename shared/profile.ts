// Self-service profile ("My Profile"): types, limits and the validation schema shared by the
// Worker API (authoritative) and the web form (same rules, for instant feedback).
import { z } from 'zod';
import type { Role } from './types';

export const SKILL_LEVELS = ['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT'] as const;
export type SkillLevel = (typeof SKILL_LEVELS)[number];

export const PROFILE_LIMITS = {
  fullNameMin: 2,
  fullName: 100,
  headline: 120,
  bio: 2000,
  location: 100,
  phone: 30,
  url: 300,
  skillName: 50,
  skills: 50,
  experience: 20,
  company: 120,
  jobTitle: 120,
  experienceDescription: 1000,
  education: 10,
  institution: 150,
  degree: 120,
  field: 120,
  yearsExperienceMax: 60,
  minYear: 1950,
  maxYear: 2100,
} as const;

export interface ProfileSkill {
  name: string;
  level: SkillLevel;
}

export interface ProfileExperience {
  company: string;
  title: string;
  /** YYYY-MM */
  startDate: string;
  /** YYYY-MM, or null while the role is current. */
  endDate: string | null;
  description: string;
}

export interface ProfileEducation {
  institution: string;
  degree: string;
  field: string;
  startYear: number;
  /** null while still studying. */
  endYear: number | null;
}

export interface UserProfileDTO {
  userId: string;
  fullName: string;
  email: string;
  role: Role;
  timezone: string;
  headline: string;
  bio: string;
  location: string;
  /** Only the owner and founders/co-founders see this; it is null for anyone else. */
  phone: string | null;
  linkedinUrl: string | null;
  githubUrl: string | null;
  portfolioUrl: string | null;
  resumeUrl: string | null;
  yearsExperience: number | null;
  skills: ProfileSkill[];
  experience: ProfileExperience[];
  education: ProfileEducation[];
  /** null until the profile has been saved once. */
  updatedAt: string | null;
}

/** What PUT /api/me/profile accepts. fullName and timezone are optional; everything else replaces the stored value. */
export interface UpdateMyProfilePayload {
  fullName?: string;
  timezone?: string;
  headline: string;
  bio: string;
  location: string;
  phone: string | null;
  linkedinUrl: string | null;
  githubUrl: string | null;
  portfolioUrl: string | null;
  resumeUrl: string | null;
  yearsExperience: number | null;
  skills: ProfileSkill[];
  experience: ProfileExperience[];
  education: ProfileEducation[];
}

/** The frontend formats every time with Intl in the user's zone; an unknown one throws RangeError there. */
export function isValidTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// eslint-disable-next-line no-control-regex -- stripping ASCII control characters is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const YEAR_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const PHONE = /^\+?[0-9 ().-]{6,30}$/;

const L = PROFILE_LIMITS;

/** A trimmed string without control characters, at most `max` long. */
const text = (label: string, max: number) =>
  z
    .string({ error: `${label} must be text.` })
    .transform((s) => s.replace(CONTROL_CHARS, '').trim())
    .pipe(z.string().max(max, { error: `${label} must be at most ${max} characters.` }));

const requiredText = (label: string, max: number) =>
  text(label, max).pipe(z.string().min(1, { error: `${label} is required.` }));

/** '' and null both mean "not set". Anything else must be an absolute https:// URL. */
const httpsUrl = (label: string) =>
  z
    .union([z.string({ error: `${label} must be a link.` }), z.null()])
    .optional()
    .transform((v) => (v ?? '').trim())
    .refine((v) => v.length <= L.url, { error: `${label} must be at most ${L.url} characters.` })
    .refine(
      (v) => {
        if (!v) return true;
        try {
          const url = new URL(v);
          return url.protocol === 'https:' && url.hostname.includes('.') && !/\s/.test(v);
        } catch {
          return false;
        }
      },
      { error: `${label} must be a full https:// link.` },
    )
    .transform((v) => v || null);

const year = (label: string) =>
  z
    .number({ error: `${label} must be a year.` })
    .int({ error: `${label} must be a whole year.` })
    .min(L.minYear, { error: `${label} must be ${L.minYear} or later.` })
    .max(L.maxYear, { error: `${label} must be ${L.maxYear} or earlier.` });

const yearMonth = (label: string) =>
  z
    .string({ error: `${label} must be a month (YYYY-MM).` })
    .trim()
    .refine(
      (v) => {
        const m = YEAR_MONTH.exec(v);
        return !!m && Number(m[1]) >= L.minYear && Number(m[1]) <= L.maxYear;
      },
      { error: `${label} must be a month like 2024-06.` },
    );

const skillSchema = z.object({
  name: requiredText('Skill name', L.skillName),
  level: z.enum(SKILL_LEVELS, { error: 'Skill level must be Beginner, Intermediate, Advanced or Expert.' }),
});

const experienceSchema = z
  .object({
    company: requiredText('Company', L.company),
    title: requiredText('Title', L.jobTitle),
    startDate: yearMonth('Start month'),
    endDate: z
      .union([yearMonth('End month'), z.literal(''), z.null()])
      .optional()
      .transform((v) => v || null),
    description: text('Description', L.experienceDescription).default(''),
  })
  .refine((e) => !e.endDate || e.endDate >= e.startDate, {
    error: 'End month cannot be before the start month.',
    path: ['endDate'],
  });

const educationSchema = z
  .object({
    institution: requiredText('Institution', L.institution),
    degree: requiredText('Degree', L.degree),
    field: text('Field of study', L.field).default(''),
    startYear: year('Start year'),
    endYear: z
      .union([year('End year'), z.null()])
      .optional()
      .transform((v) => v ?? null),
  })
  .refine((e) => e.endYear === null || e.endYear >= e.startYear, {
    error: 'End year cannot be before the start year.',
    path: ['endYear'],
  });

export const updateMyProfileSchema = z.object({
  fullName: text('Full name', L.fullName)
    .pipe(z.string().min(L.fullNameMin, { error: `Full name must be at least ${L.fullNameMin} characters.` }))
    .optional(),
  timezone: z
    .string({ error: 'Timezone must be text.' })
    .trim()
    .refine(isValidTimeZone, { error: 'Timezone must be a valid IANA zone, e.g. Asia/Kolkata.' })
    .optional(),
  headline: text('Headline', L.headline).default(''),
  bio: text('About', L.bio).default(''),
  location: text('Location', L.location).default(''),
  phone: z
    .union([z.string({ error: 'Phone must be text.' }), z.null()])
    .optional()
    .transform((v) => (v ?? '').trim())
    .refine((v) => !v || PHONE.test(v), { error: 'Phone may only contain digits, spaces, +, -, ( and ).' })
    .transform((v) => v || null),
  linkedinUrl: httpsUrl('LinkedIn link'),
  githubUrl: httpsUrl('GitHub link'),
  portfolioUrl: httpsUrl('Portfolio link'),
  resumeUrl: httpsUrl('Resume link'),
  yearsExperience: z
    .union([
      z
        .number({ error: 'Years of experience must be a number.' })
        .int({ error: 'Years of experience must be a whole number.' })
        .min(0, { error: 'Years of experience cannot be negative.' })
        .max(L.yearsExperienceMax, { error: `Years of experience must be at most ${L.yearsExperienceMax}.` }),
      z.null(),
    ])
    .optional()
    .transform((v) => v ?? null),
  skills: z
    .array(skillSchema, { error: 'Skills must be a list.' })
    .max(L.skills, { error: `Add at most ${L.skills} skills.` })
    .default([])
    .superRefine((skills, ctx) => {
      const seen = new Set<string>();
      skills.forEach((s, i) => {
        const key = s.name.toLowerCase();
        if (seen.has(key)) {
          ctx.addIssue({ code: 'custom', message: `"${s.name}" is listed more than once.`, path: [i, 'name'] });
        }
        seen.add(key);
      });
    }),
  experience: z
    .array(experienceSchema, { error: 'Experience must be a list.' })
    .max(L.experience, { error: `Add at most ${L.experience} experience entries.` })
    .default([]),
  education: z
    .array(educationSchema, { error: 'Education must be a list.' })
    .max(L.education, { error: `Add at most ${L.education} education entries.` })
    .default([]),
});

export type ValidUpdateMyProfile = z.output<typeof updateMyProfileSchema>;

const LIST_LABELS: Record<string, string> = { skills: 'Skill', experience: 'Experience', education: 'Education' };

/** Issue path as a dotted key, e.g. "skills.2.name"; the form uses it to place messages. */
export const issueKey = (path: readonly PropertyKey[]) => path.map(String).join('.');

/** A readable message for one issue: list items are prefixed with their 1-based position. */
export function describeIssue(issue: { path: readonly PropertyKey[]; message: string }): string {
  const [list, index] = issue.path;
  if (typeof list === 'string' && LIST_LABELS[list] && typeof index === 'number') {
    return `${LIST_LABELS[list]} ${index + 1}: ${issue.message}`;
  }
  return issue.message;
}

export type ProfileValidation =
  { ok: true; data: ValidUpdateMyProfile } | { ok: false; message: string; fieldErrors: Record<string, string> };

/** Validates a profile update; on failure returns the first message plus one message per field. */
export function validateMyProfile(input: unknown): ProfileValidation {
  const result = updateMyProfileSchema.safeParse(input);
  if (result.success) return { ok: true, data: result.data };
  const fieldErrors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = issueKey(issue.path);
    if (!(key in fieldErrors)) fieldErrors[key] = issue.message;
  }
  return { ok: false, message: describeIssue(result.error.issues[0]!), fieldErrors };
}

/** Parses a stored JSON list column, tolerating bad data (an empty list rather than a crash). */
export function parseJsonList<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}
