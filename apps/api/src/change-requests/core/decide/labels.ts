// Labels (_plans/jev/jev-pilots-implementation.md 3.1): what a decision's answer is measured
// against, one `change_requests.decision_labels` row per (decision, question, source). Three sources,
// stored side by side and reported apart:
//
//   person  — a person's action at the moment the question was about (Phase 4's controls at a
//             park), or the operator at `pnpm decide:label`;
//   outcome — something that happened afterwards (the resumed step completed, the gate passed);
//   weak    — a regex's opinion (`RISKY_BASH`, Phase 6): agreement with a rule, not calibration.
//
// A label of the same question and source replaces the last one — except a person's, which is
// never replaced (the log's contract). A value need not be one of the question's options: a cancel
// at a park is stored as it happened, and the report counts such a label apart.
//
// Never throws: a label is bookkeeping beside a person's action, and the action never fails for it.

import { getLogger } from '../../../logger.js';

import { getDecisionLog, type LabelSource } from './ports/DecisionLog.port.js';
import type { DecidePurposeName } from './purposes.js';
import type { DecisionSubject } from './types.js';

export const LABEL_SOURCES: readonly LabelSource[] = ['person', 'outcome', 'weak'];

// The decision a label is for: by its id, or by the subject it was asked about.
export type LabelTarget =
  | { readonly decisionId: string }
  | { readonly purpose: DecidePurposeName; readonly subject: DecisionSubject };

export type LabelOutcome =
  | { readonly written: true; readonly decisionId: string }
  | {
      readonly written: false;
      // no_decision: nothing was asked about it; unknown_question: the decision has no such
      // question; person_kept: a person's label of that question stands; failed: the log failed.
      readonly reason: 'no_decision' | 'unknown_question' | 'person_kept' | 'failed';
    };

export async function labelDecision(
  target: LabelTarget,
  questionId: string,
  value: unknown,
  source: LabelSource,
  by: string,
  at: Date = new Date(),
): Promise<LabelOutcome> {
  try {
    const log = getDecisionLog();
    let decisionId: string;
    let questions: readonly { readonly id: string }[] | null = null;
    if ('decisionId' in target) {
      decisionId = target.decisionId;
    } else {
      const row = await log.bySubject(target.purpose, target.subject);
      if (row === null) return { written: false, reason: 'no_decision' };
      decisionId = row.id;
      questions = row.questions;
    }
    if (questions !== null && !questions.some((q) => q.id === questionId)) {
      return { written: false, reason: 'unknown_question' };
    }
    const { written } = await log.label({
      decisionId,
      questionId,
      source,
      value,
      labelledBy: by,
      labelledAt: at,
    });
    return written ? { written: true, decisionId } : { written: false, reason: 'person_kept' };
  } catch (error) {
    getLogger().warn({ questionId, source, err: error }, 'decide: label not written');
    return { written: false, reason: 'failed' };
  }
}
