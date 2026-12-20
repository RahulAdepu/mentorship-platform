import { describe, expect, it } from 'vitest';
import { DEFAULT_PLATFORM_SETTINGS, TABLE_SCHEMAS } from '@/services/schema';
import sheetsRepoSource from '../../backend/gas/SheetsRepo.gs?raw';

function extractGasSchemas(): Record<string, { pk: string; headers: string[] }> {
  const match = sheetsRepoSource.match(/var SCHEMAS = (\{[\s\S]*?\n {2}\});/);
  if (!match || !match[1]) {
    throw new Error('Could not locate SCHEMAS block in backend/gas/SheetsRepo.gs');
  }
  return new Function(`"use strict"; return (${match[1]});`)() as Record<
    string,
    { pk: string; headers: string[] }
  >;
}

describe('Phase 3 — Data Layer Schema & Parity', () => {
  it('defines all 15 unique required tables with valid primary keys', () => {
    expect(TABLE_SCHEMAS).toHaveLength(15);

    const names = new Set<string>();
    const prefixes = new Set<string>();

    for (const schema of TABLE_SCHEMAS) {
      expect(names.has(schema.name)).toBe(false);
      names.add(schema.name);

      expect(schema.headers).toContain(schema.primaryKey);

      if (schema.idPrefix) {
        expect(prefixes.has(schema.idPrefix)).toBe(false);
        prefixes.add(schema.idPrefix);
      }
    }

    const audit = TABLE_SCHEMAS.find((t) => t.name === 'audit_logs');
    expect(audit?.appendOnly).toBe(true);
  });

  it('maintains exact column-for-column parity between TypeScript schema and GAS SheetsRepo.gs', () => {
    const gasSchemas = extractGasSchemas();
    expect(Object.keys(gasSchemas).sort()).toEqual(TABLE_SCHEMAS.map((t) => t.name).sort());

    for (const schema of TABLE_SCHEMAS) {
      const gas = gasSchemas[schema.name];
      expect(gas).toBeDefined();
      expect(gas?.pk).toBe(schema.primaryKey);
      expect(gas?.headers).toEqual([...schema.headers]);
    }
  });

  it('ships safe Saturday 9 AM–8 PM IST defaults and INVITE_ONLY signup', () => {
    expect(DEFAULT_PLATFORM_SETTINGS.registrationMode).toBe('INVITE_ONLY');
    expect(DEFAULT_PLATFORM_SETTINGS.windowStartHourIst).toBe(9);
    expect(DEFAULT_PLATFORM_SETTINGS.windowEndHourIst).toBe(20);
    expect([45, 60]).toContain(DEFAULT_PLATFORM_SETTINGS.defaultDurationMin);
    expect(DEFAULT_PLATFORM_SETTINGS.bufferMinutes).toBeGreaterThanOrEqual(0);
    expect(DEFAULT_PLATFORM_SETTINGS.defaultRubric.length).toBeGreaterThanOrEqual(3);
  });
});
