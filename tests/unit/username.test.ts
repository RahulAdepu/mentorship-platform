import { describe, expect, it } from 'vitest';
import {
  BRAND_NAME_MESSAGE,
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
    ['ab', 'Usernames are 3–15 characters.'],
    ['a'.repeat(16), 'Usernames are 3–15 characters.'],
    ['1tony', 'Usernames must start with a letter.'],
    ['_tony', 'Usernames must start with a letter.'],
    ['tony-dev', 'Usernames can use only letters, digits and _.'],
    ['tony dev', 'Usernames can use only letters, digits and _.'],
    ['', 'Choose a username.'],
    ['   ', 'Choose a username.'],
  ])('%j is refused', (raw, message) => {
    expect(validateUsername(raw)).toBe(message);
  });

  it.each(['Tony_Dev', 'abc', 'a'.repeat(15), ' tony_dev ', 'R2d2'])('%j is accepted', (raw) => {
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

  it('a name someone already holds stays valid past 15 characters, in any casing; a new one does not', () => {
    expect(validateUsername('ananya_verma_dev1', 'ananya_verma_dev1')).toBeNull();
    expect(validateUsername('Ananya_Verma_Dev1', 'ananya_verma_dev1')).toBeNull();
    expect(validateUsername('ananya_verma_dev2', 'ananya_verma_dev1')).toBe('Usernames are 3–15 characters.');
  });

  it.each([
    'github',
    'GitHub',
    'git_hub',
    'github1',
    'Kubernetes',
    'k8s',
    'docker_42',
    'terraform',
    'helm',
    'aws',
    'AZURE',
  ])('%j is a bare brand name', (raw) => expect(validateUsername(raw)).toBe(BRAND_NAME_MESSAGE));

  it.each(['k8s_ram', 'github_ram', 'terraform_ram', 'helm_pilot', 'aws_ram', 'kube', 'cloud', 'devops_ram'])(
    '%j uses a brand or tool as part of a name and is allowed',
    (raw) => expect(validateUsername(raw)).toBeNull(),
  );

  it('a bare brand someone already holds may be saved again', () => {
    expect(validateUsername('Github', 'github')).toBeNull();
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
    expect(USERNAME_RULES_TEXT).toBe('3–15 characters: letters, digits and _, starting with a letter.');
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
