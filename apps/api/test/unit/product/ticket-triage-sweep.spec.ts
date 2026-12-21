import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { settingByKey } from '../../../src/platform/core/domain/settings/index.js';
import {
  PRODUCT_TICKETS_ENABLED,
  PRODUCT_TICKETS_INTERVAL_MS,
  PRODUCT_TICKETS_MAX_NEW_ITEMS_PER_DAY,
  PRODUCT_TICKETS_REMINDER_DAYS,
  PRODUCT_TICKETS_SUMMARY_MAX_LENGTH,
} from '../../../src/platform/core/domain/settings/product-tickets.js';
import { parseSettingValue } from '../../../src/platform/core/domain/settings/value.js';
import type { TicketBoardConnection } from '../../../src/product/core/ports/TicketBoardConnections.port.js';
import {
  TicketTriageSweep,
  ticketTriageLeaseKey,
} from '../../../src/product/infrastructure/sweeps/startTicketTriage.js';
import { FakeSweepLeases } from '../../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';

function connection(customerId = randomUUID()): TicketBoardConnection {
  return {
    id: randomUUID(),
    customerId,
    provider: 'monday',
    reconnectNeeded: false,
    ticketsBoardId: '111',
    developmentBoardId: '222',
    columns: {
      ticketParent: 'parent',
      ticketDetail: 'detail',
      ticketProduct: 'product',
      ticketSeverity: 'severity',
      devParent: 'parent',
      devDescription: 'description',
      devProduct: 'product',
      ticketStatus: 'status',
      ticketDevelopment: 'dev',
      ticketModules: 'modules',
      ticketType: 'type',
      devModules: 'modules',

      devTickets: 'tickets',
      devOwner: 'devOwner',
      devType: 'devType',

      devStatus: 'devStatus',
    },
    newWorkGroupId: 'new',
    severityLabels: ['Major', 'Minor'],
    triageLabels: {
      done: 'Done',
      untriaged: ['Not Started'],
      triaged: 'Triaged',
      duplicate: 'Duplicate',
    },
    statusLabels: {},
    closedLabels: ['Done'],
    ticketTypeLabels: ['Bug', 'Feature'],
    devTypeLabels: ['Bug', 'Feature'],
    modules: [],
    catchAllItemId: '999',
    catchAllOwnerId: null,
    mirrorWorkFrom: null,

    tokenSealed: 'v1:sealed',
    systemId: randomUUID(),
    triageFrom: new Date('2026-12-19T08:00:00.000Z'),
    enabled: true,
    createdAt: new Date('2026-12-19T08:00:00.000Z'),
    updatedAt: new Date('2026-12-19T08:00:00.000Z'),
  };
}

function harness(connections: TicketBoardConnection[]) {
  const clock = { at: 1_000_000 };
  const state = { enabled: true, intervals: new Map<string, number>() };
  const passes: string[] = [];
  const failures: { connectionId: string; error: unknown }[] = [];
  const leases = new FakeSweepLeases(() => clock.at);
  const work: { pass: (connectionId: string, signal: AbortSignal) => Promise<unknown> } = {
    pass: (connectionId) => {
      passes.push(connectionId);
      return Promise.resolve();
    },
  };
  const sweep = new TicketTriageSweep({
    service: { pass: (connectionId, signal) => work.pass(connectionId, signal) },
    connections: { enabled: () => Promise.resolve(connections) },
    leases,
    holder: 'this-process',
    enabled: () => Promise.resolve(state.enabled),
    intervalMs: (customerId) => Promise.resolve(state.intervals.get(customerId) ?? 300_000),
    failed: (connectionId, error) => {
      failures.push({ connectionId, error });
    },
    now: () => clock.at,
    leaseTtlMs: 200,
    passMarginMs: 150,
  });
  return { clock, state, passes, failures, leases, sweep, work };
}

describe('the ticket triage settings', () => {
  it('are off by default, with a global switch and customer-scoped timings', () => {
    expect(PRODUCT_TICKETS_ENABLED).toMatchObject({
      key: 'product-tickets.enabled',
      default: false,
      scopes: ['global'],
      effect: 'live',
    });
    expect(PRODUCT_TICKETS_INTERVAL_MS).toMatchObject({
      key: 'product-tickets.intervalMs',
      scopes: ['global', 'customer'],
    });
    expect(PRODUCT_TICKETS_SUMMARY_MAX_LENGTH).toMatchObject({
      default: 80,
      scopes: ['global', 'customer'],
    });
    expect(PRODUCT_TICKETS_REMINDER_DAYS).toMatchObject({
      key: 'product-tickets.reminderDays',
      default: 3,
      scopes: ['global', 'customer'],
    });
    expect(PRODUCT_TICKETS_MAX_NEW_ITEMS_PER_DAY).toMatchObject({
      default: 10,
      scopes: ['global', 'customer'],
    });
    for (const setting of [
      PRODUCT_TICKETS_ENABLED,
      PRODUCT_TICKETS_INTERVAL_MS,
      PRODUCT_TICKETS_SUMMARY_MAX_LENGTH,
      PRODUCT_TICKETS_REMINDER_DAYS,
      PRODUCT_TICKETS_MAX_NEW_ITEMS_PER_DAY,
    ])
      expect(settingByKey(setting.key)).toBe(setting);
    expect(parseSettingValue(PRODUCT_TICKETS_INTERVAL_MS, 1000).ok).toBe(false);
    expect(parseSettingValue(PRODUCT_TICKETS_REMINDER_DAYS, 0)).toEqual({ ok: true, value: 0 });
    expect(parseSettingValue(PRODUCT_TICKETS_REMINDER_DAYS, -1).ok).toBe(false);
  });
});

describe('TicketTriageSweep', () => {
  it('does nothing while the global switch is off', async () => {
    const h = harness([connection()]);
    h.state.enabled = false;
    await h.sweep.tick();
    expect(h.passes).toEqual([]);
    h.state.enabled = true;
    await h.sweep.tick();
    expect(h.passes).toHaveLength(1);
  });

  it('runs each connection when it is due, on its own customer’s interval', async () => {
    const fast = connection();
    const slow = connection();
    const h = harness([fast, slow]);
    h.state.intervals.set(fast.customerId, 60_000);
    h.state.intervals.set(slow.customerId, 300_000);
    await h.sweep.tick();
    expect(h.passes).toEqual([fast.id, slow.id]);
    h.clock.at += 30_000;
    await h.sweep.tick();
    expect(h.passes).toHaveLength(2);
    h.clock.at += 30_000;
    await h.sweep.tick();
    expect(h.passes).toEqual([fast.id, slow.id, fast.id]);
    h.clock.at += 240_000;
    await h.sweep.tick();
    expect(h.passes).toEqual([fast.id, slow.id, fast.id, fast.id, slow.id]);
  });

  it('leaves a connection another process holds, and takes it again when it is due', async () => {
    const one = connection();
    const h = harness([one]);
    await h.leases.acquire(ticketTriageLeaseKey(one.id), 'another-process', 100);
    await h.sweep.tick();
    expect(h.passes).toEqual([]);
    h.clock.at += 300_000;
    await h.sweep.tick();
    expect(h.passes).toEqual([one.id]);
  });

  it('releases the lease after the pass, also when the pass fails, and goes on to the next', async () => {
    const broken = connection();
    const fine = connection();
    const h = harness([broken, fine]);
    h.work.pass = (connectionId) => {
      h.passes.push(connectionId);
      return connectionId === broken.id
        ? Promise.reject(new Error('the store is down'))
        : Promise.resolve();
    };
    await h.sweep.tick();
    expect(h.passes).toEqual([broken.id, fine.id]);
    expect(h.failures.map((failure) => failure.connectionId)).toEqual([broken.id]);
    for (const id of [broken.id, fine.id])
      expect(await h.leases.acquire(ticketTriageLeaseKey(id), 'another-process', 100)).toBe(true);
  });

  it('aborts a pass before its lease runs out', async () => {
    const one = connection();
    const h = harness([one]);
    const seen: boolean[] = [];
    h.work.pass = (_connectionId, signal) =>
      new Promise<void>((resolve) => {
        seen.push(signal.aborted);
        signal.addEventListener('abort', () => {
          seen.push(signal.aborted);
          resolve();
        });
      });
    const started = Date.now();
    await h.sweep.tick();
    expect(seen).toEqual([false, true]);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('forgets the due time of a connection that is no longer enabled', async () => {
    const one = connection();
    const list = [one];
    const h = harness(list);
    await h.sweep.tick();
    list.pop();
    await h.sweep.tick();
    list.push(one);
    await h.sweep.tick();
    expect(h.passes).toEqual([one.id, one.id]);
  });
});
