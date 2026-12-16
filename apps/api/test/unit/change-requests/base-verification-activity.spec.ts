// `baseVerificationFn` and the worker's base-run slots (_plans/early-lint-and-lint-limits.md 3.3,
// Phase 4, Notes): the run goes through the executor as the `base_verification` activity (its own
// record, the system agent's handler); a base already checked returns at once; a run takes a slot
// and frees it; one waiting for a slot gives up when its change request's plan has started,
// recording the base unavailable; the frozen limits reach the run; the run's own failure is
// recorded by its record activity. base-verification-runs-the-developer-gate-checks Phase 1: the
// developer's checks reach the run, and a fact is a result only for the commands it was keyed by.
import { afterEach, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  VerificationResult,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { baseVerificationHandler } from '../../../src/change-requests/infrastructure/agents/system/base-verification.js';
import { BaseRunSlots } from '../../../src/change-requests/infrastructure/temporal/activities/base-run-slots.js';
import {
  makeBaseVerificationFn,
  makeRecordBaseVerificationUnavailableFn,
} from '../../../src/change-requests/infrastructure/temporal/activities/base-verification.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { frozenValue } from '../../../src/platform/core/domain/settings/frozen.js';
import { headlessRunCapsOf } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import type { WorkerPorts } from '../../../src/shared/infrastructure/temporal/worker-ports.js';

const PLANNER = 'cr/release_planner';

const GREEN: VerificationResult = {
  packageManager: 'pnpm',
  checks: [{ name: 'lint', command: 'pnpm run lint', exitCode: 0, ok: true, outputTail: '' }],
};

async function harness(
  frozen: Record<string, unknown> | null = null,
  answer: VerificationResult = GREEN,
) {
  const store = createInMemoryStore();
  const crs = new FakeChangeRequestService(store);
  const now = new Date();
  store.repositories.set('repo-1', {
    id: 'repo-1',
    projectId: 'project-1',
    name: 'fixture',
    description: null,
    repoUrl: 'file:///fixture.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: { verification: { install: false } },
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  const cr = await crs.create({ repositoryId: 'repo-1', title: 'base run', requirements: 'r' });
  const row = store.changeRequests.get(cr.id);
  if (row === undefined) throw new Error('no row');
  store.changeRequests.set(cr.id, { ...row, worktreePath: '/wt/cr-1', baseSha: 'base-1' });
  const calls: VerifyOptions[] = [];
  const executed: { activityType: string; stepId?: string; recordId?: string }[] = [];
  const crStore = new FakeCrStore(store);
  registerRepositoryService({
    findById: (id: string) => Promise.resolve(store.repositories.get(id) ?? null),
  } as never);
  const runner = {
    verify: (_worktree: string, options?: VerifyOptions) => {
      calls.push(options ?? {});
      return Promise.resolve(answer);
    },
  };
  // The executor as the worker has it, minus the record: the system agent's handler on the
  // context the executor builds (the CR's frozen caps).
  const executor = {
    execute: async (call: { activityType: string; stepId?: string; recordId?: string }) => {
      executed.push(call);
      const result = await baseVerificationHandler(
        {
          repositoryId: 'repo-1',
          changeRequestId: cr.id,
          caps: headlessRunCapsOf((setting) => frozenValue(frozen, setting)),
        } as AgentContext,
        { runner, store: crStore, changeRequests: crs },
      );
      return { activityRecordId: 'record-1', result };
    },
  };
  const ports = {
    changeRequests: crs,
    crStore,
    settings: { get: () => Promise.resolve(1) },
    executor,
    repositories: {
      findById: (id: string) => Promise.resolve(store.repositories.get(id) ?? null),
    },
  } as unknown as Pick<
    WorkerPorts,
    'changeRequests' | 'crStore' | 'settings' | 'executor' | 'repositories'
  >;
  return { store, crs, crStore, crId: cr.id, ports, calls, executed };
}

// The CR store as the worker reads it, with the run's position at the Planner's step.
function atPlanner(h: Awaited<ReturnType<typeof harness>>) {
  return {
    read: async (id: string) => {
      const doc = await h.crStore.read(id);
      if (doc === null) return null;
      const progress = doc.view.progress;
      return {
        ...doc,
        view: {
          ...doc.view,
          progress: {
            updatedAt: new Date(0).toISOString(),
            ...progress,
            state: {
              ...(progress?.state as object),
              position: { crStepKey: PLANNER, phaseId: null },
            },
          },
        },
      };
    },
    apply: h.crStore.apply.bind(h.crStore),
  } as never;
}

const input = (crId: string) => ({
  changeRequestId: crId,
  correlationId: 'corr',
  plannerStepKey: PLANNER,
});

afterEach(() => {
  resetRepositoryService();
});

describe('baseVerificationFn', () => {
  it('runs as the base_verification activity through the executor, with the frozen limits and the install rule', async () => {
    const h = await harness({ 'review-and-ship.verification.lintTimeoutMs': 900_000 });
    const outcome = await makeBaseVerificationFn(h.ports, new BaseRunSlots())(input(h.crId));
    expect(outcome).toEqual({ activityRecordId: 'record-1', outcome: 'passed', park: null });
    expect(h.executed).toEqual([
      expect.objectContaining({ activityType: 'base_verification', stepId: 'base_verification' }),
    ]);
    expect((await h.crStore.read(h.crId))?.view.baseVerification).toMatchObject({
      outcome: 'passed',
      baseSha: 'base-1',
    });
    // The developer's checks (base-verification-runs-the-developer-gate-checks 1.2): the
    // repository's own scripts, nothing named, its install rule and the frozen limits.
    expect(h.calls).toEqual([
      expect.objectContaining({
        install: false,
        limits: expect.objectContaining({ lintMs: 900_000, commandMs: 300_000 }) as unknown,
      }),
    ]);
    expect(h.calls[0]?.scripts).toBeUndefined();
  });

  it('a base already checked returns at once: no slot, no run', async () => {
    const h = await harness();
    const slots = new BaseRunSlots();
    const fn = makeBaseVerificationFn(h.ports, slots);
    await fn(input(h.crId));
    const held = await slots.acquire({ limit: 1 });
    // Every slot taken: a second run would have to wait — it does not, it is already recorded.
    await expect(fn(input(h.crId))).resolves.toEqual({
      activityRecordId: null,
      outcome: 'passed',
      park: null,
    });
    held?.();
    expect(h.calls).toHaveLength(1);
    expect(h.executed).toHaveLength(1);
  });

  it('before the gate, waiting for a slot when the plan has started: gives up, records unavailable, runs nothing', async () => {
    const h = await harness();
    const slots = new BaseRunSlots();
    const held = await slots.acquire({ limit: 1 });
    // The run's position is at the Planner's step.
    const read = await h.crStore.read(h.crId);
    if (read === null) throw new Error('no document');
    const progress = read.view.progress;
    const fn = makeBaseVerificationFn(
      {
        ...h.ports,
        crStore: {
          read: async (id: string) => {
            const doc = await h.crStore.read(id);
            return doc === null
              ? null
              : {
                  ...doc,
                  view: {
                    ...doc.view,
                    progress: {
                      updatedAt: new Date(0).toISOString(),
                      ...progress,
                      state: {
                        ...(progress?.state as object),
                        position: { crStepKey: PLANNER, phaseId: null },
                      },
                    },
                  },
                };
          },
          apply: h.crStore.apply.bind(h.crStore),
        } as never,
      },
      slots,
    );
    await expect(fn(input(h.crId))).resolves.toEqual({
      activityRecordId: null,
      outcome: 'unavailable',
      // The fact asks for a park; a workflow from before the gate ignores it.
      park: expect.objectContaining({ reason: 'base_unavailable' }) as unknown,
    });
    held?.();
    expect(h.calls).toEqual([]);
    expect(h.executed).toEqual([]);
    expect((await h.crStore.read(h.crId))?.view.baseVerification).toMatchObject({
      outcome: 'unavailable',
      reason: expect.stringContaining('no base-verification slot') as unknown,
    });
  });

  it('while the base gates the Planner, a run waiting for a slot never gives up: the Planner waits for it (2.4)', async () => {
    const h = await harness();
    const slots = new BaseRunSlots();
    const held = await slots.acquire({ limit: 1 });
    const fn = makeBaseVerificationFn({ ...h.ports, crStore: atPlanner(h) }, slots);
    let settled = false;
    const running = fn({ ...input(h.crId), gatesPlanner: true }).then((result) => {
      settled = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    // Still waiting, though the run's position is at the Planner.
    expect(settled).toBe(false);
    expect(h.executed).toEqual([]);
    held?.();
    await expect(running).resolves.toEqual({
      activityRecordId: 'record-1',
      outcome: 'passed',
      park: null,
    });
    expect(h.calls).toHaveLength(1);
  });

  it('a red base answers the park its stored fact asks for: base_red, naming the command and its failing tests (2.2, 2.6)', async () => {
    const h = await harness(null, {
      packageManager: 'pnpm',
      checks: [
        {
          name: 'test',
          command: 'pnpm run test',
          exitCode: 1,
          ok: false,
          outputTail: '…the tail',
          failingTests: ['src/a.spec.ts > adds', 'src/b.spec.ts > subtracts'],
        },
      ],
    });
    const result = await makeBaseVerificationFn(h.ports, new BaseRunSlots())(input(h.crId));
    expect(result).toMatchObject({
      activityRecordId: 'record-1',
      outcome: 'red',
      park: { reason: 'base_red' },
    });
    expect(result.park?.message).toBe(
      [
        'The base `base-1` fails `pnpm run test`:\n- src/a.spec.ts > adds\n- src/b.spec.ts > subtracts',
        'Fix this on `main`, then restart this change request.',
      ].join('\n\n'),
    );
    // A base already judged red answers the same park at once: a restart on an unmoved target.
    const again = await makeBaseVerificationFn(h.ports, new BaseRunSlots())(input(h.crId));
    expect(again).toMatchObject({
      activityRecordId: null,
      outcome: 'red',
      park: { reason: 'base_red' },
    });
    expect(h.calls).toHaveLength(1);
  });

  it('frees its slot after the run, for the next one', async () => {
    const h = await harness();
    const slots = new BaseRunSlots();
    await makeBaseVerificationFn(h.ports, slots)(input(h.crId));
    const next = await slots.acquire({ limit: 1, givesUp: () => Promise.resolve(true) });
    expect(next).not.toBeNull();
  });

  it("the record activity records the run's own failure for the current base, and answers its park", async () => {
    const h = await harness();
    const answered = await makeRecordBaseVerificationUnavailableFn(h.ports)({
      changeRequestId: h.crId,
      correlationId: 'corr',
      reason: 'the base checks did not finish: timed out',
    });
    expect((await h.crStore.read(h.crId))?.view.baseVerification).toMatchObject({
      outcome: 'unavailable',
      baseSha: 'base-1',
      reason: 'the base checks did not finish: timed out',
    });
    expect(answered).toEqual({
      outcome: 'unavailable',
      park: {
        reason: 'base_unavailable',
        message:
          'the base checks did not finish: timed out\n\nResume to run the base checks again.',
        recordId: null,
      },
    });
  });
});

describe('BaseRunSlots', () => {
  it('takes up to the limit; a waiter is woken when one is released', async () => {
    const slots = new BaseRunSlots();
    const first = await slots.acquire({ limit: 1 });
    let second: (() => void) | null | undefined;
    const waiting = slots.acquire({ limit: 1, pollMs: 10_000 }).then((release) => {
      second = release;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second).toBeUndefined();
    first?.();
    await waiting;
    expect(second).toBeTypeOf('function');
  });

  it('a waiter gives up when told to, and a cancelled one throws', async () => {
    const slots = new BaseRunSlots();
    const held = await slots.acquire({ limit: 1 });
    await expect(
      slots.acquire({ limit: 1, givesUp: () => Promise.resolve(true), pollMs: 5 }),
    ).resolves.toBeNull();
    const controller = new AbortController();
    const cancelled = slots.acquire({ limit: 1, signal: controller.signal, pollMs: 10_000 });
    controller.abort(new Error('cancelled'));
    await expect(cancelled).rejects.toThrow('cancelled');
    held?.();
  });

  it('a limit of two runs two at once', async () => {
    const slots = new BaseRunSlots();
    const a = await slots.acquire({ limit: 2 });
    const b = await slots.acquire({ limit: 2, givesUp: () => Promise.resolve(true) });
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
  });
});
