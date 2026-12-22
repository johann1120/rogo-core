// The same Ask act is carded under confined and executes immediately under full. These use the
// real tool catalog, guard, act mechanism and services over the integration harness's ports.
import { randomUUID } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import type { ConversationView } from '../../src/agent-execution/core/ports/Conversations.port.js';
import type { AskAccess } from '../../src/shared/core/domain/ask-access.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetAllPorts();
});

function view(access: AskAccess): ConversationView {
  const id = randomUUID();
  return {
    id,
    purpose: 'assist',
    type: 'ask',
    ref: { kind: 'ask' },
    askAccess: access,
    customerId: TEST_IDS.customerId,
    openedBy: 'ada@example.com',
    state: 'open',
    sessionKey: `assist:${id}`,
    live: false,
  };
}

async function mount(access: AskAccess) {
  return new ConversationToolsetsService({
    access: getConversationAccess,
    log: getAgentSessionLog,
  }).mount({ conversation: view(access), model: 'fake-model' });
}

describe('Ask access', () => {
  it.each([
    'confined',
    'full',
  ] as const)('%s: a work-item act keeps its caller and audits its decision', async (access) => {
    const cr = await seedChangeRequest(h, { title: 'Ask acts', status: 'design' });
    const mounted = await mount(access);
    const tool = mounted.toolsets
      .find((server) => server.serverName === 'rogo')
      ?.tools.find((row) => row.name === 'work_item_create');
    if (tool === undefined) throw new Error('work_item_create not mounted');
    const before = (await h.workItems.listSources(TEST_IDS.customerId, EVERYONE)).length;
    const output = await tool.handler(
      {
        kind: 'tech_debt',
        title: 'Make the gate actionable',
        description: 'An operator asked for this follow-up.',
        cost: 'Repeated refused submits.',
        changeRequestId: cr.id,
      },
      undefined as never,
    );
    if (access === 'confined') {
      expect(output).toMatchObject({ status: 'needs_approval' });
      expect(h.approvals.all()).toHaveLength(1);
      expect((await h.workItems.listSources(TEST_IDS.customerId, EVERYONE)).length).toBe(before);
    } else {
      expect(h.approvals.all()).toEqual([]);
      expect((await h.workItems.listSources(TEST_IDS.customerId, EVERYONE)).length).toBe(
        before + 1,
      );
      expect(h.audit.events).toContainEqual(
        expect.objectContaining({
          type: 'agent.action_taken',
          payload: expect.objectContaining({
            tool: 'work_item_create',
            agent: expect.objectContaining({
              access: 'full',
              decision: 'alone',
              approvedBy: null,
              requestId: null,
              requestedBy: expect.stringMatching(/^via:.*:ada@example\.com$/),
            }),
          }),
        }),
      );
    }
  });

  it('full offers editor-only and system aliases, while confined keeps its existing list', async () => {
    const full = await mount('full');
    const confined = await mount('confined');
    expect(full.allowedTools).toEqual(
      expect.arrayContaining([
        'mcp__rogo-ops__bench_start',
        'mcp__rogo-ops__work_item_propose',
        'mcp__rogo-ops__work_item_proposals',
        'mcp__rogo-ops__subscriptions_list',
        'mcp__rogo-cr__act',
      ]),
    );
    expect(confined.allowedTools).not.toContain('mcp__rogo-ops__bench_start');
    expect(confined.allowedTools).not.toContain('mcp__rogo-ops__work_item_propose');
  });
});
