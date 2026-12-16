// Which steps a panel runs (_plans/review-panels.md, 2.5): `resolvePanels` over the in-memory
// harness. Pinned here:
//
//   - the cascade is the usual one, at the level the CALLER gives — a change-request single row
//     beats a global panel, and a level-keyed panel applies at its level only, whatever the
//     triage told;
//   - a panel comes back bound: its row, its consolidator, its members in row order keyed
//     `m1`, `m2`, … with each agent row's family;
//   - a row with no members is `single`, on any type;
//   - every refusal (`panelRefusal`'s, a missing agent, a missing CR, a resolver that throws)
//     is a `refused` resolution naming why — never a throw — and touches no other type;
//   - a review runs one reviewer (obligation-list-review-and-scoped-revision 1.4): a review
//     panel saved before resolves `single` — its consolidator alone — at any scope, never
//     refused, whatever its members.
//
// No type is panel-capable since the review contracts dropped their consolidate mode
// (obligation-list-review-and-scoped-revision 5.2), and the panel machinery stays, dormant, for a
// panel that is not a review (_plans/design-panel.md). So the machinery's pins run the review
// types as the panel types they were, their contracts' reviewer capabilities taken off
// (`registerReviewsAsNonReviews`); the last block runs them as the reviews they are.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ResolvePanelsPorts,
  resolvePanels,
} from '../../../src/agent-execution/core/assignments/resolve-panels.js';
import { getAgentService } from '../../../src/agent-execution/core/ports/AgentService.port.js';
import { getEffectiveAgentResolver } from '../../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { AssuranceLevel } from '../../../src/change-requests/core/domain/assurance-level.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getPriorOutputReader } from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  getStructuredContract,
  registerStructuredContract,
  resetStructuredContracts,
} from '../../../src/change-requests/core/structured-contract/registry.js';
import type {
  ActivityAgent,
  Agent,
  AssignmentLevel,
  ChangeRequest,
} from '../../../src/shared/core/domain/types.js';
import type { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { registerReviewsAsNonReviews } from '../../_helpers/reviews-as-non-reviews.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const CR_ID = '00000000-0000-4000-8000-000000000a51';
const OTHER_CR_ID = '00000000-0000-4000-8000-000000000a52';

// Seeded by the harness: a person, and a Claude agent that runs as a hosted session.
const PERSON = '00000000-0000-4000-8000-000000000031';
const SESSION = '00000000-0000-4000-8000-000000000030';

const AGENTS = {
  consolidator: '00000000-0000-4000-8000-000000000ac0',
  claude: '00000000-0000-4000-8000-000000000ac1',
  gpt: '00000000-0000-4000-8000-000000000ac2',
  grok: '00000000-0000-4000-8000-000000000ac3',
  single: '00000000-0000-4000-8000-000000000ac4',
} as const;

function headless(
  h: TestHarness,
  id: string,
  name: string,
  family: string,
  harness: Agent['harness'],
): void {
  const template = h.store.agents.get(SESSION);
  if (template === undefined) throw new Error('the harness seeds no model agent');
  h.store.agents.set(id, { ...template, id, name, family, harness, mode: 'headless' });
}

function seedCr(h: TestHarness, id: string, crNumber: number): void {
  const cr: ChangeRequest = {
    id,
    repositoryId: TEST_IDS.repositoryId,
    crNumber,
    slug: `cr-${String(crNumber)}`,
    title: 'resolve panels',
    description: null,
    status: 'design_review',
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: `feature/cr-${String(crNumber)}`,
    worktreePath: '/fake/wt',
    kind: null,
    prUrl: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    revision: 0,
  };
  h.store.changeRequests.set(id, cr);
}

// The registered fakes, as the worker hands them.
function ports(): ResolvePanelsPorts {
  return {
    changeRequests: getChangeRequestService(),
    effectiveAgents: getEffectiveAgentResolver(),
    agents: getAgentService(),
  };
}

// What the CR's design triage told — read by the executor's own resolution, never by this one.
function tellLevel(crId: string, assuranceLevel: AssuranceLevel): void {
  (getPriorOutputReader() as FakePriorOutputReader).set(crId, 'design_triage', {
    assuranceLevel,
  });
}

function resolve(activityTypes: string[], level: AssuranceLevel, crId: string = CR_ID) {
  return resolvePanels(ports(), { changeRequestId: crId, activityTypes, level });
}

// The `reviseBy` a type's panel is bound with at L2, or its resolution when it is no panel.
async function reviseByOf(activityType: string): Promise<unknown> {
  const out = new Map(Object.entries(await resolve([activityType], 2))).get(activityType);
  return out?.kind === 'panel' ? out.panel.reviseBy : out;
}

describe('resolvePanels', () => {
  let harness: TestHarness;
  let rowCounter = 0;

  // The harness seeds one every-level global row per activity, on the Null agent.
  const globalRow = (activityType: string): ActivityAgent => {
    const row = [...harness.store.activityAgents.values()].find(
      (r) =>
        r.activityType === activityType && r.scopeLevel === 'global' && r.assuranceLevel === null,
    );
    if (row === undefined) throw new Error(`the harness seeds no global ${activityType} row`);
    return row;
  };
  const setPanel = (
    row: ActivityAgent,
    agentId: string | null,
    memberIds: readonly string[],
  ): ActivityAgent => {
    const next = { ...row, agentId, panelMemberIds: [...memberIds] };
    harness.store.activityAgents.set(row.id, next);
    return next;
  };
  const addRow = (
    activityType: string,
    at: { scopeLevel: 'global' } | { scopeLevel: 'change_request'; crId: string },
    agentId: string | null,
    memberIds: readonly string[],
    assuranceLevel: AssignmentLevel | null = null,
  ): ActivityAgent => {
    rowCounter += 1;
    const id = `00000000-0000-4000-8000-${String(rowCounter).padStart(12, 'b')}`;
    const crId = at.scopeLevel === 'change_request' ? at.crId : null;
    const row: ActivityAgent = {
      id,
      activityType,
      agentId,
      scopeLevel: at.scopeLevel,
      scopeId: crId,
      assuranceLevel,
      source: 'operator',
      clientId: null,
      customerId: null,
      repositoryId: null,
      changeRequestId: crId,
      panelMemberIds: [...memberIds],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    harness.store.activityAgents.set(id, row);
    return row;
  };

  beforeEach(() => {
    harness = buildTestApp();
    registerReviewsAsNonReviews();
    rowCounter = 0;
    headless(harness, AGENTS.consolidator, 'consolidator', 'anthropic', 'claude_code');
    headless(harness, AGENTS.claude, 'claude', 'anthropic', 'claude_code');
    headless(harness, AGENTS.gpt, 'gpt', 'openai', 'codex');
    headless(harness, AGENTS.grok, 'grok', 'xai', 'grok');
    headless(harness, AGENTS.single, 'single', 'anthropic', 'claude_code');
    seedCr(harness, CR_ID, 951);
    seedCr(harness, OTHER_CR_ID, 952);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('a row with no members is single — a panel-capable type and any other alike', async () => {
    expect(await resolve(['design_review_l2', 'developer'], 2)).toEqual({
      design_review_l2: { kind: 'single' },
      developer: { kind: 'single' },
    });
  });

  it('a panel resolves bound: its row, its consolidator, members in row order m1.. with families', async () => {
    const row = setPanel(globalRow('design_review_l2'), AGENTS.consolidator, [
      AGENTS.gpt,
      AGENTS.claude,
      AGENTS.grok,
    ]);

    expect(await resolve(['design_review_l2'], 2)).toEqual({
      design_review_l2: {
        kind: 'panel',
        panel: {
          assignmentId: row.id,
          consolidatorAgentId: AGENTS.consolidator,
          members: [
            { key: 'm1', agentId: AGENTS.gpt, family: 'openai' },
            { key: 'm2', agentId: AGENTS.claude, family: 'anthropic' },
            { key: 'm3', agentId: AGENTS.grok, family: 'xai' },
          ],
          reviseBy: 'panel',
        },
      },
    });
  });

  // The workflow cannot import a contract, so the bound panel carries who runs a revise turn
  // when the type is a gate's producer: the type's contract's `consolidate.reviseBy`.
  it("a panel carries its contract's reviseBy — the reviews' `panel`, or what the contract names", async () => {
    setPanel(globalRow('design_review_l2'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);
    expect(await reviseByOf('design_review_l2')).toBe('panel');

    const review = getStructuredContract('design_review@1');
    const consolidate = review.consolidate;
    if (consolidate === undefined) throw new Error('design_review@1 declares no consolidate mode');
    resetStructuredContracts();
    registerStructuredContract({
      ...review,
      consolidate: { ...consolidate, reviseBy: 'consolidator' },
    });
    expect(await reviseByOf('design_review_l2')).toBe('consolidator');

    // No contract registered for the type here: the consolidate mode's default.
    resetStructuredContracts();
    expect(await reviseByOf('design_review_l2')).toBe('panel');
  });

  it('a change-request single row beats a global panel', async () => {
    setPanel(globalRow('code_review_l2'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);
    addRow('code_review_l2', { scopeLevel: 'change_request', crId: CR_ID }, AGENTS.single, []);

    expect(await resolve(['code_review_l2'], 2)).toEqual({ code_review_l2: { kind: 'single' } });
    // Another change request, with no pin of its own, still gets the global panel.
    expect((await resolve(['code_review_l2'], 2, OTHER_CR_ID))['code_review_l2']?.kind).toBe(
      'panel',
    );
  });

  it('a level-keyed panel applies at its level only — the level given, never the told one', async () => {
    // `cr_reviewer` is one type at every level: the every-level row stays the Null agent alone,
    // a global row keyed 3 is a panel.
    const keyed = addRow(
      'cr_reviewer',
      { scopeLevel: 'global' },
      AGENTS.consolidator,
      [AGENTS.claude, AGENTS.gpt],
      3,
    );

    // The triage told 2; the caller runs at 3 — the gate's level rose. The panel applies.
    tellLevel(CR_ID, 2);
    const atThree = await resolve(['cr_reviewer'], 3);
    expect(atThree['cr_reviewer']).toEqual({
      kind: 'panel',
      panel: {
        assignmentId: keyed.id,
        consolidatorAgentId: AGENTS.consolidator,
        members: [
          { key: 'm1', agentId: AGENTS.claude, family: 'anthropic' },
          { key: 'm2', agentId: AGENTS.gpt, family: 'openai' },
        ],
        reviseBy: 'panel',
      },
    });

    // The triage told 3; the caller runs at 2. The panel does not apply.
    tellLevel(CR_ID, 3);
    expect(await resolve(['cr_reviewer'], 2)).toEqual({ cr_reviewer: { kind: 'single' } });
    expect(await resolve(['cr_reviewer'], 1)).toEqual({ cr_reviewer: { kind: 'single' } });
  });

  describe('a configuration that cannot run as a panel is refused, never thrown', () => {
    it('a one-member row', async () => {
      setPanel(globalRow('plan_review_l2'), AGENTS.consolidator, [AGENTS.claude]);

      const out = await resolve(['plan_review_l2'], 2);
      expect(out['plan_review_l2']).toEqual({
        kind: 'refused',
        reason: expect.stringContaining('at least 2 members') as unknown,
      });
    });

    it('a person on the panel', async () => {
      setPanel(globalRow('design_review_l3'), AGENTS.consolidator, [AGENTS.claude, PERSON]);

      const out = await resolve(['design_review_l3'], 3);
      expect(out['design_review_l3']).toEqual({
        kind: 'refused',
        reason: expect.stringMatching(/Member 'human' is a person\./) as unknown,
      });
    });

    it('a session-mode member', async () => {
      setPanel(globalRow('code_review_l3'), AGENTS.consolidator, [AGENTS.gpt, SESSION]);

      const out = await resolve(['code_review_l3'], 3);
      expect(out['code_review_l3']).toEqual({
        kind: 'refused',
        reason: expect.stringContaining('runs as a session (auto_session)') as unknown,
      });
    });

    it('a session-mode consolidator', async () => {
      setPanel(globalRow('code_review_l2'), SESSION, [AGENTS.claude, AGENTS.gpt]);

      const out = await resolve(['code_review_l2'], 2);
      expect(out['code_review_l2']).toEqual({
        kind: 'refused',
        reason: expect.stringMatching(/^Consolidator .* runs as a session/) as unknown,
      });
    });

    it('a type with no consolidate mode, given members', async () => {
      setPanel(globalRow('developer'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);

      const out = await resolve(['developer'], 2);
      expect(out['developer']).toEqual({
        kind: 'refused',
        reason: expect.stringContaining("'developer' cannot have a panel") as unknown,
      });
    });

    it('a panel whose consolidator is a skip (no agent)', async () => {
      setPanel(globalRow('plan_review_l3'), null, [AGENTS.claude, AGENTS.gpt]);

      const out = await resolve(['plan_review_l3'], 3);
      expect(out['plan_review_l3']).toEqual({
        kind: 'refused',
        reason: expect.stringContaining('A panel needs a consolidator') as unknown,
      });
    });

    it('a member whose agent row is gone', async () => {
      const gone = '00000000-0000-4000-8000-000000000acf';
      setPanel(globalRow('code_review_l2'), AGENTS.consolidator, [AGENTS.claude, gone]);

      const out = await resolve(['code_review_l2'], 2);
      expect(out['code_review_l2']).toEqual({
        kind: 'refused',
        reason: expect.stringContaining(
          `m2 of the 'code_review_l2' assignment names agent ${gone}, which no longer exists`,
        ) as unknown,
      });
    });

    it('a missing change request refuses every type asked for', async () => {
      const missing = '00000000-0000-4000-8000-000000000aff';

      const out = await resolvePanels(ports(), {
        changeRequestId: missing,
        activityTypes: ['design_review_l2', 'cr_reviewer'],
        level: 2,
      });
      expect(Object.keys(out)).toEqual(['design_review_l2', 'cr_reviewer']);
      for (const resolution of Object.values(out)) {
        expect(resolution).toEqual({
          kind: 'refused',
          reason: `Change request ${missing} was not found, so no panel could be resolved.`,
        });
      }
    });

    it('a resolver that throws refuses that type alone', async () => {
      setPanel(globalRow('design_review_l2'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);
      const real = getEffectiveAgentResolver();
      const failing: ResolvePanelsPorts = {
        ...ports(),
        effectiveAgents: {
          resolve: (input) =>
            input.activityType === 'plan_review_l2'
              ? Promise.reject(new Error('connection reset'))
              : real.resolve(input),
        },
      };

      const out = await resolvePanels(failing, {
        changeRequestId: CR_ID,
        activityTypes: ['plan_review_l2', 'design_review_l2'],
        level: 2,
      });
      expect(out['plan_review_l2']).toEqual({
        kind: 'refused',
        reason: "The assignment for 'plan_review_l2' could not be resolved: connection reset",
      });
      expect(out['design_review_l2']?.kind).toBe('panel');
    });

    it('a CR lookup that throws refuses every type', async () => {
      const failing: ResolvePanelsPorts = {
        ...ports(),
        changeRequests: { findById: () => Promise.reject(new Error('timeout')) },
      };

      await expect(
        resolvePanels(failing, {
          changeRequestId: CR_ID,
          activityTypes: ['code_review_l1'],
          level: 1,
        }),
      ).resolves.toEqual({
        code_review_l1: {
          kind: 'refused',
          reason: `Change request ${CR_ID} could not be read: timeout`,
        },
      });
    });
  });

  it('several types in one call, each resolved on its own', async () => {
    const design = setPanel(globalRow('design_review_l2'), AGENTS.consolidator, [
      AGENTS.claude,
      AGENTS.gpt,
    ]);
    setPanel(globalRow('design_review_ops'), AGENTS.consolidator, [AGENTS.claude]);

    const out = await resolve(
      ['design_review_l2', 'design_review_security', 'design_review_ops', 'design_review_l2'],
      2,
    );
    // One key per type, in the order asked, the repeat folded in.
    expect(Object.keys(out)).toEqual([
      'design_review_l2',
      'design_review_security',
      'design_review_ops',
    ]);
    expect(out['design_review_l2']).toEqual({
      kind: 'panel',
      panel: {
        assignmentId: design.id,
        consolidatorAgentId: AGENTS.consolidator,
        members: [
          { key: 'm1', agentId: AGENTS.claude, family: 'anthropic' },
          { key: 'm2', agentId: AGENTS.gpt, family: 'openai' },
        ],
        reviseBy: 'panel',
      },
    });
    expect(out['design_review_security']).toEqual({ kind: 'single' });
    expect(out['design_review_ops']?.kind).toBe('refused');
  });

  describe('a review runs one reviewer: a saved review panel resolves single', () => {
    // The real contracts, reviewer capabilities and all.
    beforeEach(() => {
      resetStructuredContracts();
      registerActivityContracts();
    });

    it('a global review panel resolves as its consolidator alone, at every level', async () => {
      setPanel(globalRow('design_review_l2'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);
      setPanel(globalRow('plan_review_l3'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);
      setPanel(globalRow('code_review_l2'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);
      setPanel(globalRow('cr_reviewer'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);

      for (const level of [1, 2, 3] as const) {
        expect(
          await resolve(
            ['design_review_l2', 'plan_review_l3', 'code_review_l2', 'cr_reviewer'],
            level,
          ),
        ).toEqual({
          design_review_l2: { kind: 'single' },
          plan_review_l3: { kind: 'single' },
          code_review_l2: { kind: 'single' },
          cr_reviewer: { kind: 'single' },
        });
      }
    });

    it('a change-request or level-keyed review panel resolves single too', async () => {
      addRow('code_review_l3', { scopeLevel: 'change_request', crId: CR_ID }, AGENTS.consolidator, [
        AGENTS.claude,
        AGENTS.gpt,
      ]);
      addRow(
        'plan_review_l2',
        { scopeLevel: 'global' },
        AGENTS.consolidator,
        [AGENTS.claude, AGENTS.gpt],
        2,
      );

      expect(await resolve(['code_review_l3', 'plan_review_l2'], 2)).toEqual({
        code_review_l3: { kind: 'single' },
        plan_review_l2: { kind: 'single' },
      });
    });

    it('a review panel the panel rules would refuse is never refused — the step runs, it does not park', async () => {
      const gone = '00000000-0000-4000-8000-000000000acf';
      setPanel(globalRow('design_review_l3'), AGENTS.consolidator, [AGENTS.claude, PERSON]);
      setPanel(globalRow('plan_review_l2'), AGENTS.consolidator, [AGENTS.claude]);
      setPanel(globalRow('design_review_security'), AGENTS.consolidator, [AGENTS.claude, gone]);

      expect(
        await resolve(['design_review_l3', 'plan_review_l2', 'design_review_security'], 3),
      ).toEqual({
        design_review_l3: { kind: 'single' },
        plan_review_l2: { kind: 'single' },
        design_review_security: { kind: 'single' },
      });
    });

    it('a type that is no review keeps its panel refusal', async () => {
      setPanel(globalRow('developer'), AGENTS.consolidator, [AGENTS.claude, AGENTS.gpt]);

      expect((await resolve(['developer'], 2))['developer']?.kind).toBe('refused');
    });
  });
});
