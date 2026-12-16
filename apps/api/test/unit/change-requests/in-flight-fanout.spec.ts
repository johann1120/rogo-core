// The Dashboard's room (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6c "Live"): a `cr.changed` reaches the room of its CR's customer and no
// other, anything else on the stream reaches nobody, a CR that is gone is
// dropped, and a failed lookup never stalls the group. A work signal is
// forwarded to the customer it names.

import { describe, expect, it, vi } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import type { IRealtimeBroadcaster } from '../../../src/shared/core/ports/RealtimeBroadcaster.port.js';
import {
  IN_FLIGHT_CHANGED,
  InFlightFanoutConsumer,
  type InFlightFanoutDeps,
} from '../../../src/shared/infrastructure/events/realtime/InFlightFanoutConsumer.js';

const CR_A = '00000000-0000-4000-8000-0000000000a1';
const CR_GONE = '00000000-0000-4000-8000-0000000000a9';

function event(type: string, changeRequestId: string): WorkflowEvent {
  return {
    type,
    correlationId: 'corr',
    changeRequestId,
    occurredAt: '2026-09-28T12:00:00.000Z',
    data: {},
  } as unknown as WorkflowEvent;
}

function setup(over: Partial<InFlightFanoutDeps> = {}) {
  const sent: { customerId: string; name: string; payload: unknown }[] = [];
  const broadcaster: IRealtimeBroadcaster = {
    broadcastToCr: vi.fn(),
    broadcastToUser: vi.fn(),
    broadcastToCustomer: (customerId, name, payload) => {
      sent.push({ customerId, name, payload });
    },
    roomMemberCount: () => 0,
  };
  const repositoryOf = vi.fn((id: string) => Promise.resolve(id === CR_A ? 'repo-a' : null));
  const deps: InFlightFanoutDeps = {
    broadcaster,
    repositoryOf,
    customerOf: (repositoryId) => Promise.resolve(repositoryId === 'repo-a' ? 'cust-a' : null),
    ...over,
  };
  return { consumer: new InFlightFanoutConsumer(deps), sent, repositoryOf };
}

describe('InFlightFanoutConsumer', () => {
  it('sends a cr.changed to its customer’s room only', async () => {
    const { consumer, sent } = setup();
    await consumer.consume(event('cr.changed', CR_A));
    expect(sent).toEqual([
      {
        customerId: 'cust-a',
        name: IN_FLIGHT_CHANGED,
        payload: { subject: { type: 'change_request', id: CR_A } },
      },
    ]);
  });

  it('sends nothing for another event or a CR that is gone', async () => {
    const { consumer, sent } = setup();
    await consumer.consume(event('cr.activity.started', CR_A));
    await consumer.consume(event('cr.changed', CR_GONE));
    expect(sent).toEqual([]);
  });

  it('reads a CR’s repository once', async () => {
    const { consumer, repositoryOf } = setup();
    await consumer.consume(event('cr.changed', CR_A));
    await consumer.consume(event('cr.changed', CR_A));
    expect(repositoryOf).toHaveBeenCalledTimes(1);
  });

  it('tells the api the customer changed before the room is told', async () => {
    const order: string[] = [];
    const { consumer, sent } = setup({
      changed: (customerId) => {
        order.push(`changed ${customerId} after ${String(sent.length)} sent`);
      },
    });
    await consumer.consume(event('cr.changed', CR_A));
    consumer.signal('cust-b', { type: 'work_item', id: 'w-1' });
    expect(order).toEqual(['changed cust-a after 0 sent', 'changed cust-b after 1 sent']);
  });

  it('never throws when a lookup fails', async () => {
    const { consumer, sent } = setup({
      customerOf: () => Promise.reject(new Error('db down')),
    });
    await expect(consumer.consume(event('cr.changed', CR_A))).resolves.toBeUndefined();
    expect(sent).toEqual([]);
  });

  it('forwards a work signal to the customer it names', () => {
    const { consumer, sent } = setup();
    consumer.signal('cust-b', { type: 'intake', id: 'intake-1' });
    expect(sent).toEqual([
      {
        customerId: 'cust-b',
        name: IN_FLIGHT_CHANGED,
        payload: { subject: { type: 'intake', id: 'intake-1' } },
      },
    ]);
  });
});
