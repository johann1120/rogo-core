import { describe, expect, it } from 'vitest';
import {
  describeUnassigned,
  unassignedGlobalActivityTypes,
} from '../../../src/agent-execution/core/assignments/global-coverage.js';
import {
  CATALOG_AGENT_IDS,
  globalDefaultPolicy,
  readDefaultHarness,
} from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import { liveActivityTypes } from '../../../src/change-requests/core/activities/activity-types.js';
import type {
  ActivityAgent,
  AssignmentLevel,
  ScopeLevel,
} from '../../../src/shared/core/domain/types.js';

function globalRow(
  activityType: string,
  assuranceLevel: AssignmentLevel | null = null,
  scopeLevel: ScopeLevel = 'global',
): ActivityAgent {
  return {
    id: `${activityType}-${String(assuranceLevel)}`,
    activityType,
    agentId: 'agent-1',
    scopeLevel,
    scopeId: scopeLevel === 'global' ? null : 'scope-1',
    assuranceLevel,
    source: 'operator',
    clientId: null,
    customerId: null,
    repositoryId: null,
    changeRequestId: null,
    panelMemberIds: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('unassignedGlobalActivityTypes', () => {
  const types = ['cr_intake', 'developer', 'code_review_l1'];

  it('names every type with no global row', () => {
    expect(unassignedGlobalActivityTypes([], types)).toEqual(types);
  });

  it('is empty once every type has one', () => {
    expect(
      unassignedGlobalActivityTypes(
        types.map((t) => globalRow(t)),
        types,
      ),
    ).toEqual([]);
  });

  it('counts a row that explicitly skips — a decision somebody made', () => {
    const skip = { ...globalRow('developer'), agentId: null };
    expect(unassignedGlobalActivityTypes([skip], types)).toEqual(['cr_intake', 'code_review_l1']);
  });

  it('does not count a level-keyed row: it leaves L1 and L2 with nobody', () => {
    expect(unassignedGlobalActivityTypes([globalRow('developer', 3)], types)).toEqual(types);
  });

  it('ignores rows from a narrower scope', () => {
    expect(
      unassignedGlobalActivityTypes([globalRow('developer', null, 'repository')], types),
    ).toEqual(types);
  });

  it('defaults to the live activity registry', () => {
    expect(unassignedGlobalActivityTypes([])).toEqual(liveActivityTypes().map((def) => def.type));
  });
});

describe('describeUnassigned', () => {
  it('names them, and says how many more it did not name', () => {
    const many = Array.from({ length: 11 }, (_, i) => `activity_${String(i)}`);
    const text = describeUnassigned(many, 3);
    expect(text).toBe(
      '11 activities have no global assignment: activity_0, activity_1, activity_2, … and 8 more',
    );
  });

  it('reads correctly for one', () => {
    expect(describeUnassigned(['developer'])).toBe(
      '1 activity has no global assignment: developer',
    );
  });
});

describe('readDefaultHarness', () => {
  it('is null when unset or empty — the hermetic Null pipeline', () => {
    const unset: string | undefined = process.env['DEFINITELY_NOT_SET_HERE'];
    expect(readDefaultHarness(unset)).toBeNull();
    expect(readDefaultHarness('')).toBeNull();
  });

  it('accepts dsh', () => {
    expect(readDefaultHarness('dsh')).toBe('dsh');
  });

  it('refuses claude_code by name — the default headless pair is dsh', () => {
    expect(() => readDefaultHarness('claude_code')).toThrow(/no longer a default harness/);
  });

  it('refuses anything else, naming what is on offer', () => {
    expect(() => readDefaultHarness('nonsense')).toThrow(/is not a default harness/);
  });
});

describe('globalDefaultPolicy', () => {
  it('puts every live activity on Null off the rig, except the system ones', () => {
    const policy = globalDefaultPolicy(null);
    expect(policy.realRig).toBe(false);
    expect(policy.headless).toBeNull();
    expect(policy.levelledDefaults).toEqual([]);
    expect(policy.defaultAgentFor('developer')).toBe(CATALOG_AGENT_IDS.nullAgent);
    expect(policy.defaultAgentFor('cr_intake')).toBe(CATALOG_AGENT_IDS.nullAgent);
    expect(policy.defaultAgentFor('phase_committer')).toBe(CATALOG_AGENT_IDS.system);
  });

  it('splits producing from reviewing on the rig, so independence holds', () => {
    const policy = globalDefaultPolicy('dsh');
    expect(policy.realRig).toBe(true);
    expect(policy.defaultAgentFor('developer')).toBe(CATALOG_AGENT_IDS.claudeChain);
    expect(policy.defaultAgentFor('code_review_l1')).toBe(CATALOG_AGENT_IDS.gptChain);
    expect(policy.defaultAgentFor('developer')).not.toBe(policy.defaultAgentFor('code_review_l1'));
  });

  it('gives the person-worked steps their own agents on the rig', () => {
    const policy = globalDefaultPolicy('dsh');
    // The hosted conversations' agent: Opus 5.5 in a session Rogo hosts (two model agents, 2026-10-19).
    expect(policy.defaultAgentFor('cr_intake')).toBe(CATALOG_AGENT_IDS.runConversation);
    expect(policy.defaultAgentFor('integration_review')).toBe(CATALOG_AGENT_IDS.human);
  });

  // review-panels Decisions: no person on the L3 reviews by default. A fresh
  // seed fills them with this, and a second seed keeps what the first wrote
  // (`ensureGlobalAssignment`); a stack seeded before is moved by migration
  // `20261010110000_l3_reviews_on_the_headless_reviewer`.
  it('puts the L3 reviews on the headless reviewer on the rig, like L1 and L2', () => {
    const policy = globalDefaultPolicy('dsh');
    for (const type of ['design_review_l3', 'plan_review_l3', 'code_review_l3']) {
      expect(policy.defaultAgentFor(type), type).toBe(CATALOG_AGENT_IDS.gptChain);
    }
    // Off the rig, the Null agent, as every review.
    expect(globalDefaultPolicy(null).defaultAgentFor('code_review_l3')).toBe(
      CATALOG_AGENT_IDS.nullAgent,
    );
  });

  // mvp-rework 07 (design split): an escalated design is escalated in both halves.
  it('has no level-keyed rows: no person’s-editor agent is seeded (two model agents)', () => {
    const policy = globalDefaultPolicy('dsh');
    expect(policy.defaultAgentFor('solution_architect')).toBe(CATALOG_AGENT_IDS.claudeChain);
    expect(policy.defaultAgentFor('detailed_design')).toBe(CATALOG_AGENT_IDS.claudeChain);
    // Two model agents (2026-10-19): no person's-editor row is seeded, so no level-keyed default.
    expect(policy.levelledDefaults).toEqual([]);
  });

  it('gives the detailed design’s reviewers the reviewing row', () => {
    const policy = globalDefaultPolicy('dsh');
    for (const level of [1, 2, 3]) {
      expect(policy.defaultAgentFor(`detailed_design_review_l${String(level)}`)).toBe(
        CATALOG_AGENT_IDS.gptChain,
      );
    }
  });

  it('has an agent for every live activity — the policy is total', () => {
    for (const harness of [null, 'dsh'] as const) {
      const policy = globalDefaultPolicy(harness);
      for (const def of liveActivityTypes()) {
        expect(policy.defaultAgentFor(def.type)).toMatch(/^[\da-f-]{36}$/);
      }
    }
  });

  // Every live activity type with the agent the rig's default policy gives it, by catalog name: a
  // type added, removed or moved to another agent shows here as a one-line diff.
  it('gives every live activity type an agent on the rig', () => {
    const agentName = new Map<string, string>(
      Object.entries(CATALOG_AGENT_IDS).map(([name, id]) => [id, name]),
    );
    const policy = globalDefaultPolicy('dsh');
    expect(
      liveActivityTypes().map(
        (def) => `${def.type} → ${agentName.get(policy.defaultAgentFor(def.type)) ?? '?'}`,
      ),
    ).toMatchInlineSnapshot(`
      [
        "design_triage → gptChain",
        "solution_architect → claudeChain",
        "design_review_l1 → gptChain",
        "design_review_l2 → gptChain",
        "design_review_l3 → gptChain",
        "detailed_design → claudeChain",
        "detailed_design_review_l1 → gptChain",
        "detailed_design_review_l2 → gptChain",
        "detailed_design_review_l3 → gptChain",
        "test_determination → gptChain",
        "planning_triage → gptChain",
        "release_planner → gptChain",
        "plan_review_l1 → gptChain",
        "plan_review_l2 → gptChain",
        "plan_review_l3 → gptChain",
        "phase_planner → system",
        "developer → claudeChain",
        "code_review_l1 → gptChain",
        "code_review_l2 → gptChain",
        "code_review_l3 → gptChain",
        "cr_reviewer → gptChain",
        "local_verification → system",
        "remote_ci → nullAgent",
        "base_verification → system",
        "preview_deploy → system",
        "integration_review → human",
        "phase_committer → system",
        "phase_closer → system",
        "cr_closer → system",
        "cr_intake → runConversation",
        "run_analysis → gptChain",
        "run_conversation → runConversation",
        "target_chat → runConversation",
        "merge_resolution → gptChain",
        "ask_judge → gptChain",
        "ask → gptChain",
        "assist → runConversation",
        "claim_verifier → gptChain",
        "intake_needs → claudeChain",
        "repository_question → gptChain",
      ]
    `);
  });
});

it('opts only direct Ask into the subscription pair on an otherwise Null stack', () => {
  const policy = globalDefaultPolicy(null, 'agent/ask');
  expect(policy.defaultAgentFor('ask')).toBe(CATALOG_AGENT_IDS.gptChain);
  expect(policy.defaultAgentFor('developer')).toBe(CATALOG_AGENT_IDS.nullAgent);
  expect(globalDefaultPolicy(null).defaultAgentFor('ask')).toBe(CATALOG_AGENT_IDS.nullAgent);
});
