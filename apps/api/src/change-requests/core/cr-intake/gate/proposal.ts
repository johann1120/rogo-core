// The rules across the proposal (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "The gate" → "Across the proposal"), and the rule groups a kind
// takes by how many change requests it makes. Nothing here names a kind: a
// kind picks the group that fits it (`kinds/`).

import { type Proposal, type ProposedChangeRequest, schemaIssuesOf } from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';

import { ownerShapeRule } from '../shape.js';

import type { GateFinding, GateRule } from './rules.js';

const PROPOSAL = 'proposal';
const PLAN = 'plan';

function finding(where: string, rule: string, message: string): GateFinding {
  return { where, rule, message };
}

function list(ids: Iterable<string>): string {
  return [...ids].join(', ');
}

function isAre(count: number): string {
  return count === 1 ? 'is' : 'are';
}

// ── "Done when" coverage ───────────────────────────────────────────────────

// A "Done when" line named in a text: DW1, DW12.
const DONE_WHEN_ID = /\bDW[1-9]\d*\b/g;

export function doneWhenIdsIn(text: string | undefined): string[] {
  return text === undefined ? [] : [...text.matchAll(DONE_WHEN_ID)].map((match) => match[0]);
}

// The lines a change request's `scope.out` names. A line is out of scope only
// with its reason, so an entry that is the id and nothing else is kept apart:
// the finding can say what is missing.
function outOfScope(cr: ProposedChangeRequest): { reasoned: string[]; bare: string[] } {
  const reasoned: string[] = [];
  const bare: string[] = [];
  for (const entry of cr.scope.out) {
    const ids = doneWhenIdsIn(entry);
    if (ids.length === 0) continue;
    const rest = entry.replaceAll(DONE_WHEN_ID, ' ');
    (/[a-z]{3,}/i.test(rest) ? reasoned : bare).push(...ids);
  }
  return { reasoned, bare };
}

// What one change request says about the "Done when" lines: the lines its
// requirements derive from, and the ones its scope.out leaves out.
interface LinesOfCr {
  derived: Set<string>;
  out: { reasoned: string[]; bare: string[] };
}

function linesOf(cr: ProposedChangeRequest): LinesOfCr {
  return {
    derived: new Set(cr.requirements.flatMap((r) => doneWhenIdsIn(r.derivedFrom))),
    out: outOfScope(cr),
  };
}

// The lines one change request names that the intake did not freeze, and a
// `covers` that differs from what its requirements derive from.
function crLineFindings(
  cr: ProposedChangeRequest,
  { derived, out }: LinesOfCr,
  frozen: ReadonlySet<string>,
): GateFinding[] {
  const findings: GateFinding[] = [];
  const unknown = new Set(
    [...cr.covers, ...derived, ...out.reasoned, ...out.bare].filter((id) => !frozen.has(id)),
  );
  if (unknown.size > 0) {
    const theLines = frozen.size > 0 ? list(frozen) : 'none';
    findings.push(
      finding(
        cr.key,
        'done_when_unknown',
        `${list(unknown)} ${isAre(unknown.size)} not a "Done when" line of the work item (its lines are ${theLines}). Name the lines as they were numbered when the intake started.`,
      ),
    );
  }
  const notListed = [...derived].filter((id) => frozen.has(id) && !cr.covers.includes(id));
  const notDerived = cr.covers.filter((id) => frozen.has(id) && !derived.has(id));
  const parts = [
    ...(notListed.length > 0
      ? [`Its requirements derive from ${list(notListed)}, which covers does not list.`]
      : []),
    ...(notDerived.length > 0
      ? [`covers lists ${list(notDerived)}, which no requirement of it derives from (derivedFrom).`]
      : []),
  ];
  if (parts.length > 0) {
    findings.push(
      finding(
        cr.key,
        'covers_mismatch',
        `${parts.join(' ')} covers lists exactly the lines its requirements derive from.`,
      ),
    );
  }
  return findings;
}

// Decision 9: every line is the source of a requirement in some change
// request, or out of scope with a reason. A change request's `covers` is what
// the work item's link records, so it must say exactly what its requirements
// derive from: a line listed and delivered by nothing would read as done.
const doneWhenCoverage: GateRule = (proposal, ctx) => {
  const frozen = new Set(ctx.doneWhen.map((line) => line.id));
  const each = proposal.changeRequests.map((cr) => ({ cr, lines: linesOf(cr) }));
  const findings = each.flatMap(({ cr, lines }) => crLineFindings(cr, lines, frozen));

  // Only a proposal that would be approved has to deliver every line.
  if (proposal.verdict.outcome !== 'proceed') return findings;
  const delivered = new Set(each.flatMap(({ lines }) => [...lines.derived, ...lines.out.reasoned]));
  const outBare = new Set(each.flatMap(({ lines }) => lines.out.bare));
  const uncovered = ctx.doneWhen.filter((line) => !delivered.has(line.id));
  if (uncovered.length === 0) return findings;
  const bare = uncovered.filter((line) => outBare.has(line.id)).map((line) => line.id);
  const named = uncovered.map((line) => `${line.id} ("${truncate(line.text, 80)}")`);
  const noReason =
    bare.length > 0
      ? ` ${list(bare)} ${isAre(bare.length)} named in scope.out without a reason: say why it is left out.`
      : '';
  findings.push(
    finding(
      PROPOSAL,
      'done_when_uncovered',
      `Every "Done when" line is the derivedFrom of a requirement in some change request, or named in a scope.out entry with its reason. Not covered: ${named.join(', ')}.${noReason}`,
    ),
  );
  return findings;
};

// ── The conversation: questions and decisions ──────────────────────────────

// A question named in an open question's text: "Q3: which currency…".
const QUESTION_ID = /\bQ[1-9]\d*\b/g;

const questionsAccounted: GateRule = (proposal, ctx) => {
  const answered = new Set(
    proposal.decisions.map((d) => d.questionId).filter((id): id is string => id !== undefined),
  );
  const named = new Set(
    proposal.changeRequests.flatMap((cr) =>
      cr.openQuestions.flatMap((q) => [...q.question.matchAll(QUESTION_ID)].map((m) => m[0])),
    ),
  );
  const unaccounted = ctx.askedQuestionIds.filter((id) => !answered.has(id) && !named.has(id));
  if (unaccounted.length === 0) return [];
  return [
    finding(
      PROPOSAL,
      'question_unaccounted',
      `Every question asked lands in decisions (a decision with its questionId) or in a change request's openQuestions (an open question that names it: "Q3: …"). Unaccounted: ${list(unaccounted)}.`,
    ),
  ];
};

const decisionsPresent: GateRule = (proposal, ctx) => {
  const present = new Set(proposal.decisions.map((d) => d.id));
  const missing = ctx.recordedDecisionIds.filter((id) => !present.has(id));
  if (missing.length === 0) return [];
  return [
    finding(
      PROPOSAL,
      'decision_missing',
      `decisions holds every decision recorded in the session. Missing: ${list(missing)}.`,
    ),
  ];
};

// ── The change requests: keys, order, repositories ─────────────────────────

const keysDense: GateRule = (proposal) => {
  const keys = proposal.changeRequests.map((cr) => cr.key);
  if (keys.every((key, index) => key === `C${String(index + 1)}`)) return [];
  return [
    finding(
      PROPOSAL,
      'keys_not_dense',
      `Number the change requests C1, C2 … in the order proposed, each once (got ${list(keys)}).`,
    ),
  ];
};

// Every cycle in "comes after", each once, as the path that closes it.
function cyclesIn(graph: ReadonlyMap<string, string[]>): string[][] {
  const state = new Map<string, 'visiting' | 'done'>();
  const seen = new Set<string>();
  const found: string[][] = [];
  const visit = (node: string, path: string[]): void => {
    state.set(node, 'visiting');
    for (const next of graph.get(node) ?? []) {
      const reached = state.get(next);
      if (reached === 'visiting') {
        const cycle = [...path.slice(path.indexOf(next)), next];
        const id = [...new Set(cycle)].toSorted((a, b) => a.localeCompare(b)).join(',');
        if (!seen.has(id)) {
          seen.add(id);
          found.push(cycle);
        }
      } else if (reached === undefined) {
        visit(next, [...path, next]);
      }
    }
    state.set(node, 'done');
  };
  for (const node of graph.keys()) if (!state.has(node)) visit(node, [node]);
  return found;
}

const afterOrder: GateRule = (proposal) => {
  const keys = new Set(proposal.changeRequests.map((cr) => cr.key));
  const findings: GateFinding[] = [];
  const graph = new Map<string, string[]>();
  for (const cr of proposal.changeRequests) {
    const unknown = cr.after.filter((key) => !keys.has(key) || key === cr.key);
    if (unknown.length > 0) {
      findings.push(
        finding(
          cr.key,
          'after_unknown',
          `after names ${list(unknown)}, which ${isAre(unknown.length)} not another change request of this proposal. Name only the keys it comes after.`,
        ),
      );
    }
    graph.set(
      cr.key,
      cr.after.filter((key) => keys.has(key) && key !== cr.key),
    );
  }
  for (const cycle of cyclesIn(graph)) {
    findings.push(
      finding(
        PROPOSAL,
        'after_cycle',
        `after goes round in a circle: ${cycle.join(' comes after ')}. The order runs one way; break the circle.`,
      ),
    );
  }
  return findings;
};

// A change request goes in one of the work item's repositories: its product's. A
// `needs_epic` verdict proposes what the Epic would need, which may be a
// repository of another product of the customer's.
const repositories: GateRule = (proposal, ctx) => {
  const needsEpic = proposal.verdict.outcome === 'needs_epic';
  const allowed = needsEpic ? ctx.customerRepositoryIds : ctx.workItemRepositoryIds;
  return proposal.changeRequests
    .filter((cr) => !allowed.includes(cr.repositoryId))
    .map((cr) =>
      finding(
        cr.key,
        'repository_outside',
        needsEpic
          ? `Its repository ${cr.repositoryId} is not one of the customer's. Put it in one of them: ${list(allowed)}.`
          : `Its repository ${cr.repositoryId} is not one of the work item's. Put it in one of them: ${list(allowed)}.`,
      ),
    );
};

// ── The verdict ────────────────────────────────────────────────────────────

const NOTHING_TO_BUILD: ReadonlySet<string> = new Set(['duplicate_of', 'reject', 'defer']);

const verdictShape: GateRule = (proposal) => {
  const { outcome, duplicateOf } = proposal.verdict;
  const findings: GateFinding[] = [];
  const count = proposal.changeRequests.length;
  if (NOTHING_TO_BUILD.has(outcome) && count > 0) {
    findings.push(
      finding(
        PROPOSAL,
        'verdict_has_change_requests',
        `A ${outcome} verdict proposes no change requests (got ${String(count)}). Leave changeRequests empty, or answer proceed.`,
      ),
    );
  }
  const named =
    (duplicateOf?.workItem?.trim() ?? '') !== '' || duplicateOf?.changeRequest !== undefined;
  if (outcome === 'duplicate_of' && !named) {
    findings.push(
      finding(
        PROPOSAL,
        'duplicate_of_names_nothing',
        'A duplicate_of verdict names what it duplicates: verdict.duplicateOf.workItem (a work item, "RQ-11") or verdict.duplicateOf.changeRequest (a change request\'s repositoryId and number).',
      ),
    );
  }
  return findings;
};

export const PROPOSAL_RULES: GateRule[] = [
  doneWhenCoverage,
  questionsAccounted,
  decisionsPresent,
  keysDense,
  afterOrder,
  repositories,
  verdictShape,
];

// ── Rule groups a kind takes ───────────────────────────────────────────────

// A work item that takes exactly one change request. When it needs several,
// its verdict is `needs_epic` with the ones it would need — a suggestion: the
// person makes it an Epic (decision 4), or keeps it as one (`D-shape`, which
// `ownerShapeRule` holds the verdict to).
const oneChangeRequest: GateRule = (proposal) => {
  const { outcome } = proposal.verdict;
  const count = proposal.changeRequests.length;
  const findings: GateFinding[] = [];
  if (outcome === 'proceed' && count !== 1) {
    findings.push(
      finding(
        PROPOSAL,
        'change_request_count',
        `This work item takes exactly one change request (got ${String(count)}). Propose one; when the work honestly needs several, answer needs_epic with the ones it would need.`,
      ),
    );
  }
  if (outcome === 'needs_epic' && count < 2) {
    findings.push(
      finding(
        PROPOSAL,
        'needs_epic_count',
        `A needs_epic verdict proposes the two or more change requests the work would need (got ${String(count)}). When one change request does it, answer proceed.`,
      ),
    );
  }
  if (proposal.epicPlan !== undefined) {
    findings.push(
      finding(
        PLAN,
        'epic_plan_unexpected',
        'Only an Epic has a plan. Remove epicPlan; when the work needs one, answer needs_epic.',
      ),
    );
  }
  return findings;
};

export const ONE_CHANGE_REQUEST_RULES: GateRule[] = [oneChangeRequest, ownerShapeRule];

// A work item that takes as many change requests as its plan needs, with the
// plan that links them.
const severalChangeRequests: GateRule = (proposal) => {
  const { outcome } = proposal.verdict;
  const count = proposal.changeRequests.length;
  const findings: GateFinding[] = [];
  if (outcome === 'proceed' && (count < 1 || count > 8)) {
    findings.push(
      finding(
        PROPOSAL,
        'change_request_count',
        `Propose between one and eight change requests (got ${String(count)}).`,
      ),
    );
  }
  if (outcome === 'needs_epic') {
    findings.push(
      finding(
        PROPOSAL,
        'needs_epic_not_allowed',
        'This work item is an Epic already: it takes as many change requests as its plan needs. Propose them with proceed.',
      ),
    );
  }
  if (outcome === 'proceed' && proposal.epicPlan === undefined) {
    findings.push(
      finding(
        PLAN,
        'epic_plan_missing',
        "An Epic's proposal carries its plan: goals, components, how they relate, entities, contracts, design decisions, quality, risks, rollout, and the waves. Add epicPlan.",
      ),
    );
  }
  return findings;
};

export const SEVERAL_CHANGE_REQUESTS_RULES: GateRule[] = [severalChangeRequests];

// For a kind whose form does not settle the change request's kind for it:
// each change request says its own, so nothing downstream guesses it.
export const crKindStated: GateRule = (proposal) =>
  proposal.changeRequests
    .filter((cr) => cr.kind === undefined)
    .map((cr) =>
      finding(
        cr.key,
        'cr_kind_missing',
        'Name its kind: feature, change, bug or chore. When the form settled a type, use it.',
      ),
    );

// A kind's own notes, checked by its schema. The notes describe how the work
// was shaped, so a verdict that shapes nothing owes none.
export function notesRule(schema: z.ZodType): GateRule {
  return (proposal) => {
    if (NOTHING_TO_BUILD.has(proposal.verdict.outcome)) return [];
    const parsed = schema.safeParse(proposal.notes);
    if (parsed.success) return [];
    const issues = schemaIssuesOf(parsed.error, { separator: '; ', under: 'notes' });
    return [
      finding(
        PROPOSAL,
        'notes_invalid',
        `The notes do not match what this work item's notes hold: ${issues}.`,
      ),
    ];
  };
}

// The repositories the proposal's change requests are in, each once.
export function proposalRepositoryIds(proposal: Proposal): string[] {
  return [...new Set(proposal.changeRequests.map((cr) => cr.repositoryId))];
}
