// The declared levels of the doer/reviewer framework (design-levels-adoption 1.1) — the registry
// file a level is added to: one entry per level. The step tables build each level's gate row from
// its entry (`pipeline/step-tables.ts`), so this file and what it imports stay pure data — nothing
// it reaches may reach the tables back. The checks a level names are registered in `checks.ts`;
// `registry.ts` puts the two together and refuses a declaration that does not hold together.

import { detailedDesignLevel } from '../activities/detailed-design/level.js';
import { developerLevel } from '../activities/developer/level.js';
import { plannerLevel } from '../activities/release-plan/level.js';
import { architectLevel } from '../activities/solution-design/level.js';
import { upstreamProducersOf } from '../doer-reviewer/gate-rows.js';
import type {
  LevelDefinition,
  LevelStage,
  ReviewAndFixDeclaration,
} from '../doer-reviewer/level.js';
import { reviewersOf } from '../doer-reviewer/level.js';
import type { GateDoers } from '../domain/prior-output.js';

export const LEVELS: readonly LevelDefinition[] = [
  architectLevel,
  detailedDesignLevel,
  plannerLevel,
  developerLevel,
];

/** The declared level by its id; throws on one no entry declares — a wiring bug. */
export function declaredLevel(id: string): LevelDefinition {
  const level = LEVELS.find((entry) => entry.id === id);
  if (level === undefined) throw new Error(`No level "${id}" is declared`);
  return level;
}

/**
 * The stage an activity's obligation list is tagged with: its level's, where it is a level's doer
 * or one of its reviewers (design-levels-adoption 3.4); undefined when it is neither (every item is
 * on its list). Since the developer's level was declared (7.1) every staged activity is a level's —
 * the map of stages for activities without a level, which held the developer and its code review
 * until then, is gone.
 */
export function stageOfActivity(activityType: string): LevelStage | undefined {
  const level = LEVELS.find(
    (entry) => entry.doer === activityType || reviewersOf(entry).includes(activityType),
  );
  return level?.stage;
}

export function reviewAndFixOf(producer: string | undefined): ReviewAndFixDeclaration | undefined {
  return LEVELS.find((level) => level.doer === producer)?.reviewAndFix;
}

/**
 * The two sides of the gate `reviewerType` reviews at, by the declarations
 * (plan-review-on-the-shared-doer-reviewer-base 5.2): its level's doer — the delivery under review —
 * and the doers the level builds on, root first (`upstreamProducersOf`); null for an activity no
 * level names as a reviewer. What a side-keyed prompt view resolves to (`activityPriorOutputPrompt`);
 * a run reads its sides off its frozen gate row (`review-protocol/roster.ts` `gateDoersOf`).
 */
export function declaredGateDoersOf(reviewerType: string): GateDoers | null {
  const level = LEVELS.find((entry) => reviewersOf(entry).includes(reviewerType));
  if (level === undefined) return null;
  return { reviewed: level.doer, upstream: upstreamProducersOf(level, LEVELS) };
}
