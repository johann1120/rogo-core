import { describe, expect, it } from 'vitest';

import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import { subscriptionLinkFamilies } from '../../../src/agent-execution/core/assignments/family-rule.js';
import {
  CATALOG_AGENT_IDS,
  FAST_STEPS,
  HEADLESS_ACTIVITIES,
} from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import {
  type ChainAssignment,
  readSubscriptionAssignments,
  SUBSCRIPTION_ASK_PERSON_ACTIVITIES,
  SUBSCRIPTION_CHAIN_AGENT_IDS,
  subscriptionChainAssignments,
} from '../../../src/agent-execution/core/assignments/subscription-chain-policy.js';
import { computeAgentName } from '../../../src/agent-execution/core/domain/agent-name.js';
import { activityTypeDefinition } from '../../../src/change-requests/core/activities/activity-types.js';
import type { AgentWithLinkFamilies } from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  type AgentIdentity,
  checkIndependence,
  type IndependencePolicy,
  requirementAt,
} from '../../../src/change-requests/core/domain/independence.js';
import { chainRefusal } from '../../../src/models/core/domain/subscriptions/chain.js';

// The policy the table is written for: none at every level, the default
// (review-independence-setting) — the same agent reviews work it sat on.
const NONE: IndependencePolicy = { 1: 'none', 2: 'none', 3: 'none' };

function seedOf(id: string) {
  const seed = SEED_AGENTS.find((s) => s.id === id);
  if (seed === undefined) throw new Error(`no seeded agent ${id}`);
  return seed;
}

// A seeded agent's computed name, as a read computes it: its own attributes
// plus its model entry's label and provider (`mappers.ts`, `mapAgent`).
function seedName(seed: (typeof SEED_AGENTS)[number]): string {
  const entry = SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null;
  return computeAgentName({
    type: seed.type,
    ...seedAgentFields(seed),
    modelLabel: entry?.label ?? null,
    modelProvider: entry?.providerId ?? null,
  });
}

function nameOf(id: string): string {
  return seedName(seedOf(id));
}

// The seeded agent as an independence check reads it.
function identityOf(id: string): AgentIdentity {
  const seed = seedOf(id);
  return {
    id,
    name: nameOf(id),
    type: seed.type,
    family: seed.family,
    mode: seedAgentFields(seed).mode,
  };
}

function withLinks(id: string): AgentWithLinkFamilies {
  return {
    agent: identityOf(id),
    linkFamilies: subscriptionLinkFamilies(seedAgentFields(seedOf(id)).subscriptionFallbacks ?? []),
  };
}

const OPUS = CATALOG_AGENT_IDS.claudeChain;
const SOL = CATALOG_AGENT_IDS.gptChain;
const FAST = CATALOG_AGENT_IDS.gptFast;

const EVERY_LEVEL = subscriptionChainAssignments().filter(
  (row) => row.assuranceLevel === undefined,
);
const ONE_LEVEL = subscriptionChainAssignments().filter((row) => row.assuranceLevel !== undefined);

const ROW_OF: ReadonlyMap<string, ChainAssignment> = new Map(
  EVERY_LEVEL.map((row) => [row.activityType, row]),
);

function rowOf(activityType: string): ChainAssignment {
  const row = ROW_OF.get(activityType);
  if (row === undefined) throw new Error(`no row for ${activityType}`);
  return row;
}

// Each review the table names, with the producer it reviews.
const REVIEWS: readonly [string, string][] = [
  ['design_review_l1', 'solution_architect'],
  ['design_review_l2', 'solution_architect'],
  ['design_review_l3', 'solution_architect'],
  // mvp-rework 07 (design split): the detailed design's review.
  ['detailed_design_review_l1', 'detailed_design'],
  ['detailed_design_review_l2', 'detailed_design'],
  ['detailed_design_review_l3', 'detailed_design'],
  ['plan_review_l1', 'release_planner'],
  ['plan_review_l2', 'release_planner'],
  ['plan_review_l3', 'release_planner'],
  ['code_review_l1', 'developer'],
  ['code_review_l2', 'developer'],
  ['code_review_l3', 'developer'],
  ['cr_reviewer', 'developer'],
];

// The rows on Opus: the two designs (as consolidator) and the developer. Every other row is Sol.
const ON_OPUS: ReadonlySet<string> = new Set([
  'solution_architect',
  'detailed_design',
  'developer',
]);

// A table row that is not a pipeline step: the merge-conflict proposal, resolved per repository.
const NOT_A_STEP: ReadonlySet<string> = new Set(['merge_resolution']);

const RETIRED_LENSES = ['design_review_security', 'design_review_ops', 'design_review_cost'];

function producerOf(review: string): string {
  const producer = REVIEWS.find(([type]) => type === review)?.[1];
  if (producer === undefined) throw new Error(`no producer for ${review}`);
  return producer;
}

function expectedOf(type: string): string {
  if (ON_OPUS.has(type)) return OPUS;
  return FAST_STEPS.has(type) ? FAST : SOL;
}

describe('the subscription assignment table', () => {
  const rows = EVERY_LEVEL;

  it('has 21 every-level rows: every pipeline step on the pair, and the merge-conflict proposal', () => {
    expect(rows).toHaveLength(21);
    expect(subscriptionChainAssignments()).toHaveLength(22);
    expect(rowOf('detailed_design').agentId).toBe(rowOf('solution_architect').agentId);
  });

  it('names each activity once, every agent one of the chained agents', () => {
    expect([...SUBSCRIPTION_CHAIN_AGENT_IDS]).toEqual([OPUS, SOL, FAST]);
    const types = rows.map((row) => row.activityType);
    expect(new Set(types).size).toBe(types.length);
    for (const row of rows) {
      expect(SUBSCRIPTION_CHAIN_AGENT_IDS, row.activityType).toContain(row.agentId);
    }
  });

  it('holds to the activity catalog: every type exists, is live and runs a model headless', () => {
    for (const { activityType } of rows) {
      const def = activityTypeDefinition(activityType);
      expect(def, activityType).not.toBeNull();
      expect(def?.live, activityType).toBe(true);
      expect(def?.mode, activityType).toBe('agent');
      if (NOT_A_STEP.has(activityType)) continue;
      expect(HEADLESS_ACTIVITIES.has(activityType), activityType).toBe(true);
    }
  });

  it('puts the designs and the developer on Opus, the triages on the fast agent, every other row on Sol', () => {
    for (const row of rows) {
      expect(row.agentId, row.activityType).toBe(expectedOf(row.activityType));
    }
  });

  it('makes the two design rows panels, Opus + Sol → Opus, and every other row one agent', () => {
    for (const type of ['solution_architect', 'detailed_design']) {
      expect(rowOf(type), type).toEqual({
        activityType: type,
        agentId: OPUS,
        members: [OPUS, SOL],
      });
    }
    for (const row of rows.filter(
      (r) => !['solution_architect', 'detailed_design'].includes(r.activityType),
    )) {
      expect(row.members, row.activityType).toEqual([]);
    }
  });

  it('makes the test determination one Sol agent at every level and the design panel at level 3', () => {
    expect(rowOf('test_determination')).toEqual({
      activityType: 'test_determination',
      agentId: SOL,
      members: [],
    });
    expect(ONE_LEVEL).toEqual([
      {
        activityType: 'test_determination',
        agentId: OPUS,
        members: [OPUS, SOL],
        assuranceLevel: 3,
      },
    ]);
  });

  it('lets the design consolidators, the detailed design reviewers and the developer ask the person', () => {
    expect([...SUBSCRIPTION_ASK_PERSON_ACTIVITIES]).toEqual([
      'solution_architect',
      'detailed_design',
      'detailed_design_review_l1',
      'detailed_design_review_l2',
      'detailed_design_review_l3',
      'developer',
    ]);
    for (const type of ['solution_architect', 'detailed_design']) {
      expect(rowOf(type).members.length, type).toBeGreaterThan(0);
    }
    expect(rowOf('developer').members).toEqual([]);
    expect(seedAgentFields(seedOf(rowOf('developer').agentId)).mode).toBe('headless');
  });

  it('writes no row for the retired design lenses', () => {
    for (const lens of RETIRED_LENSES) expect(ROW_OF.has(lens), lens).toBe(false);
  });

  it('puts no person on a review: every reviewer runs headless', () => {
    for (const [type] of REVIEWS) {
      expect(seedAgentFields(seedOf(rowOf(type).agentId)).mode, type).toBe('headless');
    }
  });

  it('seats Sol on the design panels it reviews, and reviews the plan Sol wrote: the policy is none', () => {
    expect(rowOf('solution_architect').members).toContain(rowOf('design_review_l2').agentId);
    expect(rowOf('plan_review_l3').agentId).toBe(rowOf('release_planner').agentId);
    for (const [type] of REVIEWS) {
      const producer = identityOf(rowOf(producerOf(type)).agentId);
      const reviewer = withLinks(rowOf(type).agentId);
      for (const level of [1, 2, 3] as const) {
        expect(requirementAt(NONE, level), `${type} at L${String(level)}`).toBe('none');
      }
      // What `agent` would say, had an admin raised it: only a reviewer of another row passes.
      const underAgent = checkIndependence(
        'agent',
        reviewer.agent,
        producer,
        reviewer.linkFamilies,
      );
      expect(underAgent.ok, type).toBe(reviewer.agent.id !== producer.id);
      // And `family`: the pair are of two vendors, so a reviewer of the other row passes that too.
      const underFamily = checkIndependence(
        'family',
        reviewer.agent,
        producer,
        reviewer.linkFamilies,
      );
      expect(underFamily.ok, `${type} under family`).toBe(reviewer.agent.id !== producer.id);
    }
  });
});

describe('the chained agents, as seeded', () => {
  const seeds = SUBSCRIPTION_CHAIN_AGENT_IDS.map((id) => seedOf(id));

  it('are two families, each a chain the agents API would accept', () => {
    expect(seeds.map((s) => s.family)).toEqual(['anthropic', 'openai', 'openai']);
    for (const seed of seeds) {
      const fields = seedAgentFields(seed);
      const refusal = chainRefusal(
        {
          harness: fields.harness,
          mode: fields.mode,
          model: fields.model,
          modelEntryId: seed.modelEntryId,
          fallbackEntryIds: [],
        },
        fields.subscriptionFallbacks ?? [],
      );
      expect(refusal, seed.id).toBeNull();
    }
  });

  it('fall back to each other at medium; the fast agent is GPT-6.3 Astra at low', () => {
    const [opus, sol, fast] = seeds.map((seed) => seedAgentFields(seed));
    expect([opus?.model, opus?.effort, opus?.subscriptionFallbacks]).toEqual([
      'claude-opus-5-5',
      'medium',
      [{ profile: 'headless-codex-gpt-6-3-astra', effort: 'medium' }],
    ]);
    expect([sol?.model, sol?.effort, sol?.subscriptionFallbacks]).toEqual([
      'gpt-6.3-astra',
      'medium',
      [{ profile: 'headless-claude-opus-5-5', effort: 'medium' }],
    ]);
    expect([fast?.model, fast?.effort, fast?.subscriptionFallbacks]).toEqual([
      'gpt-6.3-astra',
      'low',
      [{ profile: 'headless-claude-opus-5-5', effort: 'medium' }],
    ]);
  });

  it('are named by model, effort and fallback link, and no two seeded agents share a name', () => {
    expect(nameOf(SOL)).toBe('codex-headless-gpt-6-3-astra-medium+claude-opus-5-5-medium');
    expect(nameOf(FAST)).toBe('codex-headless-gpt-6-3-astra-low+claude-opus-5-5-medium');
    // The agents API refuses a row whose name another row computes; no two
    // seeded agents may compute the same one.
    const names = SEED_AGENTS.map((seed) => seedName(seed));
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('readSubscriptionAssignments', () => {
  it('is on for `true` only, off unset, empty or `false`', () => {
    expect(readSubscriptionAssignments('true')).toBe(true);
    expect(readSubscriptionAssignments()).toBe(false);
    expect(readSubscriptionAssignments('')).toBe(false);
    expect(readSubscriptionAssignments('false')).toBe(false);
  });

  it('refuses anything else, naming the variable', () => {
    expect(() => readSubscriptionAssignments('yes')).toThrow(/ROGO_SEED_SUBSCRIPTION_ASSIGNMENTS/);
  });
});
