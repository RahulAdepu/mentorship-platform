import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from './env';
import { requestId } from './middleware/request-id';
import { securityHeaders } from './middleware/security';
import { errorHandler, onError } from './middleware/error-handler';
import { csrfProtection } from './middleware/csrf';
import { rateLimit, authRateLimit } from './middleware/rate-limit';
import { authMiddleware } from './middleware/auth';
import { healthRoutes } from './routes/health';
import { authRoutes } from './routes/auth';
import { usersRoutes } from './routes/users';
import { meRoutes } from './routes/me';
import { slotsRoutes } from './routes/slots';
import { bookingsRoutes } from './routes/bookings';
import { evaluationsRoutes } from './routes/evaluations';
import { adminRoutes } from './routes/admin';
import { opsRoutes } from './routes/ops';
import { notificationsRoutes } from './routes/notifications';
import { scheduled } from './scheduled';
import { reportsRoutes } from './routes/reports';
import { settingsRoutes } from './routes/settings';
import { accessRequestAdminRoutes, accessRequestPublicRoutes } from './routes/access-requests';
import { instrumentD1, isDbStatsEnabled, statsHeaders } from './lib/db-stats';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: import('./env').ActorInfo | null } };

const app = new Hono<HonoEnv>();
app.onError(onError);

// Local measurement only (api-e2e/perf/measure.mjs): per-request D1 query counts in response headers.
app.use('*', async (c, next) => {
  if (!isDbStatsEnabled(c.env) || c.req.header('x-db-stats') !== '1') return next();
  const { db, stats } = instrumentD1(c.env.DB);
  c.env = { ...c.env, DB: db };
  try {
    await next();
  } finally {
    for (const [k, v] of Object.entries(statsHeaders(stats))) c.res.headers.set(k, v);
  }
});

// No per-request 'PRAGMA foreign_keys = ON': D1 enforces foreign keys on every query by default
// (verified on the local engine, see docs/PERFORMANCE.md), so that exec only cost a round trip.

app.use('*', requestId());
app.use('*', securityHeaders());

// CORS fails closed, matching middleware/csrf.ts:
//  * CORS_ORIGIN set to one or more origins: echo the request origin only on an exact match,
//    with credentials (the session cookie). Never '*' together with credentials.
//  * CORS_ORIGIN unset or '*': in test/development allow '*' without credentials; anywhere else
//    send no Access-Control-Allow-Origin at all, so browsers block cross-origin reads.
const CORS_LAX_ENVS = new Set(['test', 'development']);
const CORS_COMMON = {
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  maxAge: 86400,
};
const corsConfigured = cors({
  ...CORS_COMMON,
  origin: (origin, c) => {
    const allowed = String(c.env.CORS_ORIGIN ?? '')
      .split(',')
      .map((s: string) => s.trim())
      .filter(Boolean);
    return origin && allowed.includes(origin) ? origin : null;
  },
  credentials: true,
});
const corsDevWildcard = cors({ ...CORS_COMMON, origin: '*', credentials: false });

app.use('*', async (c, next) => {
  const allowed = c.env.CORS_ORIGIN?.trim();
  if (allowed && allowed !== '*') return corsConfigured(c, next);
  if (CORS_LAX_ENVS.has(c.env.APP_ENV)) return corsDevWildcard(c, next);
  await next();
});

app.use('*', csrfProtection());
app.use('*', rateLimit());
app.use('*', errorHandler());

// Auth endpoints get stricter rate limit
app.use('/auth/*', authRateLimit());

// Public routes
app.route('/health', healthRoutes());
app.route('/auth/access-request', accessRequestPublicRoutes());
app.route('/auth', authRoutes());

// Authenticated routes
app.use('/api/*', authMiddleware());
app.route('/api/users', usersRoutes());
app.route('/api/me', meRoutes());
app.route('/api/slots', slotsRoutes());
app.route('/api/bookings', bookingsRoutes());
app.route('/api/evaluations', evaluationsRoutes());
app.route('/api/admin', adminRoutes());
app.route('/api/ops', opsRoutes());
app.route('/api/notifications', notificationsRoutes());
app.route('/api/reports', reportsRoutes());
app.route('/api/settings', settingsRoutes());
app.route('/api/access-requests', accessRequestAdminRoutes());

export default { fetch: app.fetch, scheduled } satisfies ExportedHandler<Env>;
