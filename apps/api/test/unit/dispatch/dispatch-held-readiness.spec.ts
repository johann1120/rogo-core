// Holding everything is shown (_plans/dispatcher-keeps-work-moving.md 6.5): each evaluation's
// `held` — `switched_off`, `no_new_work`, `hourly_cap` — reaches the Dispatcher's own record
// (`DispatchPulse`, through `DispatchDeps.recordHeld`), and the non-blocking `dispatch.held`
// readiness check names which one holds and since when. The same reason keeps its "since" across
// passes; another starts it anew; a pass with none clears it.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DispatchService } from '../../../src/dispatch/core/DispatchService.js';
import { DispatchPulse } from '../../../src/dispatch/core/pulse.js';
import {
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { configureAsk } from '../../../src/models/core/ask/ask.js';
import { FakeAskLog } from '../../../src/models/core/ask/ports/__fakes__/FakeAskLog.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import { registerAskLog, resetAskLog } from '../../../src/models/core/ask/ports/AskLog.port.js';
import {
  registerModelCompletion,
  resetModelCompletion,
} from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import { registerModelUses } from '../../../src/models/core/ports/ModelUses.port.js';
import { aggregateSystemStatus } from '../../../src/platform/core/domain/system-status.js';
import { DispatchHeldReadinessCheck } from '../../../src/platform/core/health/DispatchHeldReadinessCheck.js';
import { FakeModelUses } from '../../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import {
  areaStoreOf,
  CUSTOMER,
  codeMap,
  dispatchRig,
  REPO,
  type Rig,
} from '../../_helpers/dispatch.js';

const T0 = new Date('2026-11-05T09:00:00.000Z');
const MIN = 60_000;

describe('dispatch.held: each held reason is named, with since when', () => {
  let rig: Rig;
  let pulse: DispatchPulse;
  let clock: Date;
  let service: DispatchService;
  let check: DispatchHeldReadinessCheck;

  async function build(settings: Parameters<typeof dispatchRig>[0] = {}): Promise<void> {
    rig = await dispatchRig({ ...settings, now: () => clock });
    service = new DispatchService({
      ...rig.deps,
      recordHeld: (customerId, held, at) => {
        pulse.recordHeld(customerId, held, at);
      },
    });
  }

  beforeEach(async () => {
    registerModelCompletion(new FakeModelCompletion());
    registerModelUses(new FakeModelUses());
    registerAskLog(new FakeAskLog());
    configureAsk({ defaultModel: 'fake/judge', timeoutMs: 2000, captureContent: false });
    registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
    clock = T0;
    pulse = new DispatchPulse();
    check = new DispatchHeldReadinessCheck({
      held: () => pulse.held(),
      customerName: (id) => Promise.resolve(id === CUSTOMER ? 'Shop' : null),
      now: () => clock.getTime(),
    });
    await build();
  });

  afterEach(() => {
    resetModelCompletion();
    resetAskLog();
    resetFunctionalAreaStore();
  });

  it('is the non-blocking `dispatch.held` check, passing while nothing was held', async () => {
    expect(check.id).toBe('dispatch.held');
    expect(check.blocking).toBe(false);
    expect(await check.run()).toEqual({ passed: true });
  });

  it('switched off: names it and since when, and keeps the since across passes', async () => {
    rig.cr(1);
    await service.evaluate(CUSTOMER);
    clock = new Date(T0.getTime() + 5 * MIN);
    await service.evaluate(CUSTOMER);

    const outcome = await check.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain('Shop: switched_off since 2026-11-05T09:00:00.000Z');
    expect(outcome.detail).toContain('dispatcher.acts is off');
    expect(aggregateSystemStatus([{ passed: outcome.passed, blocking: check.blocking }])).toBe(
      'degraded',
    );

    // Switched on, nothing holds it: the next pass clears the line.
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    await service.evaluate(CUSTOMER);
    expect(await check.run()).toEqual({ passed: true });
  });

  it('no new work: names it while a holding check fails', async () => {
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    rig.status.report = {
      status: 'degraded',
      version: 'test',
      uptimeSeconds: 1,
      checks: [
        {
          id: 'temporal.worker_queue',
          title: 'A worker polls the queue',
          blocking: false,
          passed: false,
          latencyMs: 1,
        },
      ],
    };
    rig.cr(1);
    await service.evaluate(CUSTOMER);
    clock = new Date(T0.getTime() + 2 * MIN);

    const outcome = await check.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain('Shop: no_new_work since 2026-11-05T09:00:00.000Z (2 min)');
    expect(outcome.detail).toContain('lets no new work start');
  });

  it('switched off with nothing waiting on the Dispatcher holds nothing: the check passes', async () => {
    await build();
    // A started change request, no draft whose turn has come, none at a stop point.
    rig.cr(1, { status: 'design', readiness: null });
    await service.evaluate(CUSTOMER);
    expect(pulse.held()).toEqual([]);
    expect((await check.run()).passed).toBe(true);
  });

  it('hourly cap: names it, from the pass that first saw it, not the switch’s', async () => {
    await build({ settings: { maxStartsPerHour: 1 } });
    // Switched off first: another reason, which the cap replaces with a since of its own.
    rig.cr(1, { readiness: { kind: 'ready', since: '2026-09-29T09:00:00.000Z' } });
    rig.cr(2, {
      declared: ['ledger'],
      readiness: { kind: 'ready', since: '2026-09-29T10:00:00.000Z' },
    });
    await service.evaluate(CUSTOMER);
    expect(pulse.held()).toMatchObject([{ held: 'switched_off', since: T0 }]);

    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');
    clock = new Date(T0.getTime() + MIN);
    // This pass starts the first, before the cap is reached: nothing holds yet.
    await service.evaluate(CUSTOMER);
    expect(rig.gateway.started).toHaveLength(1);
    clock = new Date(T0.getTime() + 2 * MIN);
    await service.evaluate(CUSTOMER);
    clock = new Date(T0.getTime() + 3 * MIN);
    await service.evaluate(CUSTOMER);

    const outcome = await check.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain('Shop: hourly_cap since 2026-11-05T09:02:00.000Z (60 s)');
    expect(outcome.detail).toContain('most starts for this hour');
  });

  it('names a customer it cannot name by its id', async () => {
    pulse.recordHeld('cust-x', 'hourly_cap', T0);
    const failing = new DispatchHeldReadinessCheck({
      held: () => pulse.held(),
      customerName: () => Promise.reject(new Error('db down')),
      now: () => T0.getTime(),
    });
    expect((await failing.run()).detail).toContain('cust-x: hourly_cap since');
  });
});
