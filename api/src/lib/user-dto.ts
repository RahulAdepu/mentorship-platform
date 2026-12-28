import type * as schema from '../db/schema';
import { usernameChangeableAt } from '../../../shared/username';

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
    // The name other candidates see (docs/USERNAMES.md); null until chosen. Staff screens also show it.
    username: u.username ?? null,
    usernameChangeableAt: usernameChangeableAt(u.usernameChangedAt),
    // Only on merged-away accounts (docs/ACCOUNT_MERGE.md), so other responses keep their shape.
    ...(u.mergedIntoId ? { mergedIntoId: u.mergedIntoId, mergedAt: u.mergedAt ?? null } : {}),
  };
}
