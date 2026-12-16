// Phase 6 — exercise the two stream consumers in isolation. We bypass the
// Redis loop and call `consume()` directly; the loop is covered by the
// live e2e suite under Docker.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkflowEvent } from '../../src/change-requests/core/domain/workflow.js';
import {
  resolveEntityId,
  resolveEntityType,
} from '../../src/shared/core/domain/workflow-event-log.js';
import { FakeEventLog } from '../../src/shared/core/ports/__fakes__/FakeEventLog.js';
import { getRealtimeBroadcaster } from '../../src/shared/core/ports/RealtimeBroadcaster.port.js';
import { DurableEventPublisher } from '../../src/shared/infrastructure/events/DurableEventPublisher.js';
import { parseWorkflowEvent } from '../../src/shared/infrastructure/events/parseWorkflowEvent.js';
import { SocketIOFanoutConsumer } from '../../src/shared/infrastructure/events/realtime/SocketIOFanoutConsumer.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

function makeEvent(overrides: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    type: 'cr.state.changed',
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    occurredAt: new Date().toISOString(),
    data: { fromStatus: 'draft', toStatus: 'requirements' },
    ...overrides,
  };
}

describe('log-first event publishing', () => {
  it('writes one row per event with the resolved entity type before transport', async () => {
    const log = new FakeEventLog();
    const publisher = new DurableEventPublisher(log, { publish: () => Promise.resolve() }, () =>
      Promise.resolve(),
    );
    await publisher.publish(
      makeEvent({ type: 'cr.activity.started', data: { activityRecordId: 'ar-1' } }),
    );
    await publisher.publish(makeEvent({ type: 'cr.phase.started', data: { phaseId: 'ph-1' } }));
    const rows = await log.read('cr/cr-1', 0, 100);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ entityType: 'activity_record', entityId: 'ar-1' });
    expect(rows[1]).toMatchObject({ entityType: 'implementation_phase', entityId: 'ph-1' });
    expect(log.envelopes.size).toBe(2);
  });
});

describe('SocketIOFanoutConsumer', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('broadcasts to the CR room with the event type as the wire name', async () => {
    const consumer = new SocketIOFanoutConsumer(getRealtimeBroadcaster());
    await consumer.consume(
      makeEvent({
        type: 'cr.activity.completed',
        changeRequestId: 'cr-42',
        data: { activityRecordId: 'ar-1', status: 'success' },
      }),
    );
    expect(harness.store.broadcastedEvents).toHaveLength(1);
    const [entry] = harness.store.broadcastedEvents;
    if (!entry) throw new Error('missing broadcast');
    expect(entry.crId).toBe('cr-42');
    expect(entry.name).toBe('cr.activity.completed');
    const payload = entry.payload as {
      type: string;
      correlationId: string;
      changeRequestId: string;
      phaseId: string | null;
      data: Record<string, unknown>;
    };
    // Wire shape mirrors WorkflowEventOnWire / the replay endpoint so the
    // client reducer can handle live + replayed events uniformly.
    expect(payload.type).toBe('cr.activity.completed');
    expect(payload.correlationId).toBe('corr-1');
    expect(payload.changeRequestId).toBe('cr-42');
    expect(payload.data['activityRecordId']).toBe('ar-1');
    expect(payload.data['status']).toBe('success');
  });
});

describe('entity-type resolution helpers', () => {
  it('maps each event-type prefix to the right entity type', () => {
    expect(resolveEntityType('cr.state.changed')).toBe('change_request');
    expect(resolveEntityType('cr.activity.started')).toBe('activity_record');
    expect(resolveEntityType('cr.phase.completed')).toBe('implementation_phase');
    expect(resolveEntityType('cr.gate.cycle.iterated')).toBe('change_request');
    expect(resolveEntityType('cr.workflow.completed')).toBe('change_request');
  });

  it('resolves entity id from data.activityRecordId / phaseId / phaseId envelope / changeRequestId', () => {
    expect(resolveEntityId(makeEvent({ data: { activityRecordId: 'ar-1' } }))).toBe('ar-1');
    expect(resolveEntityId(makeEvent({ data: { phaseId: 'ph-1' } }))).toBe('ph-1');
    expect(
      resolveEntityId(makeEvent({ phaseId: 'ph-env', data: {}, changeRequestId: 'cr-fallback' })),
    ).toBe('ph-env');
    expect(resolveEntityId(makeEvent({ data: {}, changeRequestId: 'cr-fallback' }))).toBe(
      'cr-fallback',
    );
  });
});

describe('parseWorkflowEvent', () => {
  it('round-trips the fields a publisher writes', () => {
    const original = makeEvent({
      type: 'cr.activity.started',
      phaseId: 'ph-9',
      data: { activityRecordId: 'ar-1', attemptNumber: 1 },
    });
    const fields = [
      'type',
      original.type,
      'correlationId',
      original.correlationId,
      'changeRequestId',
      original.changeRequestId,
      'phaseId',
      original.phaseId ?? '',
      'occurredAt',
      original.occurredAt,
      'data',
      JSON.stringify(original.data),
    ];
    const parsed = parseWorkflowEvent(fields);
    expect(parsed).toEqual(original);
  });

  it('omits phaseId when the field is empty', () => {
    const fields = [
      'type',
      'cr.state.changed',
      'correlationId',
      'corr-1',
      'changeRequestId',
      'cr-1',
      'phaseId',
      '',
      'occurredAt',
      new Date().toISOString(),
      'data',
      '{}',
    ];
    const parsed = parseWorkflowEvent(fields);
    expect(parsed.phaseId).toBeUndefined();
  });
});
