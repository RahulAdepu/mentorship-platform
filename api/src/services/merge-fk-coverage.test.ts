import { describe, it, expect } from 'vitest';
import { createTestDb } from '../test-helpers';
import { USER_FK_RULES } from './merge';

/**
 * Fails when a migration adds a column that references users(id) without telling the account merge
 * what to do with it (api/src/services/merge.ts USER_FK_RULES, docs/ACCOUNT_MERGE.md "What moves").
 * Otherwise a new table could silently keep data on a merged-away account.
 */
describe('account merge covers every users foreign key', () => {
  it('has a rule for every table.column that references users(id)', async () => {
    const t = await createTestDb();
    const tables = (
      await t.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all<{ name: string }>()
    ).results.map((r) => r.name);
    const found: string[] = [];
    for (const table of tables) {
      const fks = (
        await t.db.prepare(`SELECT "table" AS target, "from" AS col FROM pragma_foreign_key_list(?)`).bind(table).all<{
          target: string;
          col: string;
        }>()
      ).results;
      for (const fk of fks) if (fk.target === 'users') found.push(`${table}.${fk.col}`);
    }
    t.close();

    expect(found.length).toBeGreaterThan(10);
    const unhandled = found.filter((key) => !USER_FK_RULES[key]);
    expect(unhandled, 'add these to USER_FK_RULES in api/src/services/merge.ts').toEqual([]);
    // Every non-optional rule still matches a real column (no stale entries).
    const stale = Object.entries(USER_FK_RULES)
      .filter(([key, rule]) => !rule.optional && !found.includes(key))
      .map(([key]) => key);
    expect(stale).toEqual([]);
  });
});
