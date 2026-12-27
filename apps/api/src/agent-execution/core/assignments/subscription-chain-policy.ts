// Which steps the Claude ⇄ GPT pair works, where an environment switches it on
// (_plans/subscription-fallback/claude-gpt-assignments-everywhere.md).
//
// Two agents on the operator's subscriptions, each the other's fallback, both
// at medium effort: Opus 5.5 ⇄ GPT-6.3 Astra; the triages on GPT-6.3 Astra low. The designs (high-level and
// detailed) are a panel — Opus and Sol design on their own, Opus consolidates
// (_plans/mvp-rework/09-design-panel.md) — and the developer is Opus. Every
// other step, every review included, is Sol. A review runs one agent, and a
// panel is a producer's only.
//
// The same agent reviews work it sat on: the table needs the independence
// policy at `none` (`review-and-ship.independence.*`, the default;
// _plans/review-independence-setting.md). Raised to `agent` or `family`, the
// design and plan reviews break it, and the system status says so.
//
// The design consolidators may ask the person (`workflow.askPerson.activities`,
// `seed-assignments.ts`).
//
// The seed writes the table as repository-scope rows on the environment's
// governed repository when ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS is `true`,
// only where a row is missing: an edit on the Activities page stays.
//
// Pure: no database, no `process.env`.

import { CATALOG_AGENT_IDS } from './global-default-policy.js';

export const SUBSCRIPTION_ASSIGNMENTS_VAR = 'ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS';

const OPUS = CATALOG_AGENT_IDS.claudeChain;
const SOL = CATALOG_AGENT_IDS.gptChain;
const FAST = CATALOG_AGENT_IDS.gptFast;

// The headless agents of the table, each with a subscription chain.
export const SUBSCRIPTION_CHAIN_AGENT_IDS: readonly string[] = [OPUS, SOL, FAST];

// One row of the table. `agentId` is who delivers the step's output — a panel's
// consolidator. `members` is a panel in position order (`m1`, `m2`, …); empty
// for one agent, and the seed writes it as given, so a row's old members go.
export interface ChainAssignment {
  readonly activityType: string;
  readonly agentId: string;
  readonly members: readonly string[];
  readonly assuranceLevel?: 1 | 2 | 3;
}

const one = (activityType: string, agentId: string): ChainAssignment => ({
  activityType,
  agentId,
  members: [],
});

// A panel: the members in seat order, and the consolidator as the row's agent.
const panel = (
  activityType: string,
  members: readonly string[],
  agentId: string,
): ChainAssignment => ({ activityType, agentId, members });

const panelAt = (
  activityType: string,
  assuranceLevel: 1 | 2 | 3,
  members: readonly string[],
  agentId: string,
): ChainAssignment => ({ activityType, agentId, members, assuranceLevel });

// The design panel's seats (09, D1): Opus and Sol design, Opus consolidates.
const DESIGN_PANEL = [OPUS, SOL] as const;

// The activity types whose runs may ask the person where the switch is on (09): the design
// consolidators and the developer, which asks a person to repair a broken checks environment.
// A member never asks (`askPersonFor`).
export const SUBSCRIPTION_ASK_PERSON_ACTIVITIES: readonly string[] = [
  'solution_architect',
  'detailed_design',
  'detailed_design_review_l1',
  'detailed_design_review_l2',
  'detailed_design_review_l3',
  'developer',
];

// Every row the switch writes, in pipeline order.
const TABLE: readonly ChainAssignment[] = [
  one('design_triage', FAST),
  panel('solution_architect', DESIGN_PANEL, OPUS),
  one('design_review_l1', SOL),
  one('design_review_l2', SOL),
  one('design_review_l3', SOL),
  // The detailed design and its review (_plans/mvp-rework/07-design-split.md).
  panel('detailed_design', DESIGN_PANEL, OPUS),
  one('detailed_design_review_l1', SOL),
  one('detailed_design_review_l2', SOL),
  one('detailed_design_review_l3', SOL),
  one('test_determination', SOL),
  panelAt('test_determination', 3, DESIGN_PANEL, OPUS),
  one('planning_triage', FAST),
  one('release_planner', SOL),
  one('plan_review_l1', SOL),
  one('plan_review_l2', SOL),
  one('plan_review_l3', SOL),
  one('developer', OPUS),
  one('code_review_l1', SOL),
  one('code_review_l2', SOL),
  one('code_review_l3', SOL),
  one('cr_reviewer', SOL),
  one('merge_resolution', SOL),
];

export function subscriptionChainAssignments(): readonly ChainAssignment[] {
  return TABLE;
}

// `ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS`, read: `true` on; unset, empty or
// `false` off. Anything else fails the boot rather than guess which was meant.
export function readSubscriptionAssignments(raw?: string): boolean {
  if (raw === 'true') return true;
  if (raw === undefined || raw === '' || raw === 'false') return false;
  throw new Error(
    `${SUBSCRIPTION_ASSIGNMENTS_VAR}='${raw}' is neither 'true' nor 'false'; leave it unset to seed no subscription assignments.`,
  );
}
