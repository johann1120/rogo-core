import { describe, expect, it, vi } from 'vitest';
import { runCrSmoke } from '../../../../scripts/design-bench/cr-smoke.js';
import type { Api } from '../../../../scripts/design-bench/stack.js';

function harness(state: string) {
  const removed: string[] = [];
  let started = false;
  const releases: string[] = [];
  let polls = 0;
  const statusOf = () => {
    if (!started) return 'draft';
    if (state !== 'stop') return state;
    return polls++ < 2 ? 'paused' : 'completed';
  };
  const reply = (route: string, init?: RequestInit): unknown => {
    if (init?.method === 'DELETE') {
      removed.push(route);
      return;
    }
    if (route.startsWith('/activities'))
      return [{ activityType: 'developer', isActive: true, mode: 'agent' }];
    if (route.startsWith('/cr-intake/'))
      return { intake: { status: 'submitted', verdict: 'proceed', submittedVersion: 1 } };
    if (route.endsWith('/approve')) return [{ changeRequestId: 'owned' }];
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
        phases: [{ phase: { status: 'completed' }, activityRecords: [] }],
        crActivityRecords: [],
        openTickets: [],
      };
    }
    if (route.endsWith('/start')) {
      started = true;
      return {};
    }
    return { id: route.slice(1) };
  };
  const api: Api = <T>(route: string, init?: RequestInit) =>
    Promise.resolve({ data: reply(route, init) } as T);
  const fixture = {
    name: 'fixture',
    url: 'file:///sample-repo.git',
    clonePath: 'fixture/sample-repo',
    verify: (n: number) => Promise.resolve(`merge-${String(n)}`),
    removeIntake: () => {
      removed.push('intake');
      return Promise.resolve();
    },
    dispose: () => {
      removed.push('fixture');
      return Promise.resolve();
    },
  };
  const controller = new AbortController();
  return {
    removed,
    releases,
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
      await vi.advanceTimersByTimeAsync(45_000);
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
      'intake',
      '/work-items/work-items?customerId=customers',
      '/clients/clients',
      'fixture',
    ]);
  });
});
