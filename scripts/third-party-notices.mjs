// Writes THIRD_PARTY_NOTICES.md from package-lock.json: every installed package with its version and
// declared license, split into what ships to users (runtime) and what is only used to build and test.
// No dependencies; run with `npm run notices` after changing packages.
/* global URL, console */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const lock = JSON.parse(readFileSync(`${root}package-lock.json`, 'utf8'));
const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
const direct = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);

const rows = new Map();
for (const [path, info] of Object.entries(lock.packages ?? {})) {
  if (!path.startsWith('node_modules/') || info.link) continue;
  const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
  const key = `${name}@${info.version}`;
  if (rows.has(key)) continue;
  rows.set(key, {
    name,
    version: info.version ?? '',
    license: info.license ?? 'UNKNOWN (see package)',
    runtime: !info.dev && !info.devOptional,
    direct: direct.has(name),
  });
}

const sorted = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const table = (list) =>
  [
    '| Package | Version | License | Direct |',
    '| ------- | ------- | ------- | ------ |',
    ...list.map((r) => `| ${r.name} | ${r.version} | ${r.license.replace(/\|/g, '/')} | ${r.direct ? 'yes' : ''} |`),
  ].join('\n');

const runtime = sorted.filter((r) => r.runtime);
const tooling = sorted.filter((r) => !r.runtime);
const counts = {};
for (const r of sorted) counts[r.license] = (counts[r.license] ?? 0) + 1;
const summary = Object.entries(counts)
  .sort((a, b) => b[1] - a[1])
  .map(([l, n]) => `| ${l.replace(/\|/g, '/')} | ${n} |`)
  .join('\n');

const out = `# Third-party notices

This application is proprietary (see [LICENSE](LICENSE)); it is built with the open-source packages listed
below. Each package is licensed by its authors under the license shown, and that license (not this
project's LICENSE) governs the package. Full license texts are in each package's folder under
\`node_modules/\` and on its npm page.

Generated from \`package-lock.json\` by \`npm run notices\` (scripts/third-party-notices.mjs). Do not edit by
hand; regenerate after adding, removing or upgrading packages.

## Licenses at a glance

| License | Packages |
| ------- | -------- |
${summary}

## Shipped to users or deployed (${runtime.length})

Packages in the production dependency tree: bundled into the web app or used by the API.

${table(runtime)}

## Build, test and deployment tooling only (${tooling.length})

Used on the developer's machine and in CI; not shipped to users.

${table(tooling)}
`;

writeFileSync(`${root}THIRD_PARTY_NOTICES.md`, out);
console.log(`THIRD_PARTY_NOTICES.md: ${runtime.length} runtime, ${tooling.length} tooling packages`);
