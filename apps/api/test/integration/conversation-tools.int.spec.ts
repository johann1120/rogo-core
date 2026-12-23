// A person's reads through a conversation's model (_plans/mvp-rework/12-authorize-by-permissions.md,
// B4, "How to test it works"): the real `rogo-cr` toolset on the in-memory harness, guarded and
// mounted on a hosted session (`FakeAgentSession.invokeTool`, by wire name). `explain_cr` as an
// Engineer of the CR's customer answers the CR with its people renamed; a Viewer of another
// customer is told "Not found." in their own conversation and in one of no customer; the tool a
// Viewer is not offered is not on the session at all.
//
// 11's `mountToolsets` (R5) is what opens a real session with these servers; until then the spec
// builds them as it will (`offeredTools` + `guardedServer`). The act cases (a card, a click) are B5.

import { randomUUID } from 'node:crypto';

import { crWhyResultSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type GuardWay,
  guardedServer,
  offeredTools,
} from '../../src/agent-execution/core/conversations/tool-guard.js';
import { PeopleBook } from '../../src/agent-execution/core/domain/model-redaction.js';
import type { AgentSessionParams } from '../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { getToolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import { FakeAgentSession } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';

import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const OTHER_CUSTOMER = '00000000-0000-4000-8000-0000000000ff';
const ENGINEER = 'auth0|engineer-1';
const VIEWER_ELSEWHERE = 'auth0|viewer-9';
const ADA = 'auth0|ada-1234';

let h: TestHarness;
let customerId: string;

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

// A hosted session with the `rogo-cr` toolset mounted for this person in this conversation.
async function sessionFor(sub: string, way: GuardWay): Promise<FakeAgentSession> {
  const toolset = getToolset('rogo-cr');
  const candidates = toolset.tools.map((tool) => ({ toolset: toolset.id, tool }));
  const offered = await offeredTools(sub, way, candidates);
  const server = guardedServer(toolset, offered, {
    way,
    callerOf: () => sub,
    book: new PeopleBook(sub),
  });
  const params: AgentSessionParams = {
    cwd: '/fake/wt',
    initialPrompt: 'Explain this change request.',
    model: 'fake-model',
    permissionMode: 'default',
    authMode: 'none',
    toolsets: [server],
  };
  return new FakeAgentSession(randomUUID(), [], params);
}

const conversationOf = (customer: string | null): GuardWay => ({
  way: 'conversation',
  conversationId: randomUUID(),
  customerId: customer,
  model: 'fake-model',
});

beforeEach(() => {
  h = buildTestApp();
  customerId = first(h.store.customers.values()).id;
  registerGrants(
    new FakeGrants()
      .grant(ENGINEER, 'engineer', customerId)
      .grant(VIEWER_ELSEWHERE, 'viewer', OTHER_CUSTOMER),
  );
});

afterEach(() => {
  resetAllPorts();
});

describe('reads through a conversation', () => {
  it('explain_cr as an Engineer: the CR, its redo requesters renamed', async () => {
    const cr = await seedChangeRequest(h, { title: 'Redone', status: 'design' });
    const way = conversationOf(customerId);
    if (way.way !== 'conversation') throw new Error('a conversation');
    for (const requestedBy of [ADA, `via:${way.conversationId}:${ENGINEER}`]) {
      await getRedoRequests().create({
        changeRequestId: cr.id,
        stepIndex: 0,
        phaseId: null,
        stepKey: 'default-cr-1--solution_architect/cycle-1',
        label: 'Design',
        instructions: null,
        updateBase: false,
        replaces: null,
        requestedBy,
      });
    }
    const session = await sessionFor(ENGINEER, way);
    const result = await session.invokeTool('mcp__rogo-cr__explain_cr', { changeRequestId: cr.id });
    expect(result.outcome).toBe('result');
    if (result.outcome !== 'result') return;
    const explained = result.value as {
      changeRequestId: string;
      redoRequests: { requestedBy: { kind: string; name: string } }[];
    };
    expect(explained.changeRequestId).toBe(cr.id);
    expect(explained.redoRequests.map((r) => r.requestedBy)).toEqual([
      { kind: 'person_via_model', name: 'you' },
      { kind: 'person', name: 'person 1' },
    ]);
    expect(JSON.stringify(explained)).not.toMatch(/ada-1234|engineer-1/);
  });

  it('reads diagnosis evidence for the selected CR under the caller’s grants', async () => {
    const cr = await seedChangeRequest(h, { title: 'Diagnosis', status: 'design' });
    const session = await sessionFor(ENGINEER, conversationOf(customerId));
    const result = await session.invokeTool('mcp__rogo-cr__cr_why', { changeRequestId: cr.id });
    expect(result.outcome).toBe('result');
    if (result.outcome !== 'result') return;
    expect(crWhyResultSchema.parse(result.value)).toMatchObject({
      changeRequestId: cr.id,
      title: 'Diagnosis',
      problem: null,
      checks: expect.stringContaining('No local verification'),
      documents: [],
    });
    const other = await sessionFor(VIEWER_ELSEWHERE, conversationOf(OTHER_CUSTOMER));
    expect(await other.invokeTool('mcp__rogo-cr__cr_why', { changeRequestId: cr.id })).toEqual({
      outcome: 'error',
      message: 'Not found.',
    });
  });

  it('explain_cr as a Viewer of another customer: Not found, in their conversation or one of none', async () => {
    const cr = await seedChangeRequest(h, { title: 'Theirs', status: 'design' });
    for (const way of [conversationOf(OTHER_CUSTOMER), conversationOf(null)]) {
      const session = await sessionFor(VIEWER_ELSEWHERE, way);
      const result = await session.invokeTool('mcp__rogo-cr__explain_cr', {
        changeRequestId: cr.id,
      });
      expect(result).toEqual({ outcome: 'error', message: 'Not found.' });
    }
  });
});
