import type { ChangeRequestStatus, CriterionScore, EvaluationOutcome } from '@/types/domain';

export const OUTCOME_LABELS: Record<EvaluationOutcome, string> = {
  STRONG_YES: 'Strong yes',
  YES: 'Yes',
  MAYBE: 'Maybe',
  NO: 'No',
  NEEDS_FOLLOWUP: 'Needs follow-up',
};

/** Mirrored in backend/gas/OpsService.gs. */
export const CHANGE_REQUEST_TRANSITIONS: Record<ChangeRequestStatus, readonly ChangeRequestStatus[]> = {
  PROPOSED: ['TRIAGED', 'REJECTED'],
  TRIAGED: ['IN_PROGRESS', 'REJECTED'],
  IN_PROGRESS: ['IN_REVIEW', 'TRIAGED'],
  IN_REVIEW: ['APPROVED', 'IN_PROGRESS', 'REJECTED'],
  APPROVED: ['DEPLOYED', 'IN_PROGRESS'],
  DEPLOYED: [],
  REJECTED: ['PROPOSED'],
};

interface RubricCriterion {
  id: string;
  label: string;
  maxScore: number;
}

/** Returns a readable problem, or null when the rubric can be saved. */
export function validateRubric(rubric: RubricCriterion[]): string | null {
  if (!Array.isArray(rubric) || rubric.length < 1 || rubric.length > 12) {
    return 'A rubric needs between 1 and 12 criteria.';
  }
  const ids = new Set<string>();
  for (const item of rubric) {
    if (!item || !/^[a-z0-9_]{2,40}$/.test(item.id) || ids.has(item.id)) {
      return 'Each criterion needs its own identifier.';
    }
    ids.add(item.id);
    if (String(item.label ?? '').trim().length < 2) return 'Each criterion needs a label.';
    if (!Number.isInteger(item.maxScore) || item.maxScore < 2 || item.maxScore > 10) {
      return 'The maximum score must be a whole number from 2 to 10.';
    }
  }
  return null;
}

/** Overall score on a common 0–5 scale, one decimal, whatever the criterion maximums are. */
export function overallScore(scores: CriterionScore[]): number {
  const max = scores.reduce((sum, s) => sum + s.maxScore, 0);
  if (max === 0) return 0;
  return Math.round((scores.reduce((sum, s) => sum + s.score, 0) / max) * 50) / 10;
}
