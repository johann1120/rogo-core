// When the Dispatcher evaluates (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c, "When
// it evaluates"):
// - `DispatchWakeConsumer`: a change request's event resolved to its customer wakes it; other
//   event types do not; a work signal wakes its customer, except the Dispatcher's own
//   (`dispatch`), so it never wakes itself;
// - `startDispatchLoop`: a burst of wakes for a customer costs one evaluation; the sweep runs
//   on its interval, never twice at once;
// - the sweep fetches the repositories with open work before it evaluates, not one fetched
//   within `DISPATCH_FETCH_MS`, and a customer that fails does not stop the rest.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  WorkflowEvent,
  WorkflowEventType,
} from '../../../src/change-requests/core/domain/workflow.js';
import type { DispatchService } from '../../../src/dispatch/core/DispatchService.js';
import { startDispatchLoop } from '../../../src/dispatch/core/loop.js';
import { DispatchWakeConsumer } from '../../../src/dispatch/infrastructure/events/DispatchWakeConsumer.js';
import {
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../../src/models/core/ports/ModelUses.port.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import {
  areaStoreOf,
  CUSTOMER,
  codeMap,
  crId,
  dispatchRig,
  NOW,
  OTHER_CUSTOMER,
  REPO,
} from '../../_helpers/dispatch.js';
import { attachImpactWorker, type ImpactWorkerFixture } from '../../_helpers/impact-worker.js';
import { EvidenceModelCompletion } from '../../_helpers/read-ask-evidence.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

// A promise the spec settles.
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let settle: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, resolve: () => settle?.() };
}

function event(type: WorkflowEventType, changeRequestId = crId(1)): WorkflowEvent {
  return {
    type,
    correlationId: 'corr',
    changeRequestId,
    occurredAt: NOW.toISOString(),
    data: {},
  };
}

describe('DispatchWakeConsumer', () => {
  const wake = vi.fn<(customerId: string) => void>();
  const consumer = (
    over: {
      repositoryOf?: () => Promise<string | null>;
      customerOf?: () => Promise<string | null>;
    } = {},
  ) =>
    new DispatchWakeConsumer({
      repositoryOf: over.repositoryOf ?? (() => Promise.resolve(REPO)),
      customerOf: over.customerOf ?? (() => Promise.resolve(CUSTOMER)),
      wake,
    });

  beforeEach(() => {
    wake.mockReset();
  });

  it.each([
    'cr.changed',
    'cr.activity.completed',
  ] as const)('resolves %s through its repository to its customer, and wakes it', async (type) => {
    const repositoryOf = vi.fn(() => Promise.resolve(REPO));
    const customerOf = vi.fn(() => Promise.resolve(CUSTOMER));
    await consumer({ repositoryOf, customerOf }).consume(event(type));
    expect(repositoryOf).toHaveBeenCalledWith(crId(1));
    expect(customerOf).toHaveBeenCalledWith(REPO);
    expect(wake.mock.calls).toEqual([[CUSTOMER]]);
  });

  it.each([
    'cr.activity.started',
    'cr.blocked',
    'cr.workflow.completed',
    'cr.step.reported',
  ] as const)('ignores %s without looking anything up', async (type) => {
    const repositoryOf = vi.fn(() => Promise.resolve(REPO));
    await consumer({ repositoryOf }).consume(event(type));
    expect(repositoryOf).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
  });

  it('wakes nobody for a change request or repository it cannot place, and never throws', async () => {
    await consumer({ repositoryOf: () => Promise.resolve(null) }).consume(event('cr.changed'));
    await consumer({ customerOf: () => Promise.resolve(null) }).consume(event('cr.changed'));
    await consumer({ repositoryOf: () => Promise.reject(new Error('db down')) }).consume(
      event('cr.changed'),
    );
    expect(wake).not.toHaveBeenCalled();
  });

  it("wakes a work signal's customer, and skips the Dispatcher's own signal", () => {
    const c = consumer();
    c.signal(CUSTOMER, { type: 'work_item', id: 'w1' });
    c.signal(OTHER_CUSTOMER, { type: 'intake', id: 'i1' });
    c.signal(CUSTOMER, { type: 'dispatch', id: CUSTOMER });
    expect(wake.mock.calls).toEqual([[CUSTOMER], [OTHER_CUSTOMER]]);
  });
});

describe('startDispatchLoop', () => {
  const service = {
    invalidate: vi.fn<(customerId: string) => void>(),
    evaluate: vi.fn<(customerId: string) => Promise<void>>(() => Promise.resolve()),
    sweep: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  };
  const warn = vi.fn<(message: string, fields: Record<string, unknown>) => void>();
  const asService = service as unknown as DispatchService;

  beforeEach(() => {
    vi.useFakeTimers();
    service.invalidate.mockClear();
    service.evaluate.mockClear();
    service.sweep.mockClear();
    warn.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('turns a burst of wakes for one customer into one evaluation, a second apart', async () => {
    const loop = startDispatchLoop(asService, 0, warn);
    loop.wake(CUSTOMER);
    loop.wake(CUSTOMER);
    loop.wake(OTHER_CUSTOMER);
    await vi.advanceTimersByTimeAsync(500);
    loop.wake(CUSTOMER);
    // Each wake drops the cached report at once.
    expect(service.invalidate).toHaveBeenCalledTimes(4);
    expect(service.evaluate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(service.evaluate.mock.calls).toEqual([[CUSTOMER], [OTHER_CUSTOMER]]);
    // A wake after the evaluation starts another.
    loop.wake(CUSTOMER);
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.evaluate).toHaveBeenCalledTimes(3);
    loop.stop();
  });

  it('says so when an evaluation fails, and goes on', async () => {
    service.evaluate.mockRejectedValueOnce(new Error('boom'));
    const loop = startDispatchLoop(asService, 0, warn);
    loop.wake(CUSTOMER);
    await vi.advanceTimersByTimeAsync(1000);
    expect(warn).toHaveBeenCalledWith(
      'dispatch.evaluate.failed',
      expect.objectContaining({ customerId: CUSTOMER }),
    );
    loop.wake(CUSTOMER);
    await vi.advanceTimersByTimeAsync(1000);
    expect(service.evaluate).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it('sweeps every interval, never two at once, and stops', async () => {
    const running = deferred();
    service.sweep.mockImplementationOnce(() => running.promise);
    const loop = startDispatchLoop(asService, 60_000, warn);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.sweep).toHaveBeenCalledTimes(1);
    // Still running: the next tick skips.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.sweep).toHaveBeenCalledTimes(1);
    running.resolve();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.sweep).toHaveBeenCalledTimes(2);
    loop.wake(CUSTOMER);
    loop.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(service.sweep).toHaveBeenCalledTimes(2);
    expect(service.evaluate).not.toHaveBeenCalled();
  });
});

describe('DispatchService.sweep', () => {
  let model: EvidenceModelCompletion;
  let clock: Date;
  let impact: ImpactWorkerFixture | undefined;

  beforeEach(async () => {
    model = new EvidenceModelCompletion(
      new Map([
        ['agent', { billed: false, tools: true, capabilities: { contextWindow: 2_000_000 } }],
      ]),
    );
    registerModelCompletion(model);
    registerModelUses(new FakeModelUses());
    registerAskLog(new FakeAskLog());
    configureAsk({ defaultModel: null, timeoutMs: 2000, captureContent: false });
    registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
    clock = NOW;
  });

  afterEach(async () => {
    await impact?.stop();
    impact = undefined;
    resetModelCompletion();
    resetAskLog();
    resetFunctionalAreaStore();
  });

  it('fetches a repository with open work before it evaluates, so a push shows within one sweep', async () => {
    const rig = await dispatchRig({ now: () => clock });
    impact = attachImpactWorker(rig);
    const cr = rig.cr(1);
    const calls: string[] = [];
    const refresh = rig.baseMoves.refresh.bind(rig.baseMoves);
    const since = rig.baseMoves.since.bind(rig.baseMoves);
    vi.spyOn(rig.baseMoves, 'refresh').mockImplementation((repositoryId) => {
      calls.push(`refresh ${repositoryId}`);
      return refresh(repositoryId);
    });
    vi.spyOn(rig.baseMoves, 'since').mockImplementation((repositoryId, basis) => {
      calls.push(`since ${repositoryId}`);
      return since(repositoryId, basis);
    });
    // Pushed outside Rogo, not fetched yet.
    const pushed = rig.baseMoves.land(REPO, ['payments/charge.ts'], clock);
    model.reply(
      JSON.stringify({
        verdict: 'affects',
        reason: 'It does.',
        redo: 'high_level_design',
        note: '',
      }),
    );

    await rig.service.sweep();
    expect(model.requests).toHaveLength(0);
    expect(calls[0]).toBe(`refresh ${REPO}`);
    expect(calls).toContain(`since ${REPO}`);
    await impact.run();
    expect(rig.store.judgements).toMatchObject([
      { changeRequestId: cr.id, headSha: pushed, verdict: 'affects' },
    ]);
    expect(rig.baseMoves.fetchedAt(REPO)).toBe(clock.toISOString());

    // Fetched within DISPATCH_FETCH_MS: not fetched again.
    clock = new Date(clock.getTime() + 30_000);
    await rig.service.sweep();
    expect(calls.filter((c) => c.startsWith('refresh'))).toHaveLength(1);
    clock = new Date(clock.getTime() + 30_000);
    await rig.service.sweep();
    expect(calls.filter((c) => c.startsWith('refresh'))).toHaveLength(2);
  });

  it('evaluates every customer, and one that fails does not stop the rest', async () => {
    const rig = await dispatchRig({ now: () => clock });
    rig.cr(1);
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    const warned: unknown[] = [];
    rig.deps.warn = (message, fields) => {
      warned.push([message, fields['customerId']]);
    };
    const of = rig.deps.work.of.bind(rig.deps.work);
    rig.deps.work.of = (customerId) =>
      customerId === OTHER_CUSTOMER
        ? Promise.reject(new Error('unreadable'))
        : of(customerId, EVERYONE);
    const evaluate = vi.spyOn(rig.service, 'evaluate');
    await rig.service.sweep();
    // 'Elsewhere' sorts before 'Shop': it failed first, and the Shop was still evaluated.
    expect(warned).toEqual([['dispatch.sweep.customer_failed', OTHER_CUSTOMER]]);
    expect(evaluate.mock.calls).toEqual([[CUSTOMER]]);
    expect(rig.gateway.started).toEqual([crId(1)]);
  });
});
