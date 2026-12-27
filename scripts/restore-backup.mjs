#!/usr/bin/env node
// Turns a database backup (docs/BACKUPS.md) into a SQL file for `wrangler d1 execute --file`.
//
//   # from R2 (downloads into ./backup-<id>/ first; uses `wrangler r2 object get --remote`)
//   node scripts/restore-backup.mjs --bucket mentorship-backups-staging --env staging --id 2026-12-27T0400Z
//   # from a folder you already downloaded
//   node scripts/restore-backup.mjs --dir ./backup-2026-12-27T0400Z
//
// Options:
//   --out <file>        SQL file to write (default restore-<id>.sql)
//   --key-file <file>   file holding BACKUP_ENCRYPTION_KEY (or set the BACKUP_ENCRYPTION_KEY variable)
//   --force             skip the "target database must be empty" check (the schema check stays)
//   --local --persist-to <dir>   read R2 from a local wrangler state folder instead of --remote
//
// It verifies the manifest, every file's sha256, decrypts if needed and checks row counts. It never
// touches a database itself: it prints the wrangler command to run. Downloaded files and the SQL
// contain personal data: keep them private and delete them when done.
/* global process, console */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generateRestoreSql, readBackup } from './backup-restore-lib.mjs';

function parseArgs(argv) {
  const out = { force: false, local: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--dir') out.dir = next();
    else if (a === '--bucket') out.bucket = next();
    else if (a === '--env') out.env = next();
    else if (a === '--id') out.id = next();
    else if (a === '--out') out.out = next();
    else if (a === '--key-file') out.keyFile = next();
    else if (a === '--force') out.force = true;
    else if (a === '--local') out.local = true;
    else if (a === '--persist-to') out.persistTo = next();
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`Unknown option ${a}`);
  }
  return out;
}

function usage() {
  console.log(
    [
      'Usage:',
      '  node scripts/restore-backup.mjs --bucket <bucket> --env <dev|staging|production> --id <backup id> [--out file]',
      '  node scripts/restore-backup.mjs --dir <downloaded backup folder> [--out file]',
      'Options: --key-file <file>, --force, --local --persist-to <dir>. See docs/BACKUPS.md.',
    ].join('\n'),
  );
}

const ENV_FOLDER = {
  dev: 'development',
  development: 'development',
  staging: 'staging',
  prod: 'production',
  production: 'production',
};

function wranglerGet(args, objectPath, file) {
  const cmd = ['wrangler', 'r2', 'object', 'get', objectPath, '--file', file];
  if (args.local) {
    cmd.push('--local');
    if (args.persistTo) cmd.push('--persist-to', args.persistTo);
  } else {
    cmd.push('--remote');
  }
  const res = spawnSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', cmd, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0 || !existsSync(file)) {
    throw new Error(`Could not download ${objectPath}:\n${res.stderr || res.stdout}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || (!args.dir && !(args.bucket && args.id))) {
    usage();
    process.exit(args.help ? 0 : 1);
  }

  let dir = args.dir ? resolve(args.dir) : null;
  if (!dir) {
    const envFolder = ENV_FOLDER[args.env ?? ''];
    if (!envFolder) throw new Error('--env must be dev, staging or production.');
    if (!/^[0-9TZ-]+$/.test(args.id)) throw new Error('--id looks wrong (expected e.g. 2026-12-27T0400Z).');
    const prefix = `backups/${envFolder}/${args.id}/`;
    dir = resolve(`backup-${args.id}`);
    mkdirSync(dir, { recursive: true });
    console.log(`Downloading ${args.bucket}/${prefix} into ${dir}`);
    wranglerGet(args, `${args.bucket}/${prefix}manifest.json`, join(dir, 'manifest.json'));
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    for (const table of manifest.tables ?? []) {
      for (const f of table.files ?? []) {
        if (!/^[A-Za-z0-9_.-]+$/.test(f.name)) throw new Error(`Unexpected file name in manifest: ${f.name}`);
        wranglerGet(args, `${args.bucket}/${prefix}${f.name}`, join(dir, f.name));
      }
    }
  }

  const manifestPath = join(dir, 'manifest.json');
  if (!existsSync(manifestPath))
    throw new Error(`No manifest.json in ${dir}: the backup is incomplete or the path is wrong.`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const keyBase64 = args.keyFile ? readFileSync(args.keyFile, 'utf8').trim() : process.env.BACKUP_ENCRYPTION_KEY;

  const tables = await readBackup(
    manifest,
    async (name) => {
      if (!/^[A-Za-z0-9_.-]+$/.test(name)) throw new Error(`Unexpected file name in manifest: ${name}`);
      return readFileSync(join(dir, name));
    },
    { keyBase64 },
  );
  const sql = generateRestoreSql(manifest, tables, { force: args.force });
  const out = resolve(args.out ?? `restore-${manifest.id}.sql`);
  writeFileSync(out, sql, 'utf8');

  console.log(
    `\nVerified backup ${manifest.id} (${manifest.environment}, schema ${manifest.schemaVersion ?? 'unknown'}):`,
  );
  for (const t of tables) console.log(`  ${t.name.padEnd(28)} ${String(t.data.length).padStart(7)} rows`);
  console.log(`\nWrote ${out}`);
  console.log(
    [
      '',
      'Next (see docs/BACKUPS.md "Restore"):',
      '  1. Create a FRESH database and apply migrations up to the backup schema version, e.g.',
      '       npx wrangler d1 create mentorship-restore-test',
      '       npx wrangler d1 migrations apply mentorship-restore-test --remote   (with a config entry for it)',
      `  2. npx wrangler d1 execute <that database> --remote --file "${out}"`,
      '  3. Check counts, then point the Worker at it (or copy what you need).',
      `  4. Delete "${out}"${args.dir ? '' : ` and "${dir}"`}: they contain personal data.`,
    ].join('\n'),
  );
}

main().catch((err) => {
  console.error(`restore-backup: ${err.message}`);
  process.exit(1);
});
