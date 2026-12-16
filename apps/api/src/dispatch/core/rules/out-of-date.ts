// Out of date (R13; _plans/initiatives-and-epics/detailed-design-stage4.md, 7c, "The findings").
// Pure: a function of the facts. For each open change request:
//
// - `landed`: a commit after its basis, in its own repository, changed files in a functional area
//   it declared or changed (the same, under it or above it). Commits of the change requests it
//   comes after are left out: they are the point of the chain. A basis no longer on the branch,
//   or a repository with no checkout, is `basis_unknown`, never guessed.
// - `plan_moved`: a version of its Epic's plan newer than the one it started under names it in
//   `affected` (only a rework writes that, 9b).
// - `functional_area_gone`: a functional area it declared is no longer in today's code map — not
//   as it is, and not as what a former id became (the CR keeps the id the analyst wrote; it
//   resolves through the central list's `formerly`, _plans/functional-areas/
//   functional-area-hierarchy.md, step 2.4). A map that cannot be trusted (`invalid`: unreadable
//   or broken) cannot say an id is gone, so it raises none.
//
// Only a started change request or a draft whose turn has come is judged; a waiting draft is
// listed with `waits`. A done one is never checked (it is not open).
//
// After the first of two overlapping change requests lands (_plans/functional-areas/
// functional-area-hierarchy.md, 5.5), `landed` is what flags the other:
// - a draft (one the hold released among them) is reported, and its brief's edit or its Epic's
//   rework suggested, but it never holds its start: it has no branch yet — its branch is cut at
//   start from the base as it is then, and its design reads that code (1.7, a released draft
//   starts fresh);
// - a started one (a pair let run together, or one the Dispatcher paused) is suggested the redo
//   of the step its judgement names, design when it names none (`LANDED_REDO_DEFAULT`). The
//   Dispatcher never redoes it: a person does. A change request it paused itself it does not
//   resume while `needsRedo` (`act.ts`, rule 2): a redo that takes main in records a new basis,
//   and nothing has landed since that.

import type { DispatchJudgement, DispatchProposal, OutOfDate, RedoTarget } from '@rogo/api-schemas';

import { judgeable, judgementKeyOf, landedFor } from '../design-currency/landed.js';
import {
  basisOf,
  type DispatchChangeRequest,
  type DispatchFacts,
  highLevelDesignOnly,
  sinceKeyOf,
} from '../facts/facts.js';
import { impactJudgementMatchesSource } from '../facts/impact-identity.js';
import { inCodeMap } from '../facts/meet.js';
import type { StoredJudgement } from '../ports/DispatchStore.port.js';

// The judgement of what landed, as the report shows it.
export function judgementFor(
  cr: DispatchChangeRequest,
  headSha: string,
  facts: DispatchFacts,
): DispatchJudgement {
  const none = { id: null, reason: null, redo: null, note: null, at: null };
  if (!judgeable(cr)) return { ...none, status: 'waits' };
  const sinceKey = judgementKeyOf(cr);
  const stored = (facts.judgements.get(cr.ref.id) ?? []).find(
    (j: StoredJudgement) =>
      j.sinceKey === sinceKey && j.headSha === headSha && impactJudgementMatchesSource(cr, j),
  );
  if (stored === undefined) {
    return {
      ...none,
      status: facts.judged.today >= facts.judged.max ? 'over_budget' : 'pending',
    };
  }
  return {
    id: stored.id,
    status: stored.verdict,
    reason: stored.reason,
    redo: stored.redo,
    note: stored.note,
    at: stored.createdAt.toISOString(),
  };
}

// The step a started one is asked to redo when its judgement names none (5.5): its design, which
// read the code that has since moved — since the design split (07), its detailed design, the last
// design step, which takes main in (_plans/mvp-rework/10-cr-orchestration.md, step 2).
export const LANDED_REDO_DEFAULT: RedoTarget = 'detailed_design';

// The step as the change request's frozen definition has it: one frozen before the design split
// has no `detailed_design` row (`resolveRedo` would refuse it), and one whose triage's depth skips
// it ran none (design-levels-adoption 9.4) — either way its design is its high-level design.
export function redoStepFor(
  cr: Pick<DispatchChangeRequest, 'preDesignSplit' | 'detailedDesignSkipped'>,
  step: RedoTarget,
): RedoTarget {
  return step === 'detailed_design' && highLevelDesignOnly(cr) ? 'high_level_design' : step;
}

// What landed proposes (5.5): a started one's redo of the step its judgement names, its design
// when it names none — carrying `from`, its judgement or the landed head while none is stored, so
// the redo updates from main and moves its basis past `head`; a draft's brief edit, or its Epic's
// rework when the judgement asks for the brief. A person sends it, never the Dispatcher.
function landedProposal(
  cr: DispatchChangeRequest,
  judgement: DispatchJudgement,
  head: string,
  epicDisplay: string | null,
): DispatchProposal {
  if (cr.ref.started) {
    return {
      kind: 'redo',
      changeRequestId: cr.ref.id,
      step: redoStepFor(cr, judgement.redo ?? LANDED_REDO_DEFAULT),
      from: judgement.id ?? head,
      note: null,
    };
  }
  if (judgement.redo === 'brief' && epicDisplay !== null) {
    return { kind: 'rework_plan', epicDisplay, judgementId: judgement.id };
  }
  return { kind: 'edit_brief', changeRequestId: cr.ref.id };
}

// What landed since its basis, or that its basis is unknown.
function landedFinding(
  cr: DispatchChangeRequest,
  facts: DispatchFacts,
  epicDisplayOf: (workItemId: string | null) => string | null,
): OutOfDate[] {
  const basis = basisOf(cr);
  const landed = facts.landed.get(cr.ref.id);
  if (landed !== undefined && 'unknown' in landed.result) {
    return [
      {
        kind: 'basis_unknown',
        key: `basis_unknown:${cr.ref.id}:${sinceKeyOf(basis)}`,
        changeRequest: cr.ref,
        basis,
        why: landed.result.unknown,
        proposes: null,
      },
    ];
  }
  const commits = landedFor(cr, facts) ?? [];
  const head = commits.at(-1)?.sha;
  if (head === undefined) return [];
  const judgement = judgementFor(cr, head, facts);
  return [
    {
      kind: 'landed',
      key: `landed:${cr.ref.id}:${head}`,
      changeRequest: cr.ref,
      basis,
      landed: commits,
      judgement,
      proposes: landedProposal(cr, judgement, head, epicDisplayOf(cr.ref.workItemId)),
    },
  ];
}

// A newer plan version whose `affected` names a started one.
function planMovedFindings(cr: DispatchChangeRequest): OutOfDate[] {
  if (!cr.ref.started) return [];
  return cr.planMoved.map((moved) => ({
    kind: 'plan_moved' as const,
    key: `plan_moved:${cr.ref.id}:${String(moved.version)}`,
    changeRequest: cr.ref,
    version: moved.version,
    what: moved.what,
    proposes: {
      kind: 'redo' as const,
      changeRequestId: cr.ref.id,
      step: null,
      from: null,
      note: moved.what,
    },
  }));
}

// A declared functional area no longer in today's code map, a former id resolved first
// (`inCodeMap`).
function goneFindings(cr: DispatchChangeRequest, facts: DispatchFacts): OutOfDate[] {
  const tree = facts.trees.get(cr.ref.repositoryId);
  if (tree?.hasCodeMap !== true || tree.invalid) return [];
  return cr.declared
    .filter((id) => !inCodeMap(tree, id))
    .map((id) => ({
      kind: 'functional_area_gone' as const,
      key: `functional_area_gone:${cr.ref.id}:${id}`,
      changeRequest: cr.ref,
      functionalAreaId: id,
      proposes: { kind: 'edit_functional_areas' as const, changeRequestId: cr.ref.id },
    }));
}

export function outOfDate(
  facts: DispatchFacts,
  epicDisplayOf: (workItemId: string | null) => string | null,
): OutOfDate[] {
  return facts.changeRequests.flatMap((cr) => [
    ...landedFinding(cr, facts, epicDisplayOf),
    ...planMovedFindings(cr),
    ...goneFindings(cr, facts),
  ]);
}
