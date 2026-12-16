import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JudgeInput } from '../../../src/dispatch/core/design-currency/judge.js';
import type { DispatchFacts } from '../../../src/dispatch/core/facts/facts.js';
import { impactJudgementMatchesSource } from '../../../src/dispatch/core/facts/impact-identity.js';
import {
  type ImpactAvailability,
  type ImpactJobDeps,
  ImpactJobService,
} from '../../../src/dispatch/core/impact-jobs/ImpactJobService.js';
import { FakeDispatchStore } from '../../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import { FakeImpactJobs } from '../../../src/dispatch/core/ports/__fakes__/FakeImpactJobs.js';
import { FakeWorkSignal } from '../../../src/shared/core/ports/__fakes__/FakeWorkSignal.js';
import {
  CUSTOMER,
  crId,
  dispatchFacts,
  landedCommit,
  landedSince,
  NOW,
  OTHER_CUSTOMER,
} from '../../_helpers/dispatch.js';
import { overlapSnapshotFixture } from '../../_helpers/overlap-snapshot.js';

const flush = async () => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};
function frame(customerId = CUSTOMER, number = 1): DispatchFacts {
  const initial = overlapSnapshotFixture(crId(number)).cr;
  const cr = { ...initial, declared: ['payments'] };
  return dispatchFacts({
    customerId,
    changeRequests: [cr],
    landed: new Map([[cr.ref.id, landedSince(cr, [landedCommit(9, { payments: 1 })])]]),
  });
}
function answer(input: JudgeInput, verdict: 'affects' | 'failed' | 'no_model' = 'affects') {
  return {
    judgement: {
      customerId: input.customerId,
      changeRequestId: input.changeRequest.ref.id,
      sinceKey: input.sinceKey,
      headSha: input.headSha,
      ...(input.sourceVersion === undefined ? {} : { sourceVersion: input.sourceVersion }),
      verdict,
      reason: 'Full evidence read.',
      redo: null,
      note: null,
      askId: 'ask-impact',
    },
  };
}
function rig(
  options: {
    frames?: DispatchFacts[];
    judge?: ImpactJobDeps['judge'];
    settings?: Partial<ImpactJobDeps['settings']>;
  } = {},
) {
  const frames = new Map((options.frames ?? [frame()]).map((f) => [f.customerId, f]));
  const store = new FakeDispatchStore();
  const jobs = new FakeImpactJobs(store);
  const signals = new FakeWorkSignal();
  let current = true;
  let available: ImpactAvailability = { kind: 'ready' };
  const evidence = vi.fn(() =>
    Promise.resolve({
      brief: 'complete selected brief',
      documents: [],
      merged: new Map(),
    }),
  );
  const judge = vi.fn(options.judge ?? ((input: JudgeInput) => Promise.resolve(answer(input))));
  const warn = vi.fn();
  const shadow = vi.fn();
  const deps: ImpactJobDeps = {
    jobs,
    facts: (id) => Promise.resolve(frames.get(id) ?? dispatchFacts({ customerId: id })),
    evidence: { read: evidence },
    availability: () => Promise.resolve(available),
    publishIfCurrent: async (_input, write) => current && (await write()),
    signal: signals,
    settings: {
      concurrency: 2,
      perCustomer: 1,
      maxPerPass: 8,
      runtimeMs: 1000,
      leaseMs: 3000,
      maxPerDay: 50,
      maxAttempts: 2,
      retryMs: 100,
      pollMs: 10,
      ...options.settings,
    },
    owner: 'worker-a',
    judge,
    warn,
    shadow,
  };
  const service = new ImpactJobService(deps);
  return {
    service,
    jobs,
    store,
    frames,
    evidence,
    judge,
    signals,
    warn,
    shadow,
    deps,
    stale: () => {
      current = false;
    },
    availability: (value: ImpactAvailability) => {
      available = value;
    },
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('durable impact execution', () => {
  it('enqueues once using metadata and performs no evidence/model read on the request path', async () => {
    const r = rig();
    expect(await r.service.enqueueNeeded(frame())).toBe(1);
    expect(await r.service.enqueueNeeded(frame())).toBe(0);
    expect(r.evidence).not.toHaveBeenCalled();
    expect(r.judge).not.toHaveBeenCalled();
    await r.service.pass();
    await flush();
    expect(r.store.judgements).toHaveLength(1);
    expect((await r.jobs.forCustomer(CUSTOMER))[0]?.state).toBe('ready');
    expect(r.shadow).toHaveBeenCalledOnce();
    expect(r.signals.signals.some((s) => s.subject.type === 'change_request')).toBe(true);
    await r.service.drain();
  });
  it('lets another customer complete while the first model remains unresolved', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const a = frame(),
      b = frame(OTHER_CUSTOMER, 2);
    const r = rig({
      frames: [a, b],
      judge: async (input) => {
        if (input.customerId === CUSTOMER) await held;
        return answer(input);
      },
    });
    await r.service.enqueueNeeded(a);
    await r.service.enqueueNeeded(b);
    expect(await r.service.pass()).toBe(2);
    await flush();
    expect((await r.jobs.forCustomer(CUSTOMER))[0]?.state).toBe('running');
    expect((await r.jobs.forCustomer(OTHER_CUSTOMER))[0]?.state).toBe('ready');
    release();
    await flush();
    await r.service.drain();
  });
  it('refuses obsolete sources before loading any body', async () => {
    const r = rig();
    await r.service.enqueueNeeded(frame());
    r.frames.set(CUSTOMER, frame(CUSTOMER, 4));
    await r.service.pass();
    await flush();
    expect(r.evidence).not.toHaveBeenCalled();
    expect(r.store.judgements).toHaveLength(0);
    expect((await r.jobs.forCustomer(CUSTOMER))[0]?.state).toBe('obsolete');
    await r.service.drain();
  });
  it('refuses a result when selected sources change during its model call', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const r = rig({
      judge: async (input) => {
        await held;
        return answer(input);
      },
    });
    await r.service.enqueueNeeded(frame());
    await r.service.pass();
    await flush();
    r.stale();
    release();
    await flush();
    expect(r.store.judgements).toHaveLength(0);
    expect((await r.jobs.forCustomer(CUSTOMER))[0]?.state).toBe('obsolete');
    await r.service.drain();
  });
  it('records no_model free once and waits until a capable assignment appears', async () => {
    const r = rig({ settings: { maxPerDay: 1 } });
    r.availability({ kind: 'no_model' });
    await r.service.enqueueNeeded(frame());
    await r.service.pass();
    await flush();
    expect(r.store.judgements).toMatchObject([{ verdict: 'no_model', askId: null }]);
    expect(await r.jobs.budgetUsed(CUSTOMER, NOW)).toBe(0);
    await vi.advanceTimersByTimeAsync(10);
    expect(await r.service.pass()).toBe(0);
    expect(r.store.judgements[0]?.attempts).toBe(1);
    expect(r.judge).not.toHaveBeenCalled();
    r.availability({ kind: 'ready' });
    await vi.advanceTimersByTimeAsync(10);
    await r.service.pass();
    await flush();
    expect(r.store.judgements).toMatchObject([{ verdict: 'affects', attempts: 1 }]);
    expect(await r.jobs.budgetUsed(CUSTOMER, NOW)).toBe(1);
    await r.service.drain();
  });
  it('does not ask through unread configuration or silently fall back', async () => {
    const r = rig();
    r.availability({ kind: 'unread', failureClass: 'use_unread' });
    await r.service.enqueueNeeded(frame());
    await r.service.pass();
    await flush();
    expect(r.judge).not.toHaveBeenCalled();
    expect(r.store.judgements).toMatchObject([{ verdict: 'failed' }]);
    expect(await r.jobs.budgetUsed(CUSTOMER, NOW)).toBe(0);
    await r.service.drain();
  });
  it('reserves failed attempts, retries once after the existing delay, then stops', async () => {
    const r = rig({ judge: (input) => Promise.resolve(answer(input, 'failed')) });
    await r.service.enqueueNeeded(frame());
    await r.service.pass();
    await flush();
    expect(await r.service.pass()).toBe(0);
    await vi.advanceTimersByTimeAsync(100);
    await r.service.pass();
    await flush();
    await vi.advanceTimersByTimeAsync(100);
    expect(await r.service.pass()).toBe(0);
    expect(r.judge).toHaveBeenCalledTimes(2);
    expect(await r.jobs.budgetUsed(CUSTOMER, NOW)).toBe(2);
    await r.service.drain();
  });
  it('keeps exhausted quota pending until the next UTC day', async () => {
    const r = rig({ settings: { maxPerDay: 0 } });
    await r.service.enqueueNeeded(frame());
    expect(await r.service.pass()).toBe(0);
    expect(r.judge).not.toHaveBeenCalled();
    const job = (await r.jobs.forCustomer(CUSTOMER))[0];
    expect(job?.state).toBe('waiting_budget');
    expect(job?.retryAt?.toISOString()).toBe('2026-09-30T00:00:00.000Z');
    await r.service.drain();
  });
  it('recovers an expired claim under a replacement worker and rejects the old claim', async () => {
    const r = rig();
    await r.service.enqueueNeeded(frame());
    const job = (await r.jobs.forCustomer(CUSTOMER))[0];
    if (!job) throw new Error('job');
    const old = await r.jobs.claim({
      id: job.id,
      owner: 'crashed',
      attemptId: 'crashed-attempt',
      now: NOW,
      leaseMs: 10,
      maxPerDay: 50,
      maxAttempts: 2,
      hasModel: true,
    });
    if (!old?.attemptId) throw new Error('claim');
    await vi.advanceTimersByTimeAsync(11);
    await r.service.pass();
    await flush();
    expect((await r.jobs.get(job.id))?.state).toBe('ready');
    expect(
      await r.jobs.settle(
        { id: old.id, epoch: old.epoch, owner: 'crashed', attemptId: old.attemptId },
        { state: 'obsolete' },
        new Date(),
      ),
    ).toBe(false);
    expect(r.store.judgements).toHaveLength(1);
    await r.service.drain();
  });
  it('bounds a hung model and never publishes its late answer', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const r = rig({
      judge: async (input) => {
        await held;
        return answer(input);
      },
    });
    await r.service.enqueueNeeded(frame());
    await r.service.pass();
    await flush();
    await vi.advanceTimersByTimeAsync(1001);
    await flush();
    expect(r.store.judgements).toMatchObject([{ verdict: 'failed' }]);
    release();
    await flush();
    expect(r.store.judgements).toMatchObject([{ verdict: 'failed' }]);
    await r.service.drain();
  });
  it('does not let an old unaffected judgement pass a current source fence', async () => {
    const r = rig();
    await r.service.enqueueNeeded(frame());
    await r.service.pass();
    await flush();
    const cr = frame().changeRequests[0],
      judgement = r.store.judgements[0];
    if (!cr || !judgement || !cr.overlapIdentity) throw new Error('fixture');
    expect(impactJudgementMatchesSource(cr, judgement)).toBe(true);
    cr.overlapIdentity = { ...cr.overlapIdentity, sourceVersion: 'changed' };
    expect(impactJudgementMatchesSource(cr, judgement)).toBe(false);
    await r.service.drain();
  });
});
