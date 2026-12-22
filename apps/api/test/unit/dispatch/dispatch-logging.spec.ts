// The Dispatcher's log lines (_plans/run-logging/run-logging-and-error-handling.md, Area 11):
// - 11.1: a switch-on's evaluation that rejects is logged `dispatch.evaluate.failed` with `err`,
//   never an unhandled rejection (which `installCrashHandlers` turns into an exit);
// - 11.2: a throwing start is logged `dispatch.act.failed` (error) with `err`, in the change
//   request's frame, before its row is written; every outcome is a `dispatch.act` line (info) in
//   that frame; every evaluation is one `dispatch.evaluated` line, in the customer's frame.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ActDeps, actOn } from '../../../src/dispatch/core/act.js';
import { DispatchService } from '../../../src/dispatch/core/DispatchService.js';
import { FakeDispatchStore } from '../../../src/dispatch/core/ports/__fakes__/FakeDispatchStore.js';
import {
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { currentRunIds, type RunIds } from '../../../src/run-context.js';
import { actorId, DISPATCHER, type SystemActor } from '../../../src/shared/core/domain/actor.js';
import {
  areaStoreOf,
  CUSTOMER,
  codeMap,
  dcr,
  dispatchFacts,
  dispatchRig,
  REPO,
  type Rig,
} from '../../_helpers/dispatch.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

interface Line {
  level: 'info' | 'error' | 'warn';
  message: string;
  fields: Record<string, unknown>;
  // The frame's ids when the line was written: what the logger's mixin writes on it.
  ids: RunIds;
  // The rows written before the line.
  rows: number;
}

function lines(rows: () => number) {
  const out: Line[] = [];
  const at =
    (level: Line['level']) =>
    (message: string, fields: Record<string, unknown>): void => {
      out.push({ level, message, fields, ids: currentRunIds(), rows: rows() });
    };
  return { out, info: at('info'), error: at('error'), warn: at('warn') };
}

const OPS: SystemActor = {
  kind: 'system',
  systemId: 'ops',
  name: 'Operations',
  customerId: CUSTOMER,
};

describe('actOn — a throwing start (11.2)', () => {
  it('logs dispatch.act.failed with err and the CR id before the row, then dispatch.act', async () => {
    const store = new FakeDispatchStore();
    const log = lines(() => store.actions.length);
    const boom = new Error('database down', { cause: new Error('ECONNRESET') });
    const cr = dcr(1, { declared: ['payments'] });
    const deps: ActDeps = {
      store,
      starter: { startLinked: () => Promise.reject(boom) },
      by: DISPATCHER,
      byId: actorId(DISPATCHER),
      maxStartsPerHour: 10,
      log,
    };

    const out = await actOn(dispatchFacts({ changeRequests: [cr] }), null, deps, EVERYONE);

    expect(out).toEqual([
      { kind: 'start', changeRequestId: cr.ref.id, outcome: 'failed', reason: 'database down' },
    ]);
    const failed = log.out.find((l) => l.message === 'dispatch.act.failed');
    expect(failed).toMatchObject({
      level: 'error',
      fields: { kind: 'start', err: boom },
      ids: { changeRequestId: cr.ref.id },
      rows: 0,
    });
    // No id by hand: the frame writes it.
    expect(failed?.fields).not.toHaveProperty('changeRequestId');
    expect(log.out.find((l) => l.message === 'dispatch.act')).toMatchObject({
      level: 'info',
      fields: { kind: 'start', outcome: 'failed', reason: 'database down' },
      ids: { changeRequestId: cr.ref.id },
      rows: 1,
    });
    // Outside the act, the frame is gone.
    expect(currentRunIds().changeRequestId).toBeUndefined();
  });

  it('a start that goes through: one dispatch.act line, no failure', async () => {
    const store = new FakeDispatchStore();
    const log = lines(() => store.actions.length);
    const cr = dcr(1, { declared: ['payments'] });
    await actOn(
      dispatchFacts({ changeRequests: [cr] }),
      null,
      {
        store,
        starter: { startLinked: () => Promise.resolve({ workflowId: 'w', correlationId: 'c' }) },
        by: DISPATCHER,
        byId: actorId(DISPATCHER),
        maxStartsPerHour: 10,
        log,
      },
      EVERYONE,
    );
    expect(log.out.map((l) => [l.level, l.message, l.fields['outcome']])).toEqual([
      ['info', 'dispatch.act', 'done'],
    ]);
  });
});

describe('DispatchService — logging (11.1, 11.2)', () => {
  let rig: Rig;

  beforeEach(async () => {
    registerFunctionalAreaStore(areaStoreOf(new Map([[REPO, await codeMap()]])));
    rig = await dispatchRig();
  });

  afterEach(() => {
    resetFunctionalAreaStore();
  });

  it('an evaluation logs dispatch.evaluated in the customer frame, its throwing start dispatch.act.failed', async () => {
    const log = lines(() => rig.store.actions.length);
    const boom = new Error('temporal unreachable');
    const service = new DispatchService({
      ...rig.deps,
      starter: { startLinked: () => Promise.reject(boom) },
      info: log.info,
      error: log.error,
    });
    const cr = rig.cr(1);
    await rig.store.setActs(CUSTOMER, true, 'auth0|ops');

    await service.evaluate(CUSTOMER);

    expect(log.out.find((l) => l.message === 'dispatch.act.failed')).toMatchObject({
      level: 'error',
      fields: { kind: 'start', err: boom },
      ids: { changeRequestId: cr.id, customerId: CUSTOMER },
    });
    const evaluated = log.out.filter((l) => l.message === 'dispatch.evaluated');
    expect(evaluated).toHaveLength(1);
    expect(evaluated[0]).toMatchObject({
      level: 'info',
      fields: {
        acts: true,
        held: null,
        decisions: [{ kind: 'start', changeRequestId: cr.id, outcome: 'failed' }],
      },
      ids: { customerId: CUSTOMER },
    });
    expect(evaluated[0]?.ids.changeRequestId).toBeUndefined();
  });

  it('a targeted start that throws: dispatch.act.failed with err and the CR id, then dispatch.act', async () => {
    const log = lines(() => rig.store.actions.length);
    const boom = new Error('temporal unreachable');
    const service = new DispatchService({
      ...rig.deps,
      starter: { startLinked: () => Promise.reject(boom) },
      info: log.info,
      error: log.error,
    });
    const cr = rig.cr(1);

    const outcome = await service.startOne(cr.id, { by: OPS }, EVERYONE);

    expect(outcome).toMatchObject({ outcome: 'failed', reason: 'temporal unreachable' });
    expect(log.out.map((l) => [l.level, l.message, l.rows])).toEqual([
      ['error', 'dispatch.act.failed', 0],
      ['info', 'dispatch.act', 1],
    ]);
    expect(log.out[0]).toMatchObject({
      fields: { kind: 'start', err: boom },
      ids: { changeRequestId: cr.id },
    });
    expect(log.out[1]?.fields).toMatchObject({
      kind: 'start',
      outcome: 'failed',
      actionId: outcome.actionId,
      by: 'system:ops',
    });
  });

  it('a switch-on whose evaluation rejects is logged, never an unhandled rejection (11.1)', async () => {
    const log = lines(() => rig.store.actions.length);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const boom = new Error('redis down');
      const service = new DispatchService({
        ...rig.deps,
        work: { ...rig.deps.work, of: () => Promise.reject(boom) },
        info: log.info,
        error: log.error,
      });

      await service.setActs(CUSTOMER, true, 'auth0|ops');

      await vi.waitFor(() => {
        expect(log.out.find((l) => l.message === 'dispatch.evaluate.failed')).toMatchObject({
          level: 'error',
          fields: { err: boom },
          ids: { customerId: CUSTOMER },
        });
      });
      // A turn for a rejection to surface, were it unhandled.
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('without an error logger, a failure is logged through warn', async () => {
    const log = lines(() => rig.store.actions.length);
    const service = new DispatchService({
      ...rig.deps,
      starter: { startLinked: () => Promise.reject(new Error('x')) },
      warn: log.warn,
    });
    const cr = rig.cr(1);
    await service.startOne(cr.id, { by: OPS }, EVERYONE);
    expect(log.out.map((l) => [l.level, l.message])).toEqual([['warn', 'dispatch.act.failed']]);
  });
});
