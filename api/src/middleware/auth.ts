import type { MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { AppError } from '../lib/errors';
import { hashToken } from '../lib/crypto';

export function authMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const sessionToken = getCookie(c, '__Host-session') ?? getCookie(c, 'session');
    if (!sessionToken) {
      throw new AppError('UNAUTHORIZED', 'Session expired or invalid. Please sign in.', 401);
    }

    const tokenHash = await hashToken(sessionToken, c.env.SESSION_SECRET);
    const session = await c.env.DB.prepare(
      'SELECT s.user_id, s.expires_at, s.revoked_at, u.id, u.email, u.full_name, u.role, u.status, u.timezone FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.token_hash = ?'
    ).bind(tokenHash).first() as {
      user_id: string; expires_at: string; revoked_at: string | null;
      id: string; email: string; full_name: string; role: string; status: string; timezone: string;
    } | null;

    if (!session || session.revoked_at || new Date(session.expires_at) < new Date()) {
      throw new AppError('UNAUTHORIZED', 'Session expired or invalid. Please sign in.', 401);
    }
    if (session.status !== 'ACTIVE') {
      throw new AppError('FORBIDDEN', 'Account is not active.', 403);
    }

    c.set('actor', {
      id: session.id,
      email: session.email,
      fullName: session.full_name,
      role: session.role as 'FOUNDER' | 'CO_FOUNDER' | 'INTERVIEWER' | 'CANDIDATE',
      status: session.status as 'ACTIVE',
      timezone: session.timezone,
    });

    await next();
  };
}
