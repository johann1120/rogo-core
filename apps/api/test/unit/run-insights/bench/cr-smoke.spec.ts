import { describe, expect, it, vi } from 'vitest';
import { runCrSmoke } from '../../../../scripts/design-bench/cr-smoke.js';
import type { Api } from '../../../../scripts/design-bench/stack.js';

import {
  CATALOG_AGENT_IDS,
  globalDefaultPolicy,
  HEADLESS_ACTIVITIES,
} from '../../../../src/agent-execution/core/assignments/global-default-policy.js';

function bodyOf(init?: RequestInit): unknown {
  if (typeof init?.body !== 'string') throw new Error('Missing body');
  return JSON.parse(init.body);
}

const atReview = (state: string) => ['review', 'review-missing'].includes(state);

function pendingTickets(state: string, polls: number) {
  return atReview(state) && polls > 0 && polls <= 4
    ? [{ id: 'ticket', activityType: 'integration_review', status: 'pending' }]
    : [];
}

function sessionOf(state: string, activityType: string) {
  const none =
    ['missing', 'review-missing'].includes(state) ||
    ['local_verification', 'remote_ci'].includes(activityType);
  return none ? null : { model: 'live' };
}

const TREE = new Map([
  ['/clients/00000000-0000-4000-8000-000000000101/customers', { id: 'c', name: 'shyfox' }],
  ['/customers/c/products', { id: 'p', name: 'rogo-mvp-test' }],
  ['/products/p/projects', { id: 'existing-project', name: 'rogo-mvp-test' }],
]);

function harness(state: string) {
  const { defaultAgentFor } = globalDefaultPolicy('dsh');
  const agentFor = (type: string) =>
    type === 'remote_ci' ? CATALOG_AGENT_IDS.system : defaultAgentFor(type);
  const records = [
    'solution_architect',
    'release_planner',
    'developer',
    'code_review_l1',
    'local_verification',
    'design_review_l2',
    'plan_review_l2',
    'remote_ci',
  ].map((activityType) => ({
    activityType,
    agentId: state === 'stub' ? CATALOG_AGENT_IDS.nullAgent : agentFor(activityType),
    status: 'success',
    session: sessionOf(state, activityType),
  }));
  const removed: string[] = [];
  let started = false;
  const releases: string[] = [];
  const created: string[] = [];
  const approvals: unknown[] = [];
  let polls = 0;
  const statusOf = () => {
    if (!started) return 'draft';
    if (['stub', 'missing'].includes(state)) return 'completed';
    if (atReview(state)) return polls++ < 4 ? 'final_review' : 'completed';
    if (state !== 'stop') return state;
    return polls++ < 2 ? 'paused' : 'completed';
  };
  const reply = (route: string, init?: RequestInit): unknown => {
    if (init?.method === 'DELETE') {
      removed.push(route);
      return;
    }
    const existing = TREE.get(route);
    if (existing) return state === 'no-project' ? [] : [existing];
    if (route.endsWith('/resolve')) {
      approvals.push([route, bodyOf(init)]);
      return {};
    }
    if (route.startsWith('/activity-assignments/effective'))
      return [...HEADLESS_ACTIVITIES].map((activityType) => ({
        activityType,
        effective: {
          agentId:
            state === 'null-default' ? CATALOG_AGENT_IDS.nullAgent : defaultAgentFor(activityType),
        },
      }));
    if (route === '/dev/change-requests') {
      const body = bodyOf(init);
      expect(body).toMatchObject({
        repositoryId: 'repositories',
        targetBranch: 'develop',
        autoMerge: true,
        start: false,
        intakeResult: {
          verdict: { outcome: 'proceed' },
          requirements: expect.arrayContaining([expect.objectContaining({ id: 'R1' })]),
        },
      });
      expect(body).toMatchObject({
        assignments: [{ activityType: 'remote_ci', agentId: CATALOG_AGENT_IDS.system }],
      });
      return { id: 'owned' };
    }
    if (route.includes('intake') || route.includes('work-items'))
      throw new Error('Expected a direct CR');
    if (route.endsWith('/release') && init?.method === 'POST') {
      releases.push(route);
      return {};
    }
    if (route.endsWith('/snapshot')) {
      return {
        changeRequest: {
          status: statusOf(),
          autoMerge: true,
          targetBranch: 'develop',
          repositoryId: state === 'wrong' ? 'other' : 'repositories',
          crNumber: 42,
        },
        projection: {
          state: {
            control: { paused: state === 'paused' },
            park: { kind: 'stop_point', cause: { kind: 'system', code: 'repository_stop_policy' } },
          },
        },
        phases: [{ phase: { status: 'completed' }, activityRecords: records }],
        crActivityRecords: [],
        openTickets: pendingTickets(state, polls),
      };
    }
    if (route.endsWith('/start')) {
      started = true;
      return {};
    }
    created.push(route);
    expect(bodyOf(init)).toMatchObject({ projectId: 'existing-project' });
    return { id: route.slice(1) };
  };
  const api: Api = <T>(route: string, init?: RequestInit) =>
    Promise.resolve({ data: reply(route, init) } as T);
  const fixture = {
    url: 'file:///sample-repo.git',
    clonePath: 'fixture/sample-repo',
    verify: (n: number) => Promise.resolve(`merge-${String(n)}`),
    dispose: () => {
      removed.push('fixture');
      return Promise.resolve();
    },
  };
  const controller = new AbortController();
  return {
    removed,
    releases,
    created,
    approvals,
    started: () => started,
    run: () =>
      runCrSmoke(
        api,
        fixture,
        'test',
        (event) => {
          if (state === 'cancel' && event.event === 'cr') controller.abort();
        },
        controller.signal,
      ),
  };
}

describe('sample CR', () => {
  it.each(['stub', 'missing', 'null-default'])('refuses a false pass for %s', async (state) => {
    const test = harness(state);
    const result = await test.run();
    expect(result.landed).toBeUndefined();
    expect(result.errors[0]).toMatch(
      /Null agent|Missing model evidence|Unexpected stable assignment/,
    );
    expect(test.started()).toBe(state !== 'null-default');
    expect(test.removed.at(-1)).toBe('fixture');
  });

  it('approves its integration review once and lands', async () => {
    vi.useFakeTimers();
    try {
      const test = harness('review');
      const pending = test.run();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toMatchObject({
        errors: [],
        landed: 'merge-42',
        runs: expect.arrayContaining([{ activity: 'developer', model: 'live' }]),
      });
      expect(test.releases).toEqual([]);
      expect(test.approvals).toEqual([
        [
          '/change-requests/owned/tickets/ticket/resolve',
          { outcome: 'approved', comments: 'Approved by the post-deploy sample run' },
        ],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not approve a review without model evidence', async () => {
    const test = harness('review-missing');
    const result = await test.run();
    expect(result.errors[0]).toContain('Missing model evidence');
    expect(test.approvals).toEqual([]);
  });

  it('runs in the existing shyfox project and creates only its repository', async () => {
    const test = harness('completed');
    await test.run();
    expect(test.created).toEqual(['/repositories']);
    const missing = harness('no-project');
    const result = await missing.run();
    expect(result.errors[0]).toContain('Missing shyfox');
    expect(missing.created).toEqual([]);
    expect(missing.removed).toEqual(['fixture']);
  });

  it('releases the sample once at its repository stop and waits for completion', async () => {
    vi.useFakeTimers();
    try {
      const test = harness('stop');
      const pending = test.run();
      await vi.advanceTimersByTimeAsync(3000);
      expect(await pending).toMatchObject({ errors: [], landed: 'merge-42' });
      expect(test.releases).toEqual(['/change-requests/owned/release']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops a stalled CR and removes its work', async () => {
    vi.useFakeTimers();
    try {
      const test = harness('implementing');
      const pending = test.run();
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      const result = await pending;
      expect(result.errors[0]).toContain('No CR progress');
      expect(test.removed).toContain('/change-requests/owned');
      expect(test.removed.at(-1)).toBe('fixture');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    'wrong',
    'blocked',
    'paused',
    'completed',
    'cancel',
  ])('cleans up only the sample for %s', async (state) => {
    const test = harness(state);
    const result = await test.run();
    expect(test.releases).toEqual([]);
    expect(test.started()).toBe(state !== 'wrong' && state !== 'cancel');
    expect(result.landed).toBe(state === 'completed' ? 'merge-42' : undefined);
    expect(result.errors.length).toBe(state === 'completed' ? 0 : 1);
    expect(test.removed).toEqual([
      '/change-requests/owned',
      '/repositories/repositories',
      'fixture',
    ]);
  });
});
