// How a code review round reads in the gate history (_plans/gate-cycle-history.md):
// the verdict and each finding as `[severity] file:line — what`. In the newest
// round (`full`) every fact of every finding, as the reviewer wrote it. A
// finding the L3 refuter killed is marked and is not an ask.

import { countOf } from '@rogo/api-schemas/primitives';
import type {
  HistoryDigest,
  HistoryDigestContext,
  ReviewAsk,
  ReviewAskContext,
} from '../../structured-contract/contract.js';
import { factsOf, firstSentence, verdictWord } from '../../structured-contract/history-text.js';
import type { PanelItemRank } from '../../structured-contract/panel/consolidate-mode.js';
import type { CodeReviewFinding, CodeReviewPayload } from './schema.js';

export function codeReviewHistoryDigest(
  payload: CodeReviewPayload,
  ctx: HistoryDigestContext,
): HistoryDigest {
  const refuted = payload.findings.filter((f) => ctx.refutedIds.has(f.id)).length;
  const allRefuted =
    payload.verdict !== 'approve' &&
    payload.findings.length > 0 &&
    refuted === payload.findings.length;
  const verdict = allRefuted ? 'approved after refutation' : verdictWord(payload.verdict);
  const refutedNote = refuted > 0 ? `, ${String(refuted)} refuted` : '';
  const counted =
    payload.findings.length === 0
      ? ''
      : ` (${countOf(payload.findings.length, 'finding')}${refutedNote})`;
  return {
    headline: verdict,
    oneLine: `${verdict}${counted}`,
    lines: payload.findings.flatMap((f) => findingLines(f, ctx)),
  };
}

function findingLines(f: CodeReviewFinding, ctx: HistoryDigestContext): string[] {
  const refuted = ctx.refutedIds.has(f.id) ? ' (refuted)' : '';
  const cite = `${f.file}:${String(f.line)}`;
  if (ctx.detail === 'digest') {
    return [`- [${f.severity}] ${cite} — ${firstSentence(f.finding)}${refuted}`];
  }
  return [
    `- [${f.severity}] ${cite} (${f.category}, ${f.verification})${refuted}`,
    ...factsOf(f.finding).map((fact) => `  ${fact}`),
    ...factsOf(f.evidence).map((fact) => `  evidence: ${fact}`),
  ];
}

// A finding's severity on the `severity.md` scale (_plans/review-panels.md 1.3): the code
// review's own words for the same four rungs.
const SEVERITY_RANK: Readonly<Record<CodeReviewFinding['severity'], PanelItemRank>> = {
  blocking: 'blocker',
  major: 'major',
  minor: 'minor',
  nit: 'note',
};

// What a code review's rejection asks for (the gate comment ledger,
// _plans/jev/jev-pilots-implementation.md 5.1): every finding the L3 refuter
// left standing, keyed on its file — a revision moves lines — with the quoted
// code and the reviewer's evidence beside it. Each keeps its finding's id,
// which the gate holds unique (a panel's items).
export function codeReviewAsks(payload: CodeReviewPayload, ctx: ReviewAskContext): ReviewAsk[] {
  return payload.findings
    .filter((f) => !ctx.refutedIds.has(f.id))
    .map((f) => ({
      at: `${f.file}:${String(f.line)}`,
      anchor: f.file,
      file: f.file,
      weight: f.severity,
      id: f.id,
      rank: SEVERITY_RANK[f.severity],
      facts: factsOf(f.finding),
      evidence: [
        ...(f.quote.trim() === '' ? [] : [`quoted: ${f.quote}`]),
        ...factsOf(f.evidence).map((fact) => `evidence: ${fact}`),
      ],
    }));
}
