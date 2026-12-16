// How a plan review round reads in the gate history
// (_plans/gate-cycle-history.md): the verdict, and the comments that ask for
// something — must-fix and questions. The newest round (`full`) carries every
// comment as the reviewer wrote it.

import { countOf } from '@rogo/api-schemas/primitives';
import type {
  HistoryDigest,
  HistoryDigestContext,
  ReviewAsk,
  ReviewAskContext,
} from '../../structured-contract/contract.js';
import { factsOf, firstSentence, verdictWord } from '../../structured-contract/history-text.js';
import type { PanelItemRank } from '../../structured-contract/panel/consolidate-mode.js';
import { planReviewCommentAnchor, type SubmitPlanReviewInput } from './schema.js';

type PlanReviewComment = SubmitPlanReviewInput['comments'][number];

export function planReviewHistoryDigest(
  payload: SubmitPlanReviewInput,
  ctx: HistoryDigestContext,
): HistoryDigest {
  const asks = payload.comments.filter((c) => isAsk(c));
  const verdict = verdictWord(payload.verdict);
  const shown = ctx.detail === 'full' ? payload.comments : asks;
  return {
    headline: verdict,
    oneLine: asks.length === 0 ? verdict : `${verdict} (${countOf(asks.length, 'comment')})`,
    lines: shown.flatMap((c) => commentLines(c, ctx)),
  };
}

function commentLines(c: PlanReviewComment, ctx: HistoryDigestContext): string[] {
  const anchor = planReviewCommentAnchor(c) ?? 'plan';
  if (ctx.detail === 'digest') return [`- [${c.kind}] ${anchor} — ${firstSentence(c.comment)}`];
  return [`- [${c.kind}] ${anchor}`, ...factsOf(c.comment).map((fact) => `  ${fact}`)];
}

// A comment's kind on the `severity.md` scale (_plans/review-panels.md 1.3): a must-fix
// blocks, a question is major. A suggestion or a note_down is no ask, so it has no rank.
const COMMENT_RANK: Readonly<Record<PlanReviewComment['kind'], PanelItemRank | null>> = {
  must_fix: 'blocker',
  question: 'major',
  suggestion: null,
  note_down: null,
};

// A comment that asks something of the doer: a must-fix or a question. A suggestion asks for
// nothing, and a note_down is passed down to the level below, never sent back
// (design-levels-adoption 8.1).
function isAsk(c: { kind: string }): boolean {
  return c.kind !== 'suggestion' && c.kind !== 'note_down';
}

// What a plan review's rejection asks for (the gate comment ledger,
// _plans/jev/jev-pilots-implementation.md 5.1): each must-fix and question,
// anchored on its phase — a suggestion asks for nothing. Each keeps its
// comment's id, which the gate holds unique (a panel's items).
export function planReviewAsks(
  payload: SubmitPlanReviewInput,
  _ctx: ReviewAskContext,
): ReviewAsk[] {
  return payload.comments
    .filter((c) => isAsk(c))
    .map((c) => {
      const anchor = planReviewCommentAnchor(c) ?? 'plan';
      return {
        at: anchor,
        anchor,
        file: null,
        weight: c.kind,
        id: c.id,
        rank: COMMENT_RANK[c.kind],
        facts: factsOf(c.comment),
        evidence: [],
      };
    });
}
