import { Hono } from 'hono';
import type { Env, ActorInfo } from '../env';

type HonoEnv = { Bindings: Env; Variables: { requestId: string; actor: ActorInfo | null } };

export function notificationsRoutes() {
  const app = new Hono<HonoEnv>();
  // TODO: implement routes
  return app;
}
