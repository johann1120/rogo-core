// ACTIVITY_TYPES — the code registry of activity type definitions
// (doc-catalog decision 2026-09-01). What an activity IS (type, role,
// context requirements, concerns) lives HERE, in code; `seed.ts` seeds the
// `Activity` table FROM this registry, and the DB keeps only the knobs
// (agent assignment, config) plus records. Any change to a definition is a
// code change.
//
// Adding an activity = one new `<type>/definition.ts` + one line in the
// list below. Nothing else is edited.
//
// The registry mirrors today's full seeded set. `*_l2` / `*_l3` became live
// in review-levels Phase 5 — real prompts, real definitions, selected by the
// gate's `validators_by_level`. `*_l4` / `*_l5` and `development_resolver_l2..l5`
// were DELETED in Phase 7 (migration `..._drop_dead_review_levels`): a level
// is now a property of the change, not a number in an activity name. The
// three design concern lenses, the L3 refutation stage and the doer's answer
// run went with the old review flow: dead types now
// (`dead-levels/definitions.ts`), seeded but never run.
// Document `activities:` keys validate against the LIVE subset only.

import { targetChat } from '../../../work-tracking/core/activities/target-chat/definition.js';
import type { PriorOutputPromptView } from '../domain/prior-output.js';
import { declaredGateDoersOf } from '../levels/levels.js';
import { ask } from './ask/definition.js';
import { askJudge } from './ask-judge/definition.js';
import { assist } from './assist/definition.js';
import { claimVerifier } from './claim-verifier/definition.js';
import { crCloser, phaseCloser, phaseCommitter } from './closing/definitions.js';
import { codeReviewL1, codeReviewL2, codeReviewL3 } from './code-review/definition.js';
import { crIntake } from './cr-intake/definition.js';
import { crReviewer } from './cr-reviewer/definition.js';
import { DEAD_ACTIVITY_TYPES } from './dead-levels/definitions.js';
import type {
  ActivityRole,
  ActivityStage,
  ActivityTypeDefinition,
  ContextRequirementInput,
} from './definition.js';
import {
  designReviewL1,
  designReviewL2,
  designReviewL3,
  detailedDesignReviewL1,
  detailedDesignReviewL2,
  detailedDesignReviewL3,
} from './design-review/definition.js';
import { designTriage } from './design-triage/definition.js';
import { detailedDesign } from './detailed-design/definition.js';
import { developer } from './developer/definition.js';
import { intakeNeeds } from './intake-needs/definition.js';
import { integrationReview } from './integration-review/definition.js';
import { mergeResolution } from './merge-resolution/definition.js';
import { phasePlanner } from './phase-planner/definition.js';
import { planReviewL1, planReviewL2, planReviewL3 } from './plan-review/definition.js';
import { planningTriage } from './planning-triage/definition.js';
import { previewDeploy } from './preview-deploy/definition.js';
import { releasePlanner } from './release-plan/definition.js';
import { repositoryQuestion } from './repository-question/definition.js';
import { runAnalysis, runConversation } from './run-analysis/definition.js';
import { solutionArchitect } from './solution-architect/definition.js';
import { testDetermination } from './test-determination/definition.js';
import { baseVerification, localVerification, remoteCi } from './verification/definitions.js';

// The definition shape lives in `./definition.js` (no aggregator→definition
// →aggregator cycle); re-exported here so consumers keep one import site.
export type {
  ActivityRole,
  ActivityStage,
  ActivityTypeDefinition,
  ContextRequirementInput,
} from './definition.js';

export const ACTIVITY_TYPES: readonly ActivityTypeDefinition[] = [
  designTriage,
  solutionArchitect,
  designReviewL1,
  designReviewL2,
  designReviewL3,
  detailedDesign,
  detailedDesignReviewL1,
  detailedDesignReviewL2,
  detailedDesignReviewL3,
  testDetermination,
  planningTriage,
  releasePlanner,
  planReviewL1,
  planReviewL2,
  planReviewL3,
  phasePlanner,
  developer,
  codeReviewL1,
  codeReviewL2,
  codeReviewL3,
  crReviewer,
  localVerification,
  remoteCi,
  baseVerification,
  previewDeploy,
  integrationReview,
  phaseCommitter,
  phaseCloser,
  crCloser,
  crIntake,
  runAnalysis,
  runConversation,
  targetChat,
  mergeResolution,
  askJudge,
  ask,
  assist,
  claimVerifier,
  intakeNeeds,
  repositoryQuestion,
  ...DEAD_ACTIVITY_TYPES,
];

const byType = new Map(ACTIVITY_TYPES.map((def) => [def.type, def]));
const liveTypes = ACTIVITY_TYPES.filter((def) => def.live);
const liveRoles = new Set(liveTypes.map((def) => def.role));

export function activityTypeDefinition(type: string): ActivityTypeDefinition | null {
  return byType.get(type) ?? null;
}

export function liveActivityTypes(): readonly ActivityTypeDefinition[] {
  return liveTypes;
}

/**
 * Whether this activity reviews the phase worktree's UNCOMMITTED working tree
 * rather than a commit — see `reviewsWorkingTree` on the definition.
 *
 * An unknown type is `false`: the private dev worktree is the safe answer,
 * because it is the one that cannot be disturbed by the pipeline.
 */
export function reviewsWorkingTree(type: string): boolean {
  return byType.get(type)?.reviewsWorkingTree === true;
}

/**
 * Whether the target branch must merge into the change request before this
 * run of the activity — see `needsMergeableBase` on the definition. An unknown
 * type is `false`.
 */
export function needsMergeableBase(type: string, run: { inPhase: boolean }): boolean {
  const declared = byType.get(type)?.needsMergeableBase;
  return declared === true || (declared === 'outside_phase' && !run.inPhase);
}

/**
 * Whether this activity takes the latest target branch in before it runs — see
 * `takesTargetFirst` on the definition. An unknown type is `false`.
 */
export function takesTargetFirst(type: string): boolean {
  return byType.get(type)?.takesTargetFirst === true;
}

/**
 * The shared prompt blocks an activity declares, in declared order. Empty for
 * an activity that declares none, and for a type the registry does not know —
 * the resolver has already failed on an unknown type by the time it asks.
 */
export function activityPromptBlocks(type: string): readonly string[] {
  return byType.get(type)?.promptBlocks ?? [];
}

// The shared sections prepended BEFORE the activity's own template.
export function activityLeadBlocks(type: string): readonly string[] {
  return byType.get(type)?.leadBlocks ?? [];
}

// How each prior output reads in this activity's prompt (`priorOutputPrompt`
// on the definition). Empty for an activity that shapes none, and for a type
// the registry does not know: every prior output is then shown whole.
//
// A view keyed by a side of the reviewer's gate (`priorOutputPromptBySide`) is the view of each
// activity type on that side, by the level this activity reviews (`declaredGateDoersOf`).
export function activityPriorOutputPrompt(
  type: string,
): Readonly<Record<string, PriorOutputPromptView>> {
  const definition = byType.get(type);
  const bySide = definition?.priorOutputPromptBySide;
  const sides = bySide === undefined ? null : declaredGateDoersOf(type);
  const resolved = new Map<string, PriorOutputPromptView>();
  if (sides !== null) {
    if (bySide?.upstream !== undefined)
      for (const upstream of sides.upstream) resolved.set(upstream, bySide.upstream);
    if (bySide?.reviewed !== undefined) resolved.set(sides.reviewed, bySide.reviewed);
  }
  return { ...Object.fromEntries(resolved), ...definition?.priorOutputPrompt };
}

export function activityPriorOutputPromptDefault(type: string): PriorOutputPromptView | undefined {
  return byType.get(type)?.priorOutputPromptDefault;
}

/**
 * A document's `activities:` key — exact activity type or role — expanded to
 * the LIVE activity types it reaches. `null` = not a recognized token at all;
 * `[]` = recognized but expands to zero live activities. Both are lint
 * errors, worded differently.
 */
export function expandActivityKey(key: string): string[] | null {
  const def = byType.get(key);
  if (def !== undefined) return def.live ? [def.type] : [];
  if (liveRoles.has(key as ActivityRole) || isRole(key)) {
    return liveTypes.filter((d) => d.role === key).map((d) => d.type);
  }
  return null;
}

function isRole(key: string): boolean {
  return ACTIVITY_TYPES.some((def) => def.role === key);
}

// One Activity row as seed.ts writes it — the registry fields minus
// `live`/`concerns` (not yet DB columns; doc-catalog Phase 3 owns those).
// `live` rides along for the seed's own use, not as a column: a dead type gets
// its row and no global assignment.
export interface ActivitySeedRow {
  activityType: string;
  live: boolean;
  displayName: string;
  mode: 'agent' | 'system';
  role: ActivityRole;
  outputShape: ActivityTypeDefinition['outputShape'];
  stage: ActivityStage;
  contextRequirements: ContextRequirementInput[];
  structuredContract?: string;
}

// The seed writes rows in the pre-registry ACTIVITIES-literal order —
// `sortOrder` is positional, so the order IS data. `ACTIVITY_TYPES` groups
// the dead types at the end instead (`request_intake` among them since stage
// 2's chunk 4h), hence this explicit list: every seeded row keeps its place.
const SEED_ORDER = [
  'request_intake',
  'design_triage',
  'solution_architect',
  'design_review_l1',
  'design_review_l2',
  'design_review_l3',
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
  'planning_triage',
  'release_planner',
  'plan_review_l1',
  'plan_review_l2',
  'plan_review_l3',
  'phase_planner',
  'developer',
  'development_resolver_l1',
  'code_review_l1',
  'code_review_l2',
  'code_review_l3',
  'refutation',
  'cr_reviewer',
  'local_verification',
  'remote_ci',
  'preview_deploy',
  'integration_review',
  'phase_committer',
  'phase_closer',
  'cr_closer',
  // Appended (stage 2, chunk 4e): every existing row keeps its sortOrder.
  'cr_intake',
  // Appended (_plans/cr-retro/run-analysis-service.md, 6.6 and 7.1).
  'run_analysis',
  'run_conversation',
  // Appended (_plans/target-chat-and-attachments.md, 3.3).
  'target_chat',
  // Appended (_plans/merge-conflict-with-main.md, 2.1).
  'merge_resolution',
  // Appended (_plans/design-review-convergence.md, 8.4).
  'answer_review_questions',
  // Appended (_plans/mvp-rework/07-design-split.md).
  'detailed_design',
  'detailed_design_review_l1',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
  // Appended (_plans/mvp-rework/05-asking-the-person.md).
  'ask_judge',
  // Appended (_plans/mvp-rework/11-rogo-toolsets.md, A4).
  'cr_assist',
  // Appended (_plans/dispatcher-keeps-work-moving.md 1.2).
  'ask',
  // Appended (_plans/intake-reruns-and-ask-about-intake.md, 4.4): `cr_assist` above is dead now.
  'assist',
  // Appended (_plans/early-lint-and-lint-limits.md, Phase 4).
  'base_verification',
  'claim_verifier',
  'test_determination',
  // Appended (_plans/core-architect-tries-and-asks.md, 2.1).
  'intake_needs',
  'repository_question',
];

// The rows seed.ts upserts into the Activity table, in seed order. Throws on
// a name the registry doesn't know — a drifted SEED_ORDER must fail the
// seed loudly, never skip a row.
export function activitySeedRows(): ActivitySeedRow[] {
  if (SEED_ORDER.length !== ACTIVITY_TYPES.length) {
    throw new Error(
      `activitySeedRows: SEED_ORDER has ${String(SEED_ORDER.length)} entries but the registry has ${String(ACTIVITY_TYPES.length)} — a new definition must be added to both`,
    );
  }
  return SEED_ORDER.map((type) => {
    const def = byType.get(type);
    if (def === undefined) {
      throw new Error(`activitySeedRows: no registry definition for '${type}'`);
    }
    return {
      activityType: def.type,
      live: def.live,
      displayName: def.displayName,
      mode: def.mode,
      role: def.role,
      outputShape: def.outputShape,
      stage: def.stage,
      contextRequirements: def.contextRequirements,
      ...(def.structuredContract === undefined
        ? {}
        : { structuredContract: def.structuredContract }),
    };
  });
}
