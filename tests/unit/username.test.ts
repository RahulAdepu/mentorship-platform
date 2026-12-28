import { describe, expect, it } from 'vitest';
import {
  USERNAME_RULES_TEXT,
  formatHandle,
  isReservedUsername,
  normalizeUsername,
  usernameChangeableAt,
  usernameTooSoonMessage,
  validateUsername,
} from '../../shared/username';

describe('validateUsername', () => {
  it.each([
    ['ab', 'Usernames are 3–20 characters.'],
    ['a'.repeat(21), 'Usernames are 3–20 characters.'],
    ['1tony', 'Usernames must start with a letter.'],
    ['_tony', 'Usernames must start with a letter.'],
    ['tony-dev', 'Usernames can use only letters, digits and _.'],
    ['tony dev', 'Usernames can use only letters, digits and _.'],
    ['', 'Choose a username.'],
    ['   ', 'Choose a username.'],
  ])('%j is refused', (raw, message) => {
    expect(validateUsername(raw)).toBe(message);
  });

  it.each(['Tony_Dev', 'abc', 'a'.repeat(20), ' tony_dev ', 'R2d2'])('%j is accepted', (raw) => {
    expect(validateUsername(raw)).toBeNull();
  });

  it.each(['Admin', 'admin', 'administrator', 'support_team', 'Supporter', 'adminx', 'staff', 'FOUNDER', 'cofounder'])(
    '%j is reserved',
    (raw) => {
      expect(isReservedUsername(raw)).toBe(true);
      expect(validateUsername(raw)).toBe('That username is reserved. Choose another.');
    },
  );

  it.each([
    'co_founder',
    'interviewer',
    'mentor',
    'system',
    'root',
    'null',
    'undefined',
    'anonymous',
    'another_candidate',
  ])('%j is reserved', (raw) => expect(isReservedUsername(raw)).toBe(true));

  it.each(['me', 'you'])('%j is reserved (and too short)', (raw) => expect(isReservedUsername(raw)).toBe(true));

  it.each(['tony_dev', 'adm', 'supreme', 'mentorship'])('%j is not reserved', (raw) => {
    expect(isReservedUsername(raw)).toBe(false);
  });

  it('a non-string is treated as empty', () => {
    expect(validateUsername(undefined as unknown as string)).toBe('Choose a username.');
  });
});

describe('normalizeUsername and formatHandle', () => {
  it('trims and keeps the casing', () => {
    expect(normalizeUsername('  Tony_Dev ')).toBe('Tony_Dev');
  });

  it('formats a handle, or Booked without one', () => {
    expect(formatHandle('tony_dev')).toBe('@tony_dev');
    expect(formatHandle(null)).toBe('Booked');
    expect(formatHandle(undefined)).toBe('Booked');
    expect(formatHandle('')).toBe('Booked');
  });

  it('has a rules sentence for the form', () => {
    expect(USERNAME_RULES_TEXT).toMatch(/3–20/);
  });
});

describe('the 30-day rule', () => {
  const now = new Date('2026-12-27T10:00:00.000Z');

  it('is open when never changed or the 30 days are over', () => {
    expect(usernameChangeableAt(null, now)).toBeNull();
    expect(usernameChangeableAt('2026-11-27T09:59:59.000Z', now)).toBeNull();
  });

  it('gives the date 30 days after the last change', () => {
    expect(usernameChangeableAt('2026-12-27T09:00:00.000Z', now)).toBe('2027-01-26T09:00:00.000Z');
  });

  it('words the refusal with the IST date', () => {
    expect(usernameTooSoonMessage('2027-01-26T09:00:00.000Z')).toBe(
      'You can change your username again on Jan 26, 2027.',
    );
    // 20:00 UTC is already the next day in IST.
    expect(usernameTooSoonMessage('2027-01-26T20:00:00.000Z')).toBe(
      'You can change your username again on Jan 27, 2027.',
    );
  });
});
