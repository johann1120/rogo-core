import { describe, expect, it, vi } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import { TicketStatusConsumer } from '../../../src/infrastructure/ticket-status-consumer.js';

function harness(options: { enabled?: boolean; fail?: boolean; orderFails?: boolean } = {}) {
  const ordered = vi.fn((_proposalId: string) =>
    options.orderFails === true ? Promise.reject(new Error('cycle')) : Promise.resolve(1),
  );
  const proposalDecided = vi.fn((_proposalId: string) =>
    options.fail === true ? Promise.reject(new Error('board down')) : Promise.resolve(1),
  );
  const workItemChanged = vi.fn((_workItemId: string) => Promise.resolve(1));
  const warn = vi.fn();
  const consumer = new TicketStatusConsumer({
    mirror: { proposalDecided, workItemChanged },
    ordering: { proposalDecided: ordered },
    enabled: () => Promise.resolve(options.enabled ?? true),
    workItemOfChangeRequest: (changeRequestId) =>
      Promise.resolve(changeRequestId === 'cr-linked' ? 'wi-1' : null),
    logger: { warn },
  });
  return { consumer, proposalDecided, workItemChanged, warn, ordered };
}

function event(type: string, over: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    type: type as WorkflowEvent['type'],
    correlationId: 'corr-1',
    changeRequestId: '',
    occurredAt: '2026-12-19T10:00:00.000Z',
    data: {},
    ...over,
  };
}

describe('TicketStatusConsumer', () => {
  it('hands a decided proposal to the mirror by its id', async () => {
    const h = harness();
    await h.consumer.consume(
      event('work.signal.proposal_decided', {
        data: { proposalId: 'proposal-1', decision: 'accepted', workItemId: 'wi-1' },
      }),
    );
    expect(h.proposalDecided.mock.calls).toEqual([['proposal-1']]);
    expect(h.ordered.mock.calls).toEqual([['proposal-1']]);
    expect(h.workItemChanged).not.toHaveBeenCalled();
  });

  it('logs an order that cannot be written and still mirrors the decision', async () => {
    const h = harness({ orderFails: true });
    await h.consumer.consume(
      event('work.signal.proposal_decided', { data: { proposalId: 'proposal-1' } }),
    );
    expect(h.proposalDecided.mock.calls).toEqual([['proposal-1']]);
    expect(h.warn).toHaveBeenCalledWith(
      expect.objectContaining({ proposalId: 'proposal-1' }),
      'product.tickets.order_failed',
    );
  });

  it.each([
    'cr.state.changed',
    'cr.workflow.completed',
    'cr.workflow.failed',
    'cr.workflow.cancelled',
  ])('hands the work item of a change request that moved to the mirror (%s)', async (type) => {
    const h = harness();
    await h.consumer.consume(event(type, { changeRequestId: 'cr-linked' }));
    await h.consumer.consume(event(type, { changeRequestId: 'cr-alone' }));
    expect(h.workItemChanged.mock.calls).toEqual([['wi-1']]);
  });

  it('passes over every other event', async () => {
    const h = harness();
    await h.consumer.consume(event('cr.activity.started', { changeRequestId: 'cr-linked' }));
    await h.consumer.consume(event('work.signal.stale', { data: { proposalId: 'proposal-1' } }));
    await h.consumer.consume(event('work.signal.proposal_decided', { data: {} }));
    expect(h.proposalDecided).not.toHaveBeenCalled();
    expect(h.workItemChanged).not.toHaveBeenCalled();
  });

  it('hands a written work item, and a linked change request’s, off the work signals', async () => {
    const h = harness();
    await h.consumer.signal({
      customerId: 'customer-1',
      subject: { type: 'work_item', id: 'wi-2' },
      created: false,
    });
    await h.consumer.signal({
      customerId: 'customer-1',
      subject: { type: 'change_request', id: 'cr-linked' },
      created: false,
    });
    await h.consumer.signal({
      customerId: 'customer-1',
      subject: { type: 'intake', id: 'intake-1' },
      created: true,
    });
    expect(h.workItemChanged.mock.calls).toEqual([
      ['wi-2', 'customer-1'],
      ['wi-1', 'customer-1'],
    ]);
  });

  it('does nothing while ticket boards are switched off', async () => {
    const h = harness({ enabled: false });
    await h.consumer.consume(
      event('work.signal.proposal_decided', { data: { proposalId: 'proposal-1' } }),
    );
    await h.consumer.consume(event('cr.state.changed', { changeRequestId: 'cr-linked' }));
    await h.consumer.signal({
      customerId: 'customer-1',
      subject: { type: 'work_item', id: 'wi-2' },
      created: false,
    });
    expect(h.proposalDecided).not.toHaveBeenCalled();
    expect(h.workItemChanged).not.toHaveBeenCalled();
  });

  it('never throws: a failed mirror write is logged without the event’s data', async () => {
    const h = harness({ fail: true });
    await expect(
      h.consumer.consume(
        event('work.signal.proposal_decided', {
          eventId: 'work-signal:proposal_decided:proposal-1:accepted',
          data: { proposalId: 'proposal-1' },
        }),
      ),
    ).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledTimes(1);
    const [fields, message] = h.warn.mock.calls[0] ?? [];
    expect(message).toBe('product.tickets.mirror_failed');
    expect(Object.keys(fields as object).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'changeRequestId',
      'correlationId',
      'err',
      'eventId',
      'type',
    ]);
  });
});
