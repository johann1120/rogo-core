// The shape is the person's (_plans/intake-reruns-and-ask-about-intake.md, Phase 3): one change
// request or an Epic. The analyst's verdict only suggests it; the owner decides it, and once they
// have, the gate holds the analyst to it.
//
// A shape decision is an ordinary intake decision with a fixed id, `D-shape`, chosen `one` or
// `epic`. It is written as `owner` by the person's own act (`IntakeService.decideShape`), or by the
// analyst's `record_owner_shape` quoting the owner's words — then with the owner revision it was
// based on, so a submit after the owner wrote again is refused (decision 2). A later intake on the
// same work item carries it as `carried` (3.7), still binding. `record_decision` never writes it.

import type { GateFinding, GateRule } from './gate/rules.js';
import type { NewDecision } from './ports/IntakeStore.port.js';
import type { IntakeDecision } from './types.js';

export const SHAPE_DECISION_ID = 'D-shape';

export const OWNER_SHAPES = ['one', 'epic'] as const;
export type OwnerShape = (typeof OWNER_SHAPES)[number];

export function isOwnerShape(value: unknown): value is OwnerShape {
  return value === 'one' || value === 'epic';
}

type ShapeRow = Pick<IntakeDecision, 'id' | 'chosen' | 'source'>;

// The shape decision among an intake's decisions, when the owner's (or carried from an owner's).
export function shapeDecisionOf<T extends ShapeRow>(decisions: readonly T[]): T | undefined {
  return decisions.find(
    (d) =>
      d.id === SHAPE_DECISION_ID &&
      (d.source === 'owner' || d.source === 'carried') &&
      isOwnerShape(d.chosen),
  );
}

export function ownerShapeOf(decisions: readonly ShapeRow[]): OwnerShape | undefined {
  const decision = shapeDecisionOf(decisions);
  return decision !== undefined && isOwnerShape(decision.chosen) ? decision.chosen : undefined;
}

// The shape in words: "one change request", "an Epic".
export function shapeWords(shape: OwnerShape): string {
  return shape === 'one' ? 'one change request' : 'an Epic';
}

export function shapeDecision(
  shape: OwnerShape,
  source: 'owner' | 'carried',
  reason: string,
  basedOnRevision: number | null = null,
): NewDecision {
  return {
    id: SHAPE_DECISION_ID,
    decision: 'One change request or an Epic',
    chosen: shape,
    reason,
    source,
    basedOnRevision,
  };
}

// A shape the analyst recorded from the owner's words, and the owner wrote again since: the run
// that submits did not see it take the later words into account (decision 2). Only an analyst's
// record carries a revision; the person's own act and a carried one never go stale.
export function shapeIsStale(
  decision: Pick<IntakeDecision, 'source' | 'basedOnRevision'> | undefined,
  ownerRevision: number,
): boolean {
  return (
    decision?.source === 'owner' &&
    decision.basedOnRevision !== null &&
    ownerRevision > decision.basedOnRevision
  );
}

function finding(rule: string, message: string): GateFinding {
  return { where: 'proposal', rule, message };
}

// The gate's rule for a work item that takes one change request (`ONE_CHANGE_REQUEST_RULES`): an
// owner `one` refuses `needs_epic`, an owner `epic` refuses `proceed`. No owner shape: nothing.
export const ownerShapeRule: GateRule = (proposal, ctx) => {
  const findings: GateFinding[] = [];
  if (ctx.ownerShapeStale === true) {
    findings.push(
      finding(
        'owner_shape_stale',
        `The owner wrote after you recorded their shape (${SHAPE_DECISION_ID}). Read what they wrote: when their shape still holds, call record_owner_shape again quoting their words; then submit.`,
      ),
    );
  }
  const { outcome } = proposal.verdict;
  if (ctx.ownerShape === 'one' && outcome === 'needs_epic') {
    findings.push(
      finding(
        'owner_shape_one',
        `The owner decided one change request (${SHAPE_DECISION_ID}). Answer proceed with one change request in one of the work item's repositories (${ctx.workItemRepositoryIds.join(', ')}), covering every "Done when" line; say in its scope.out what else it would need.`,
      ),
    );
  }
  if (ctx.ownerShape === 'epic' && outcome === 'proceed') {
    findings.push(
      finding(
        'owner_shape_epic',
        `The owner decided this goes on as an Epic (${SHAPE_DECISION_ID}). Answer needs_epic with the change requests the Epic would need, each in its repository; the person then makes it an Epic.`,
      ),
    );
  }
  return findings;
};
