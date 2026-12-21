import { describe, expect, it } from 'vitest';
import { DEFAULT_PLATFORM_SETTINGS, TABLE_SCHEMAS } from '@/services/schema';

describe('Phase 3 — Data Layer Schema', () => {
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

  it('ships safe Saturday 9 AM–8 PM IST defaults and INVITE_ONLY signup', () => {
    expect(DEFAULT_PLATFORM_SETTINGS.registrationMode).toBe('INVITE_ONLY');
    expect(DEFAULT_PLATFORM_SETTINGS.windowStartHourIst).toBe(9);
    expect(DEFAULT_PLATFORM_SETTINGS.windowEndHourIst).toBe(20);
    expect([45, 60]).toContain(DEFAULT_PLATFORM_SETTINGS.defaultDurationMin);
    expect(DEFAULT_PLATFORM_SETTINGS.bufferMinutes).toBeGreaterThanOrEqual(0);
    expect(DEFAULT_PLATFORM_SETTINGS.defaultRubric.length).toBeGreaterThanOrEqual(3);
  });
});
