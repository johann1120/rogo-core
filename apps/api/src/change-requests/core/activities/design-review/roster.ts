// Who reviews this design this round, and what each one owns
// (design-review-convergence 6.1 — the first instance of 8.6's reviewer roster).
//
// The roster is computed, never asserted:
//
//   - WHICH reviewers the gate names at this level is read from the default
//     CR definition's own gate (`validators_by_level` in `step-tables.ts`),
//     not restated here — the same table the workflow picks from: one
//     reviewer per level since the concern lenses were retired
//     (obligation-list-review-and-scoped-revision 1.4, 5.1);
//   - the level is the one the gate told (`stepParameters.assuranceLevel`).
//
// Rendered through the contract's `promptBrief`, keyed on the contract: every
// run of `design_review@1` gets it, whatever activity type it runs as, a panel
// or not. The activity type only marks which row is "you".
//
// The gate and level reading is the generic roster's
// (`review-protocol/roster.ts`, 8.6), and so are the scope lines
// (`domain/reviewer-scope.ts`); what is design review's own is its wording — a
// reviewer's scope is the obligation list (1.1) — so it keeps its own
// rendering, which a panel run ends with its seat.
//
// Pure: no ports, no clock.

import { withProducerChecks } from '../../doer-reviewer/recorded-checks.js';
import type { AssuranceLevel } from '../../domain/assurance-level.js';
import { DESIGN_LEVEL_SCOPE, reviewerScope } from '../../domain/reviewer-scope.js';
import { LEVEL_REGISTRY } from '../../levels/registry.js';
import {
  gateNaming,
  renderPanelSeat,
  rosterLevel,
  validatorsFor,
} from '../../review-protocol/roster.js';
import type { PriorOutputs, PromptBriefRun } from '../../structured-contract/index.js';

import { HIGH_LEVEL_PRODUCER, renderDesignReviewTargets } from './targets.js';

export interface RosterReviewer {
  activityType: string;
  scope: string;
  // The row this run is.
  you: boolean;
}

export interface DesignReviewRoster {
  // The level the gate told; null when it told none (a review outside a gate).
  level: AssuranceLevel | null;
  running: RosterReviewer[];
}

export function designReviewRoster(run: PromptBriefRun): DesignReviewRoster | null {
  const gate = gateNaming(run.activityType, run.definition, run.stepKey);
  if (gate === null) return null;
  const level = rosterLevel(gate, run);
  const running = validatorsFor(gate, level).map(
    (activityType): RosterReviewer => ({
      activityType,
      scope: reviewerScope(activityType) ?? DESIGN_LEVEL_SCOPE,
      you: activityType === run.activityType,
    }),
  );
  return { level, running };
}

function reviewerLine(reviewer: RosterReviewer): string {
  const you = reviewer.you ? ' (you)' : '';
  return `- \`${reviewer.activityType}\`${you} — the level reviewer; owns ${reviewer.scope}.`;
}

// Who reads the design this round, and the rule between them.
function introLine(roster: DesignReviewRoster, at: string): string {
  if (roster.running.length === 1) {
    return `This design is reviewed${at} by one reviewer only, listed under **Running**. No other reviewer reads it this round; that reviewer's domain scope is the obligation list under **Obligations you attest**, alongside the prepared mandatory completion conditions.`;
  }
  return `This design is reviewed${at} by the reviewers listed under **Running**, in parallel, each on its own. Each owns the scope written beside it. A finding inside another running reviewer's scope is theirs — leave it to them, unless seeing it takes something only your read found; then raise it and say why they would miss it.`;
}

// The roster as the reviewer's message shows it. Null only when no gate names
// this activity type — then there is nobody to list.
export function renderDesignReviewRoster(run: PromptBriefRun): string | null {
  const roster = designReviewRoster(run);
  if (roster === null) return null;
  const at = roster.level === null ? '' : ` at assurance level ${String(roster.level)}`;
  const lines = [
    '## Reviewers this round',
    '',
    introLine(roster, at),
    '',
    '**Running:**',
    ...roster.running.map((reviewer) => reviewerLine(reviewer)),
  ];
  // A panel run is told its seat (8.6), after the roster it shares with every member.
  const seat = renderPanelSeat(run.activityType, run.panel, roster.running.length > 1);
  if (seat !== null) lines.push('', seat);
  return lines.join('\n');
}

// The design reviewer's whole brief (`promptBrief`): who reviews this round,
// then the ids its submit must quote. The roster renders for every run of the
// contract; the ids only when there is a design to list them from.
export function renderDesignReviewBrief(
  priorOutputs: PriorOutputs,
  run: PromptBriefRun,
  producer?: string,
): string | null {
  // Then what the design's own submit checks recorded for its reviewer (design-levels-adoption 1.2),
  // per check its level declares — or "not checked" where it saved no result for one
  // (plan-review-on-the-shared-doer-reviewer-base 4.1): nothing when every saved check found nothing.
  const doer = producer ?? HIGH_LEVEL_PRODUCER;
  const level = LEVEL_REGISTRY.levelOfDoer(doer);
  return withProducerChecks(
    run.reviewAndDoProducer
      ? [renderDesignReviewTargets(priorOutputs, producer, true)]
      : [renderDesignReviewRoster(run), renderDesignReviewTargets(priorOutputs, producer)],
    // eslint-disable-next-line security/detect-object-injection -- a level's doer, into a gatherer-built map
    priorOutputs[doer],
    level === undefined ? [] : LEVEL_REGISTRY.checksOf(level.id),
  );
}
