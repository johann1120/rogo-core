// Workspace tools use their narrow ports and the existing approval mechanism. These never start
// a child process: the Docker/git process cases live in the real project beside this spec.
import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FakeAskHotfix,
  FakeAskSandbox,
} from '../../src/change-requests/core/ports/__fakes__/FakeAskWorkspace.js';
import {
  registerAskHotfix,
  registerAskSandbox,
} from '../../src/change-requests/core/ports/AskWorkspace.port.js';
import { getToolset } from '../../src/platform/core/agent-toolsets/Toolsets.port.js';
import type { PersonViaConversation } from '../../src/shared/core/domain/actor.js';
import { EVERYONE, SEES_ALL } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

let h: TestHarness;
let hotfix: FakeAskHotfix;
let sandbox: FakeAskSandbox;
beforeEach(() => {
  h = buildTestApp();
  hotfix = new FakeAskHotfix();
  sandbox = new FakeAskSandbox();
  registerAskHotfix(hotfix);
  registerAskSandbox(sandbox);
});
afterEach(() => {
  resetAllPorts();
});
const caller = (access: 'full' | 'confined' = 'confined'): PersonViaConversation => ({
  kind: 'person_via_model',
  way: 'conversation',
  sub: 'ada@example.com',
  conversationId: randomUUID(),
  model: 'fake-model',
  customerId: TEST_IDS.customerId,
  access,
});

function tool(name: string) {
  const found = getToolset('rogo-cr').tools.find((row) => row.name === name);
  if (found === undefined) throw new Error(`No ${name} tool.`);
  return found;
}

describe('Ask workspace tools', () => {
  it('runs a script through the sandbox port with a server job id and only candidate copy edits', async () => {
    const cr = await seedChangeRequest(h, { title: 'Sandbox', status: 'implementation' });
    const by = caller();
    await tool('cr_run_check').run(
      by,
      {
        changeRequestId: cr.id,
        script: 'test',
        edits: [{ path: 'src/fix.ts', content: 'candidate' }],
      },
      SEES_ALL,
    );
    expect(sandbox.calls).toEqual([
      expect.objectContaining({
        changeRequestId: cr.id,
        repositoryId: cr.repositoryId,
        conversationId: by.conversationId,
        jobId: expect.stringMatching(/^[a-f0-9-]{36}$/),
        edits: [{ path: 'src/fix.ts', content: 'candidate' }],
      }),
    ]);
    expect(h.approvals.all()).toEqual([]);
  });

  it('confined hotfix edits await approval and execute against the approved worktree fingerprint', async () => {
    const cr = await seedChangeRequest(h, { title: 'Hotfix', status: 'design' });
    const act = tool('cr_hotfix').act;
    if (act === undefined) throw new Error('No hotfix approval handle.');
    const by = caller();
    const filed = await act.request(
      by,
      {
        changeRequestId: cr.id,
        operation: 'edit',
        edits: [{ path: 'src/fix.ts', content: 'fixed' }],
        reason: 'The person asked for the fix.',
      },
      EVERYONE,
    );
    expect(hotfix.calls).toEqual([]);
    expect(filed.summary).toContain('Edit on hotfix/fake');
    const approved = await request(h.app)
      .post(`/api/agent-approvals/${filed.requestId}/approve`)
      .set('x-test-user', 'ada@example.com');
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(hotfix.calls).toEqual([
      expect.objectContaining({
        operation: 'edit',
        conversationId: by.conversationId,
        repositoryId: cr.repositoryId,
        targetBranch: h.store.changeRequests.get(cr.id)?.targetBranch,
      }),
    ]);
  });

  it('a hotfix changed since its card was filed is stale and does not commit', async () => {
    const cr = await seedChangeRequest(h, { title: 'Hotfix changed', status: 'design' });
    const act = tool('cr_hotfix').act;
    if (act === undefined) throw new Error('No hotfix approval handle.');
    const filed = await act.request(
      caller(),
      {
        changeRequestId: cr.id,
        operation: 'commit',
        edits: [],
        message: 'Fix',
        reason: 'The person asked.',
      },
      EVERYONE,
    );
    hotfix.state = { ...hotfix.state, head: 'other-head', tree: 'other-tree' };
    await request(h.app)
      .post(`/api/agent-approvals/${filed.requestId}/approve`)
      .set('x-test-user', 'ada@example.com');
    const outcome = await h.approvals.byId(filed.requestId);
    expect(outcome?.status).toBe('failed');
    expect(outcome?.result).toMatchObject({ code: 'stale' });
    expect(hotfix.calls).toEqual([]);
  });
});
