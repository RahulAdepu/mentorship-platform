import { describe, expect, it } from 'vitest';
import {
  USERNAME_SUGGESTION_COUNT,
  firstNameForUsername,
  pickUsernameSuggestions,
  usernameSuggestionPool,
} from '../../shared/username-suggestions';
import { USERNAME_MAX_LENGTH, validateUsername } from '../../shared/username';

/** A repeatable random source so a failure can be replayed. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('firstNameForUsername', () => {
  it.each([
    ['Ram Kumar', 'ram'],
    ['  shiva   prasad ', 'shiva'],
    ['José García', 'jose'],
    ['Zoë', 'zoe'],
    ["D'Souza Anil", 'dsouza'],
    ['Venkataramanan Iyer', 'venkatar'],
  ])('%j → %j', (full, first) => expect(firstNameForUsername(full)).toBe(first));

  it.each(['', '   ', 'A.', '李雷', 'راما', '1234'])('%j has no usable first name', (full) =>
    expect(firstNameForUsername(full)).toBeNull(),
  );
});

describe('usernameSuggestionPool', () => {
  it('every suggestion is a valid, lowercase, short username with underscores only', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const pool = usernameSuggestionPool(seed % 2 ? 'Ram Kumar' : 'Venkataramanan Iyer', seeded(seed));
      for (const name of [...pool.named, ...pool.random]) {
        expect(validateUsername(name), name).toBeNull();
        expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
        expect(name.length).toBeLessThanOrEqual(USERNAME_MAX_LENGTH);
        expect(name).not.toMatch(/__|_$/);
      }
    }
  });

  it('name-based ideas contain the first name; random ones do not', () => {
    const pool = usernameSuggestionPool('Ram Kumar', seeded(7));
    expect(pool.named.length).toBeGreaterThanOrEqual(USERNAME_SUGGESTION_COUNT);
    expect(pool.named.every((n) => n.includes('ram'))).toBe(true);
    expect(pool.random.length).toBeGreaterThanOrEqual(USERNAME_SUGGESTION_COUNT);
    expect(new Set([...pool.named, ...pool.random]).size).toBe(pool.named.length + pool.random.length);
  });

  it('a name with no usable letters gets random ideas only', () => {
    const pool = usernameSuggestionPool('李雷', seeded(3));
    expect(pool.named).toEqual([]);
    expect(pool.random.length).toBeGreaterThanOrEqual(USERNAME_SUGGESTION_COUNT * 2);
  });

  it('uses the DevOps and cloud words', () => {
    const all = Array.from({ length: 30 }, (_, i) => usernameSuggestionPool('Ram', seeded(i + 1)))
      .flatMap((p) => [...p.named, ...p.random])
      .join(' ');
    for (const word of ['k8s', 'kube', 'helm', 'pod', 'yaml', 'cloud', 'infra', 'pipeline', 'sre', 'terraform']) {
      expect(all, word).toContain(word);
    }
  });
});

describe('pickUsernameSuggestions', () => {
  it('gives six: three with the first name, then random ones, skipping taken names in any case', () => {
    const pool = {
      named: ['devops_ram', 'ram_on_k8s', 'kube_ram', 'ram_sre'],
      random: ['calm_pipeline', 'yaml_ninja', 'helm_pilot', 'zen_infra'],
    };
    expect(pickUsernameSuggestions(pool, new Set(['ram_on_k8s', 'yaml_ninja']))).toEqual([
      'devops_ram',
      'kube_ram',
      'ram_sre',
      'calm_pipeline',
      'helm_pilot',
      'zen_infra',
    ]);
  });

  it('fills from random ideas when name ideas run out, and from name ideas when random ones do', () => {
    expect(
      pickUsernameSuggestions(
        { named: ['ram_ops'], random: ['a_b1', 'c_d2', 'e_f3', 'g_h4', 'i_j5', 'k_l6'] },
        new Set(),
      ),
    ).toEqual(['ram_ops', 'a_b1', 'c_d2', 'e_f3', 'g_h4', 'i_j5']);
    expect(
      pickUsernameSuggestions({ named: ['r_1', 'r_2', 'r_3', 'r_4', 'r_5', 'r_6'], random: ['x_y1'] }, new Set()),
    ).toEqual(['r_1', 'r_2', 'r_3', 'x_y1', 'r_4', 'r_5']);
  });
});
