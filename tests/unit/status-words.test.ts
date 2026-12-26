import { describe, expect, it } from 'vitest';
import { humanize } from '@/features/shared/format';

// docs/GLOSSARY.md: statuses are shown as words, never as raw codes.
describe('humanize (status words)', () => {
  it.each([
    ['CANCELLED', 'Cancelled'],
    ['PENDING', 'Pending'],
    ['PRESENT', 'Present'],
    ['REJECTED', 'Rejected'],
    ['OPEN', 'Open'],
    ['FULL', 'Full'],
    ['CONFIRMED', 'Confirmed'],
    ['RESCHEDULED', 'Rescheduled'],
    ['WAITING', 'Waiting'],
    ['IN_PROGRESS', 'In progress'],
    ['DEAD_LETTER', 'Dead letter'],
    ['INVITED', 'Invited'],
  ])('%s → %s', (code, word) => {
    expect(humanize(code)).toBe(word);
  });

  it('uses the glossary word where sentence case of the code is not enough', () => {
    expect(humanize('NO_SHOW')).toBe('No-show');
    expect(humanize('COUNTERPARTY_ACCEPTED')).toBe('Accepted by other candidate');
    expect(humanize('NEEDS_FOLLOWUP')).toBe('Needs follow-up');
    expect(humanize('CO_FOUNDER')).toBe('Co-Founder');
  });
});
