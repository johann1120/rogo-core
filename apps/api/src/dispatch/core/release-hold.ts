import { allowanceOf, degreeOf, withinAllowance } from './decide/decide.js';
import { candidatesOf, codeWindowOf, implementationGate, runningOf } from './place/window.js';
// Why the Dispatcher does not release a change request waiting at its stop point now
// (_plans/mvp-rework/10-cr-orchestration.md; `act.ts`, act 4): its design not current, an overlap with
// implementing work, an untrusted code map, or its repository's implementation cap. The act
// (`act.ts`) and the report's `ready_to_build` tier (`rules/next.ts`) both ask it, so they agree.
// Pure.

import { currencyOf } from './design-currency/currency.js';
import {
  type DispatchChangeRequest,
  type DispatchFacts,
  repositorySettingsOf,
  type StartedWork,
} from './facts/facts.js';
import { holdIn } from './overlap/hold.js';
import { implementingWork } from './overlap/work.js';

// The implementing work of a repository, with the releases made earlier in this pass.
function implementingIn(
  facts: DispatchFacts,
  repositoryId: string,
  releasedNow: readonly StartedWork[],
): number {
  return [...implementingWork(facts), ...releasedNow].filter((w) => w.repositoryId === repositoryId)
    .length;
}

type Hold = { held: ReleaseHeld; waitsFor: string[] } | null;

// Why the Dispatcher does not release a waiting change request now; null when it would. The
// report's `ready_to_build` tier reads it too, so the two agree.
export function releaseHold(
  cr: DispatchChangeRequest,
  facts: DispatchFacts,
  releasedNow: readonly StartedWork[] = [],
): Hold {
  if (cr.stepped === true) return { held: 'person', waitsFor: [] };
  const currency = currencyOf(cr, facts);
  if (currency.kind === 'pending') return { held: 'design_pending', waitsFor: [] };
  if (currency.kind === 'person') return { held: 'person', waitsFor: [] };
  if (currency.kind === 'redo') return { held: 'design_redo', waitsFor: [] };
  const settings = repositorySettingsOf(facts, cr.ref.repositoryId);
  if (settings.decision === 'degree') return degreeHold(cr, facts, settings.maxImplementing);
  return overlapHold(cr, facts, releasedNow);
}

// Degree mode: its predecessors, its repository's code map and cap, then the overlap degree.
function degreeHold(
  cr: DispatchChangeRequest,
  facts: DispatchFacts,
  maxImplementing: number,
): Hold {
  if (cr.readiness === 'ended' || cr.predecessorEnded === true)
    return { held: 'predecessor_ended', waitsFor: [] };
  if (!implementationGate(cr, facts))
    return {
      held: 'predecessor_wait',
      waitsFor: cr.predecessors.filter((id) =>
        [...facts.changeRequests, ...facts.unmerged].some((other) => other.ref.id === id),
      ),
    };
  const tree = facts.trees.get(cr.ref.repositoryId);
  if (tree?.hasCodeMap !== true || tree.invalid) return { held: 'code_map_invalid', waitsFor: [] };
  const running = runningOf(facts, cr.ref.repositoryId).length;
  if (maxImplementing > 0 && running >= maxImplementing)
    return { held: 'implementation_cap', waitsFor: [] };
  const degree = degreeHoldOf(cr, facts, running);
  if (degree !== null) return degree;
  return candidatesOf(facts, cr.ref.repositoryId).some(
    (candidate) => candidate.ref.id === cr.ref.id,
  )
    ? null
    : { held: 'person', waitsFor: [] };
}

// Degree mode's overlap: its conflict with what is in flight above the allowance for what runs.
function degreeHoldOf(cr: DispatchChangeRequest, facts: DispatchFacts, running: number): Hold {
  const window = codeWindowOf(facts, cr.ref.repositoryId);
  const pair = degreeOf(cr, window, facts);
  if (pair.degree !== 5 && withinAllowance(cr, window, allowanceOf(running), facts)) return null;
  return {
    held: 'overlap_degree',
    waitsFor:
      pair.blocking === null
        ? []
        : [pair.blocking.leftChangeRequestId, pair.blocking.rightChangeRequestId].filter(
            (id) => id !== cr.ref.id,
          ),
  };
}

// Outside degree mode: the overlap hold, then the repository's implementation cap.
function overlapHold(
  cr: DispatchChangeRequest,
  facts: DispatchFacts,
  releasedNow: readonly StartedWork[],
): Hold {
  const hold = holdIn(facts, cr, releasedNow);
  if (hold.held) {
    return {
      held: hold.reason ?? 'overlap',
      waitsFor: hold.waitsFor.map((w) => w.changeRequestId),
    };
  }
  const { maxImplementing } = repositorySettingsOf(facts, cr.ref.repositoryId);
  if (
    maxImplementing > 0 &&
    implementingIn(facts, cr.ref.repositoryId, releasedNow) >= maxImplementing
  ) {
    return { held: 'implementation_cap', waitsFor: [] };
  }
  return null;
}

export type ReleaseHeld =
  | 'no_score'
  | 'overlap_degree'
  | 'predecessor_wait'
  | 'predecessor_ended'
  | 'overlap'
  | 'code_map_invalid'
  | 'implementation_cap'
  | 'design_pending'
  | 'design_redo'
  | 'person';
