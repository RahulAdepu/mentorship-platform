// The pure decision rule for automatic interviewer assignment (shared/auto-assign.ts).
import { describe, expect, it } from 'vitest';
import { chooseInterviewer, isEligible, rankInterviewers, type InterviewerCandidate } from '../../shared/auto-assign';

const person = (over: Partial<InterviewerCandidate>): InterviewerCandidate => ({
  id: 'u1',
  fullName: 'Asha Rao',
  role: 'INTERVIEWER',
  status: 'ACTIVE',
  busyAtThatTime: false,
  upcomingInterviews: 0,
  ...over,
});

describe('who is eligible', () => {
  it('needs an active interviewer who is free', () => {
    expect(isEligible(person({}), false)).toBe(true);
    expect(isEligible(person({ status: 'SUSPENDED' }), false)).toBe(false);
    expect(isEligible(person({ status: 'INVITED' }), false)).toBe(false);
    expect(isEligible(person({ busyAtThatTime: true }), false)).toBe(false);
    expect(isEligible(person({ role: 'CANDIDATE' }), true)).toBe(false);
  });

  it('includes founders only when "Founders can interview" is on', () => {
    expect(isEligible(person({ role: 'FOUNDER' }), false)).toBe(false);
    expect(isEligible(person({ role: 'CO_FOUNDER' }), false)).toBe(false);
    expect(isEligible(person({ role: 'FOUNDER' }), true)).toBe(true);
    expect(isEligible(person({ role: 'CO_FOUNDER' }), true)).toBe(true);
  });
});

describe('who is picked', () => {
  it('prefers fewer upcoming interviews, then name, then id', () => {
    const ranked = rankInterviewers(
      [
        person({ id: 'c', fullName: 'Chen', upcomingInterviews: 2 }),
        person({ id: 'b2', fullName: 'Bilal', upcomingInterviews: 0 }),
        person({ id: 'a', fullName: 'Asha', upcomingInterviews: 1 }),
        person({ id: 'b1', fullName: 'Bilal', upcomingInterviews: 0 }),
      ],
      false,
    );
    expect(ranked.map((p) => p.id)).toEqual(['b1', 'b2', 'a', 'c']);
  });

  it('skips people who are not eligible and returns null when nobody is', () => {
    expect(chooseInterviewer([person({ busyAtThatTime: true }), person({ id: 'f', role: 'FOUNDER' })], false)).toBe(
      null,
    );
    expect(chooseInterviewer([], false)).toBe(null);
    expect(chooseInterviewer([person({ busyAtThatTime: true }), person({ id: 'free' })], false)?.id).toBe('free');
  });

  it('keeps extra fields on the people it returns', () => {
    const pick = chooseInterviewer([{ ...person({}), email: 'asha@example.com' }], false);
    expect(pick?.email).toBe('asha@example.com');
  });
});
