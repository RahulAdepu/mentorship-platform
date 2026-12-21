import { and, eq, ne } from 'drizzle-orm';
import type { DrizzleDb } from '../db/drizzle';
import * as schema from '../db/schema';
import {
  parseJsonList,
  type ProfileEducation,
  type ProfileExperience,
  type ProfileSkill,
  type UserProfileDTO,
} from '../../../shared/profile';

type UserRow = typeof schema.users.$inferSelect;
type ProfileRow = typeof schema.userProfiles.$inferSelect;

/**
 * Builds the profile view of a user. Without a saved row this is an empty profile carrying the
 * user's name, email and role. `includePhone` is false for viewers who may not see the number.
 */
export function toProfileDTO(user: UserRow, row: ProfileRow | undefined, includePhone: boolean): UserProfileDTO {
  return {
    userId: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    timezone: user.timezone,
    headline: row?.headline ?? '',
    bio: row?.bio ?? '',
    location: row?.location ?? '',
    phone: includePhone ? (row?.phone ?? null) : null,
    linkedinUrl: row?.linkedinUrl ?? null,
    githubUrl: row?.githubUrl ?? null,
    portfolioUrl: row?.portfolioUrl ?? null,
    resumeUrl: row?.resumeUrl ?? null,
    yearsExperience: row?.yearsExperience ?? null,
    skills: parseJsonList<ProfileSkill>(row?.skills),
    experience: parseJsonList<ProfileExperience>(row?.experience),
    education: parseJsonList<ProfileEducation>(row?.education),
    updatedAt: row?.updatedAt ?? null,
  };
}

export async function loadProfileRow(db: DrizzleDb, userId: string): Promise<ProfileRow | undefined> {
  return db.select().from(schema.userProfiles).where(eq(schema.userProfiles.userId, userId)).get();
}

/**
 * "Assigned" means the interviewer holds a non-cancelled booking with this candidate, the same
 * bookings.interviewer_id link that gates attendance and scorecards in routes/evaluations.ts.
 */
export async function isInterviewerAssignedToCandidate(
  db: DrizzleDb,
  interviewerId: string,
  candidateId: string,
): Promise<boolean> {
  const row = await db
    .select({ id: schema.bookings.id })
    .from(schema.bookings)
    .where(
      and(
        eq(schema.bookings.interviewerId, interviewerId),
        eq(schema.bookings.candidateId, candidateId),
        ne(schema.bookings.status, 'CANCELLED'),
      ),
    )
    .limit(1)
    .get();
  return !!row;
}
