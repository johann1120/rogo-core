import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CATALOG_AGENT_IDS,
  globalDefaultPolicy,
  HEADLESS_ACTIVITIES,
} from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import { resolvePanels } from '../../../src/agent-execution/core/assignments/resolve-panels.js';
import { subscriptionChainAssignments } from '../../../src/agent-execution/core/assignments/subscription-chain-policy.js';
import { getAgentService } from '../../../src/agent-execution/core/ports/AgentService.port.js';
import { getEffectiveAgentResolver } from '../../../src/agent-execution/core/ports/EffectiveAgentResolver.port.js';
import { liveActivityTypes } from '../../../src/change-requests/core/activities/activity-types.js';
import type { AssuranceLevel } from '../../../src/change-requests/core/domain/assurance-level.js';
import { getChangeRequestService } from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { ActivityAgent, Agent, ChangeRequest } from '../../../src/shared/core/domain/types.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const TYPE = 'test_determination';
const CR_ID = '00000000-0000-4000-8000-000000000d51';
const SESSION = '00000000-0000-4000-8000-000000000030';
const { claudeChain: OPUS, gptChain: SOL } = CATALOG_AGENT_IDS;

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

function seedCr(h: TestHarness): void {
  const cr: ChangeRequest = {
    id: CR_ID,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 971,
    slug: 'cr-971',
    title: 'test determination assignments',
    description: null,
    status: 'planning',
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: 'feature/cr-971',
    worktreePath: '/fake/wt',
    kind: null,
    prUrl: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    revision: 0,
  };
  h.store.changeRequests.set(CR_ID, cr);
}

function seedTable(h: TestHarness): void {
  const rows = subscriptionChainAssignments().filter((row) => row.activityType === TYPE);
  for (const [index, row] of rows.entries()) {
    const id = `00000000-0000-4000-8000-${String(index + 1).padStart(12, 'd')}`;
    const stored: ActivityAgent = {
      id,
      activityType: TYPE,
      agentId: row.agentId,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
      assuranceLevel: row.assuranceLevel ?? null,
      source: 'operator',
      clientId: null,
      customerId: null,
      repositoryId: TEST_IDS.repositoryId,
      changeRequestId: null,
      panelMemberIds: [...row.members],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    h.store.activityAgents.set(id, stored);
  }
}

async function inForce(level: AssuranceLevel) {
  const resolved = await getEffectiveAgentResolver().resolve({
    activityType: TYPE,
    repositoryId: TEST_IDS.repositoryId,
    changeRequestId: CR_ID,
    assuranceLevel: level,
  });
  const panels = await resolvePanels(
    {
      changeRequests: getChangeRequestService(),
      effectiveAgents: getEffectiveAgentResolver(),
      agents: getAgentService(),
    },
    { changeRequestId: CR_ID, activityTypes: [TYPE], level },
  );
  return {
    agentId: resolved?.assignment.agentId ?? null,
    panel: new Map(Object.entries(panels)).get(TYPE),
  };
}

describe('the test determination’s assignments in force', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
    headless(harness, OPUS, 'opus', 'anthropic', 'claude_code');
    headless(harness, SOL, 'sol', 'openai', 'codex');
    seedCr(harness);
    seedTable(harness);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it.each([1, 2] as const)('level %i runs one agent, Sol', async (level) => {
    expect(await inForce(level)).toEqual({ agentId: SOL, panel: { kind: 'single' } });
  });

  it('level 3 runs the design panel’s seats: Opus and Sol decide, Opus consolidates alone on a revise', async () => {
    const out = await inForce(3);
    expect(out.agentId).toBe(OPUS);
    expect(out.panel).toMatchObject({
      kind: 'panel',
      panel: {
        consolidatorAgentId: OPUS,
        members: [
          { key: 'm1', agentId: OPUS, family: 'anthropic' },
          { key: 'm2', agentId: SOL, family: 'openai' },
        ],
        reviseBy: 'consolidator',
      },
    });
  });

  it('is a live headless type: Sol on a rig by default, the null agent elsewhere', () => {
    expect(liveActivityTypes().map((def) => def.type)).toContain(TYPE);
    expect(HEADLESS_ACTIVITIES.has(TYPE)).toBe(true);
    expect(globalDefaultPolicy('dsh').defaultAgentFor(TYPE)).toBe(SOL);
    expect(globalDefaultPolicy(null).defaultAgentFor(TYPE)).toBe(CATALOG_AGENT_IDS.nullAgent);
  });
});
