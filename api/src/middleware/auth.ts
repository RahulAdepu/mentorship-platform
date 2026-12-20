import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { eq } from 'drizzle-orm';
import { AppError } from '../lib/errors';
import { hashToken } from '../lib/crypto';
import { getDb } from '../db/drizzle';
import * as schema from '../db/schema';

export function authMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const sessionToken = getCookie(c, '__Host-session') ?? getCookie(c, 'session');
    if (!sessionToken) {
      throw new AppError('UNAUTHORIZED', 'Session expired or invalid. Please sign in.', 401);
    }

    const tokenHash = await hashToken(sessionToken, c.env.SESSION_SECRET);
    const db = getDb(c.env.DB);

    const session = await db
      .select({
        userId: schema.sessions.userId,
        expiresAt: schema.sessions.expiresAt,
        revokedAt: schema.sessions.revokedAt,
        id: schema.users.id,
        email: schema.users.email,
        fullName: schema.users.fullName,
        role: schema.users.role,
        status: schema.users.status,
        timezone: schema.users.timezone,
      })
      .from(schema.sessions)
      .innerJoin(schema.users, eq(schema.sessions.userId, schema.users.id))
      .where(eq(schema.sessions.tokenHash, tokenHash))
      .get();

    if (!session || session.revokedAt || new Date(session.expiresAt) < new Date()) {
      throw new AppError('UNAUTHORIZED', 'Session expired or invalid. Please sign in.', 401);
    }
    if (session.status !== 'ACTIVE') {
      throw new AppError('FORBIDDEN', 'Account is not active.', 403);
    }

    c.set('actor', {
      id: session.id,
      email: session.email,
      fullName: session.fullName,
      role: session.role as 'FOUNDER' | 'CO_FOUNDER' | 'INTERVIEWER' | 'CANDIDATE',
      status: session.status as 'ACTIVE',
      timezone: session.timezone,
    });

    await next();
  };
}
