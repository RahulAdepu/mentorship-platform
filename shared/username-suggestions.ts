/**
 * DevOps- and cloud-flavoured username ideas (docs/USERNAMES.md "Suggestions"): "devops_ram", "ram_on_k8s",
 * "calm_pipeline". The Worker (GET /api/me/username/suggestions) and the local adapter both build them here and
 * leave out names that are taken. Every idea passes validateUsername, so a pick never fails on format.
 */
import { USERNAME_MAX_LENGTH, validateUsername } from './username';

export const USERNAME_SUGGESTION_COUNT = 6;
/** Of the six, how many use the person's first name (when they have a usable one). */
const NAMED_SHARE = 3;
/** Most letters of a first name used in an idea, so ideas stay short. */
const FIRST_NAME_MAX = 8;

/** Nicknames and general words; brand names appear only as part of a longer name. */
const TECH = [
  'k8s',
  'kube',
  'helm',
  'pod',
  'yaml',
  'cloud',
  'infra',
  'pipeline',
  'sre',
  'terraform',
  'devops',
  'gitops',
  'ops',
  'cluster',
  'deploy',
  'shell',
  'uptime',
  'cicd',
  'cron',
  'mesh',
  'bash',
  'node',
] as const;
const ROLES = ['pilot', 'ninja', 'captain', 'wizard', 'smith', 'ranger', 'builder', 'shipper', 'guru', 'chef', 'hero'];
const ADJECTIVES = [
  'brave',
  'calm',
  'swift',
  'steady',
  'bright',
  'rapid',
  'clever',
  'bold',
  'chill',
  'sharp',
  'lucky',
  'quiet',
  'cosmic',
  'sunny',
  'zen',
  'agile',
];

type Rng = () => number;
const pick = <T>(list: readonly T[], rng: Rng): T => list[Math.floor(rng() * list.length) % list.length]!;

/**
 * The first word of a full name as plain lowercase a–z ("José García" → "jose"), at most 8 letters, or null
 * when fewer than 2 letters are left (a name written in another script, an initial).
 */
export function firstNameForUsername(fullName: string): string | null {
  const first = (typeof fullName === 'string' ? fullName : '').trim().split(/\s+/)[0] ?? '';
  const letters = first
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .slice(0, FIRST_NAME_MAX);
  return letters.length >= 2 ? letters : null;
}

const NAMED_TEMPLATES: Array<(n: string, rng: Rng) => string> = [
  (n, r) => `${pick(TECH, r)}_${n}`,
  (n, r) => `${n}_${pick(TECH, r)}`,
  (n, r) => `${pick(ADJECTIVES, r)}_${n}`,
  (n) => `devops_${n}`,
  (n) => `${n}_on_k8s`,
  (n) => `${n}_ships_it`,
  (n) => `cloud_${n}`,
  (n) => `${n}_in_prod`,
  (n, r) => `${n}_the_${pick(ROLES, r)}`,
  // A short number keeps common names (many Rams) from running out of free ideas.
  (n, r) => `${n}_${pick(TECH, r)}${2 + Math.floor(r() * 98)}`,
];

const RANDOM_TEMPLATES: Array<(rng: Rng) => string> = [
  (r) => `${pick(ADJECTIVES, r)}_${pick(TECH, r)}`,
  (r) => `${pick(TECH, r)}_${pick(ROLES, r)}`,
  (r) => `${pick(ADJECTIVES, r)}_${pick(ROLES, r)}`,
];

function collect(make: () => string, target: number, seen: Set<string>): string[] {
  const out: string[] = [];
  for (let attempt = 0; out.length < target && attempt < target * 20; attempt++) {
    const idea = make();
    if (idea.length > USERNAME_MAX_LENGTH || seen.has(idea) || validateUsername(idea) !== null) continue;
    seen.add(idea);
    out.push(idea);
  }
  return out;
}

/**
 * More ideas than are shown, so some can be taken and six still remain: `named` use the first name (empty when
 * there is none), `random` do not. All are distinct, lowercase and valid.
 */
export function usernameSuggestionPool(
  fullName: string,
  rng: Rng = Math.random,
): { named: string[]; random: string[] } {
  const seen = new Set<string>();
  const first = firstNameForUsername(fullName);
  const named = first ? collect(() => pick(NAMED_TEMPLATES, rng)(first, rng), 12, seen) : [];
  const random = collect(() => pick(RANDOM_TEMPLATES, rng)(rng), 18, seen);
  return { named, random };
}

/**
 * Six ideas to show: up to three with the first name, then random ones, then more of either if one side ran out.
 * `taken` holds lowercase names already in use; they are skipped.
 */
export function pickUsernameSuggestions(
  pool: { named: string[]; random: string[] },
  taken: ReadonlySet<string>,
  count: number = USERNAME_SUGGESTION_COUNT,
): string[] {
  const free = (list: string[]) => list.filter((n) => !taken.has(n.toLowerCase()));
  const named = free(pool.named);
  const random = free(pool.random);
  const out = named.slice(0, NAMED_SHARE);
  out.push(...random.slice(0, count - out.length));
  if (out.length < count) out.push(...named.slice(NAMED_SHARE, NAMED_SHARE + count - out.length));
  return out;
}
