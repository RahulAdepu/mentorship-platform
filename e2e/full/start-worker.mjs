/* global process, console */
// Starts the API Worker for the full end-to-end suite on a fresh local D1 database:
// wipes the persist dir, applies the migrations, then runs `wrangler dev --env dev --local`.
// Never touches remote databases. Secrets are random per run.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WORKER_PORT = process.env.E2E_WORKER_PORT ?? '8793';
const SINK_URL = process.env.E2E_MAIL_SINK_URL ?? 'http://127.0.0.1:8794/emails';
const FOUNDER_EMAIL = process.env.E2E_FOUNDER_EMAIL ?? 'founder@e2e.test';
const PERSIST_DIR = process.env.E2E_PERSIST_DIR ?? path.join(tmpdir(), 'ui-e2e-d1');
const INSPECTOR_PORT = process.env.E2E_INSPECTOR_PORT ?? '9293';

const isWindows = process.platform === 'win32';
const npx = isWindows ? 'npx.cmd' : 'npx';

rmSync(PERSIST_DIR, { recursive: true, force: true });

const migrate = spawnSync(
  npx,
  ['wrangler', 'd1', 'migrations', 'apply', 'mentorship-dev', '--env', 'dev', '--local', '--persist-to', PERSIST_DIR],
  { stdio: 'inherit', shell: isWindows, env: { ...process.env, CI: '1' } },
);
if (migrate.status !== 0) {
  console.error('Applying local D1 migrations failed.');
  process.exit(migrate.status ?? 1);
}

const vars = {
  EMAIL_API_URL: SINK_URL,
  FOUNDER_EMAIL,
  SESSION_SECRET: randomBytes(32).toString('hex'),
  OTP_PEPPER: randomBytes(24).toString('hex'),
  RESEND_API_KEY: 'test-key',
};

const args = [
  'wrangler',
  'dev',
  '--env',
  'dev',
  '--local',
  '--persist-to',
  PERSIST_DIR,
  '--port',
  WORKER_PORT,
  '--ip',
  '127.0.0.1',
  '--inspector-port',
  INSPECTOR_PORT,
  '--show-interactive-dev-session=false',
  ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
];

const child = spawn(npx, args, { stdio: 'inherit', shell: isWindows, env: { ...process.env, CI: '1' } });
child.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
