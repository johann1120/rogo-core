// The activities page's agent create sends the subscription chain (subscription-fallback D4, R3):
// the choice is made from the activity — main, then up to two fallbacks — and the API checks it.

import { afterEach, describe, expect, it, vi } from 'vitest';

const serverFetch = vi.fn();
vi.mock('@/shared/lib/serverFetch', () => ({
  serverFetch: (...args: unknown[]): unknown => serverFetch(...args) as unknown,
}));
const { revalidatePath } = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath }));
// The real module builds an Auth0 client on import; the action only needs the
// class to tell the API's refusal from any other failure.
const { ApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    constructor(
      message: string,
      public readonly code: string,
      public readonly status: number,
    ) {
      super(message);
    }
  }
  return { ApiError };
});
vi.mock('@/shared/lib/apiClient', () => ({ ApiError }));

const { clearAssignmentAction, createAgentAction, setAssignmentAction } = await import('./actions');

afterEach(() => {
  serverFetch.mockReset();
});

describe('createAgentAction (activities)', () => {
  it('sends the chain in the configuration, and none when there is none', async () => {
    serverFetch.mockResolvedValue({ data: { id: 'a-1' } });
    await createAgentAction({
      description: '',
      type: 'model',
      profile: 'headless-claude-sonnet-5-5',
      isActive: true,
      subscriptionFallbacks: [
        { profile: 'headless-codex-gpt-6-1-sol', effort: 'high' },
        { profile: 'headless-grok-4-6', effort: 'xhigh' },
      ],
    });
    await createAgentAction({
      description: '',
      type: 'model',
      profile: 'headless-claude-sonnet-5-5',
      isActive: true,
    });
    const bodies = serverFetch.mock.calls.map(
      ([, init]) => JSON.parse((init as { body: string }).body) as { configuration: unknown },
    );
    expect(bodies.map((b) => b.configuration)).toEqual([
      {
        profile: 'headless-claude-sonnet-5-5',
        parameters: {},
        subscriptionFallbacks: [
          { profile: 'headless-codex-gpt-6-1-sol', effort: 'high' },
          { profile: 'headless-grok-4-6', effort: 'xhigh' },
        ],
      },
      { profile: 'headless-claude-sonnet-5-5', parameters: {} },
    ]);
  });
});

// A step's assignment, one agent or a panel (_plans/review-panels.md, 6.1). The API's refusal — a
// panel rule, or the L3 family rule — is the whole answer, so it comes back as `{error}`: a thrown
// server action is masked in production and the editor could show nothing.
function sentBody(): unknown {
  const [path, init] = serverFetch.mock.calls[0] as [string, { method: string; body: string }];
  expect(path).toBe('/api/activity-assignments');
  expect(init.method).toBe('PUT');
  return JSON.parse(init.body);
}

describe('setAssignmentAction', () => {
  const CONSOLIDATOR = '00000000-0000-4000-8000-000000000048';
  const SOL = '00000000-0000-4000-8000-000000000049';
  const MEMBERS = ['00000000-0000-4000-8000-000000000046', SOL];
  const base = {
    activityType: 'design_review_l2',
    scopeLevel: 'global' as const,
    scopeId: null,
    assuranceLevel: null,
  };

  it('sends the members in order, with the consolidator as the agent', async () => {
    serverFetch.mockResolvedValue({ data: {} });
    const result = await setAssignmentAction({
      ...base,
      agentId: CONSOLIDATOR,
      panelMemberIds: MEMBERS,
    });
    expect(result).toEqual({ error: null });
    expect(sentBody()).toEqual({ ...base, agentId: CONSOLIDATOR, panelMemberIds: MEMBERS });
  });

  it('sends no members for one agent, which takes a panel off the row', async () => {
    serverFetch.mockResolvedValue({ data: {} });
    await setAssignmentAction({ ...base, agentId: CONSOLIDATOR, panelMemberIds: [] });
    expect(sentBody()).toEqual({ ...base, agentId: CONSOLIDATOR, panelMemberIds: [] });
  });

  it('returns the API’s refusal instead of throwing it', async () => {
    const refusal =
      "Agent 'codex-headless-gpt-6-1-sol-medium' is on the panel twice. Each member must be a different agent.";
    serverFetch.mockRejectedValue(new ApiError(refusal, 'PANEL_REFUSED', 422));
    const result = await setAssignmentAction({
      ...base,
      agentId: CONSOLIDATOR,
      panelMemberIds: [SOL, SOL],
    });
    expect(result).toEqual({ error: refusal });
  });

  it('still throws a failure that is not the API’s answer', async () => {
    serverFetch.mockRejectedValue(new Error('socket hang up'));
    await expect(setAssignmentAction({ ...base, agentId: CONSOLIDATOR })).rejects.toThrow(
      'socket hang up',
    );
  });
});

// The step editor's "Clear this override" (moved from the web e2e `activities/spine.spec.ts`):
// the row set at this scope is deleted, and the Activities pages read again, so the row reads the
// level it inherits from.
describe('clearAssignmentAction', () => {
  it('deletes the assignment and reads the Activities pages again', async () => {
    serverFetch.mockResolvedValue(null);
    revalidatePath.mockClear();
    await clearAssignmentAction('assignment-1');
    expect(serverFetch).toHaveBeenCalledWith('/api/activity-assignments/assignment-1', {
      method: 'DELETE',
    });
    expect(revalidatePath.mock.calls).toEqual([
      ['/activities'],
      ['/change-requests/[id]/activities', 'page'],
    ]);
  });
});
