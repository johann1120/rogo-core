// An Epic: the system first, then the change requests that build it, then the
// implementation plan in waves (decision 4; `high-level-design.md` for its
// altitude). It takes as many change requests as its plan needs, each naming
// its own kind, and its plan goes in the proposal's `epicPlan`.

import { z } from 'zod';

import { EPIC_PLAN_RULES } from '../gate/epic-plan.js';
import { crKindStated, SEVERAL_CHANGE_REQUESTS_RULES } from '../gate/proposal.js';
import type { GateFinding, GateRule } from '../gate/rules.js';

import type { IntakeKind, IntakeKindExample } from './kind.js';
import { settledDecisions } from './settled.js';

const WORDING: ReadonlyMap<string, string> = new Map([['Initiative', 'The Initiative it serves']]);

// Whether a text names a functional area by its id, as a whole word.
function namesArea(text: string, areaId: string): boolean {
  return text
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .includes(areaId);
}

// Every repository whose functional areas the Epic targets gets a change request, unless the
// functional areas it targets there are left out of scope: named in the plan's non-goals or a
// change request's scope.out — by the id the work item holds, or by what the map has made of it
// since (a rename's new id, any part of a split; functional-area-hierarchy 2.4).
const targetedRepositoriesCovered: GateRule = (proposal, ctx) => {
  if (ctx.targetedAreas === undefined || proposal.verdict.outcome !== 'proceed') return [];
  const withChangeRequest = new Set(proposal.changeRequests.map((cr) => cr.repositoryId));
  const outOfScope = [
    ...(proposal.epicPlan?.nonGoals ?? []),
    ...proposal.changeRequests.flatMap((cr) => cr.scope.out),
  ].join('\n');
  const uncovered = new Map<string, string[]>();
  for (const area of ctx.targetedAreas) {
    if (withChangeRequest.has(area.repositoryId)) continue;
    const now = (area.became ?? []).filter((id) => id !== area.functionalAreaId);
    if ([area.functionalAreaId, ...now].some((id) => namesArea(outOfScope, id))) continue;
    uncovered.set(area.repositoryId, [
      ...(uncovered.get(area.repositoryId) ?? []),
      now.length === 0 ? area.functionalAreaId : `${area.functionalAreaId} (now ${now.join(', ')})`,
    ]);
  }
  return [...uncovered].map(
    ([repositoryId, areas]): GateFinding => ({
      where: 'proposal',
      rule: 'epic_repository_uncovered',
      message: `The Epic targets ${areas.join(', ')} in repository ${repositoryId}, which has no change request. Propose one there, or leave the functional area out of scope: name it in the plan's nonGoals with the reason.`,
    }),
  );
};

// Its form settles no kind: each of its change requests names its own
// (`crKindStated`).
function eachChangeRequestNamesItsOwn(): undefined {
  return;
}

export const epicKind: IntakeKind = {
  kind: 'epic',
  promptSection: (workItem) =>
    [
      `## Shaping ${workItem.displayNumber}, an Epic`,
      '',
      'An Epic is a system of change: design the system first, then the change requests that build it, then the order they go in. All of it goes in epicPlan.',
      '1. The system: its goals and non-goals; its main components, each with its role, repository and functional area, new or changed; how they relate (who calls whom, and what flows between them); its entities, each with its meaning, lifecycle and the component that owns it; the contracts across repository lines, in domain terms; its design decisions, each with the alternatives weighed; quality: security, operations and cost, each saying something, if only "nothing changes"; its risks, each with its mitigation; and the rollout and migration shape.',
      '2. The change requests that implement it: each in one repository, any number per repository, each naming its kind. Every component is implemented by a change request and every change request implements a component. A contract is honoured by a change request on each side of it.',
      '3. The implementation plan, in waves: the change requests of a wave run side by side; what a change request comes after (after) is in an earlier wave.',
      "- Stay at the Epic's altitude: no file paths, class or function names, API or schema definitions, or code. Those are each change request's.",
      "- Every repository whose functional areas it targets gets a change request, unless that area is left out of scope in the plan's nonGoals, with the reason.",
      '- The design decisions that concern a change request are handed to it as decisions it inherits, and each contract it honours as a constraint.',
      '- An Epic takes one to eight change requests, as its plan needs; it never answers needs_epic.',
    ].join('\n'),
  // The high-level design its plan carries (_plans/high-level-design/plan.md, 3.2).
  blocks: ['high-level-design'],
  carried: (workItem) => settledDecisions(workItem, WORDING),
  // Its notes are its plan, which has a field of its own.
  notesSchema: z.object({}),
  gateRules: [
    ...SEVERAL_CHANGE_REQUESTS_RULES,
    ...EPIC_PLAN_RULES,
    crKindStated,
    targetedRepositoriesCovered,
  ],
  crKind: eachChangeRequestNamesItsOwn,
};

export const epicExample: IntakeKindExample = { notes: {}, plan: true };
