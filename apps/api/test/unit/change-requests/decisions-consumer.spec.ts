// The `rogo-decisions` consumer (_plans/jev/jev-pilots-implementation.md 4.2, 4.7): its group on
// `rogo:events` at `$`, and what it does with each event — a park's outcome first, then the park
// triaged; every other event looked at only for an outcome; `cr.changed` passed over. The event
// reaches core as the archiver keeps it, its workflow event id included.

import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import {
  asLogRow,
  DecisionsConsumer,
} from '../../../src/change-requests/infrastructure/events/DecisionsConsumer.js';
import type { EventLogRow } from '../../../src/shared/core/domain/event-log.js';
import {
  DECISIONS_GROUP,
  EVENTS_STREAM,
  setupConsumerGroups,
} from '../../../src/shared/infrastructure/events/setupConsumerGroups.js';

function event(type: WorkflowEvent['type'], o: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    type,
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    occurredAt: '2026-10-09T01:00:00.000Z',
    data: {},
    ...o,
  };
}

function consumer() {
  const seen: string[] = [];
  const rows: EventLogRow[] = [];
  const subject = new DecisionsConsumer(
    {
      onParked: (row) => {
        seen.push(`triage ${row.eventType}`);
        rows.push(row);
        return Promise.resolve({ triaged: true, eventId: row.eventId ?? '' });
      },
    },
    {
      observe: (row) => {
        seen.push(`outcome ${row.eventType}`);
        return Promise.resolve();
      },
    },
  );
  return { subject, seen, rows };
}

describe('DecisionsConsumer', () => {
  it('creates its group on the event stream at $, once', async () => {
    const calls: unknown[][] = [];
    const client = {
      xgroup: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve('OK');
      },
    } as unknown as Redis;
    await setupConsumerGroups(client);
    expect(DECISIONS_GROUP).toBe('rogo-decisions');
    expect(calls.filter((args) => args[2] === DECISIONS_GROUP)).toEqual([
      ['CREATE', EVENTS_STREAM, 'rogo-decisions', '$', 'MKSTREAM'],
    ]);
  });

  it('labels the park before it, then triages a park', async () => {
    const { subject, seen, rows } = consumer();
    await subject.consume(
      event('cr.blocked', {
        eventId: 'cr-cr-1:41',
        phaseId: 'phase-row-2',
        data: { stepIndex: 1, blockKind: 'error', reason: 'x' },
      }),
    );
    expect(seen).toEqual(['outcome cr.blocked', 'triage cr.blocked']);
    expect(rows).toEqual([
      {
        id: 'cr-cr-1:41',
        eventId: 'cr-cr-1:41',
        eventType: 'cr.blocked',
        changeRequestId: 'cr-1',
        correlationId: 'corr-1',
        occurredAt: new Date('2026-10-09T01:00:00.000Z'),
        entityType: 'workflow',
        entityId: 'phase-row-2',
        eventData: { stepIndex: 1, blockKind: 'error', reason: 'x' },
        createdAt: new Date('2026-10-09T01:00:00.000Z'),
      },
    ]);
  });

  it('looks at every other event only for an outcome, and passes over cr.changed', async () => {
    const { subject, seen } = consumer();
    await subject.consume(event('cr.activity.started', { data: { activityType: 'developer' } }));
    await subject.consume(event('cr.changed', { data: { revision: 3 } }));
    expect(seen).toEqual(['outcome cr.activity.started']);
  });

  it('keeps an activity event’s phase in its data, as the archiver does', () => {
    const row = asLogRow(
      event('cr.activity.started', {
        data: { activityRecordId: 'rec-1', activityType: 'developer', phaseId: 'phase-row-2' },
      }),
    );
    expect(row.entityType).toBe('activity_record');
    expect(row.entityId).toBe('rec-1');
    expect(row.eventData['phaseId']).toBe('phase-row-2');
    expect(row.eventId).toBeUndefined();
  });
});
