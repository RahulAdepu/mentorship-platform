import type * as schema from '../db/schema';

/** The public shape of a user row (UserDTO in the web app). One copy for every route. */
export function toUserDTO(u: typeof schema.users.$inferSelect) {
  return {
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    role: u.role,
    emailVerified: !!u.emailVerified,
    status: u.status,
    timezone: u.timezone,
    timezoneSource: u.timezoneSource ?? 'default',
    lastLoginAt: u.lastLoginAt || null,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}
