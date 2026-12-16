import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import { EventLogOrphanError } from '../../../src/shared/core/domain/errors.js';
import {
  decodeEventEnvelope,
  encodeEventEnvelope,
} from '../../../src/shared/core/domain/workflow-event-log.js';
import { FakeEventLog } from '../../../src/shared/core/ports/__fakes__/FakeEventLog.js';
import {
  EventArchiverRetirementPending,
  retireEventArchiver,
} from '../../../src/shared/infrastructure/events/retireEventArchiver.js';

function fields(over: Partial<WorkflowEvent> = {}): string[] {
  return decodeEventEnvelope(
    encodeEventEnvelope({
      type: 'cr.activity.started',
      changeRequestId: 'cr-1',
      correlationId: 'correlation',
      occurredAt: '2026-01-01T00:00:00Z',
      data: { z: 1, a: 2 },
      ...over,
    }),
  );
}

function harness() {
  const client = {
    xpending: vi.fn<Redis['xpending']>().mockResolvedValue([]),
    xrange: vi.fn<Redis['xrange']>().mockResolvedValue([]),
    xreadgroup: vi.fn<(...args: unknown[]) => Promise<unknown[] | null>>().mockResolvedValue(null),
    xack: vi.fn<Redis['xack']>().mockResolvedValue(1),
    eval: vi.fn<Redis['eval']>().mockResolvedValue(1),
  };
  const log = new FakeEventLog();
  const logger = { warn: vi.fn(), info: vi.fn() };
  const run = (options?: { maxEvents?: number; maxDurationMs?: number }) =>
    retireEventArchiver(client as unknown as Redis, log, logger, options);
  return { client, log, logger, run };
}

describe('legacy event archiver retirement', () => {
  it('is a no-op when another process already retired the group', async () => {
    const h = harness();
    h.client.xpending.mockRejectedValueOnce(new Error('NOGROUP No such consumer group'));
    await h.run();
    expect(h.client.eval).not.toHaveBeenCalled();
    expect(h.client.xack).not.toHaveBeenCalled();
  });

  it('retains pending and unread history before acknowledging, without queueing transport', async () => {
    const h = harness();
    h.client.xpending.mockResolvedValueOnce([['1-0', 'old', 1, 1]]);
    h.client.xrange.mockResolvedValueOnce([['1-0', fields({ eventId: 'original-id' })]]);
    h.client.xreadgroup.mockResolvedValueOnce([['rogo:events', [['2-0', fields()]]]]);
    h.client.xack.mockImplementation(async () => {
      expect(await h.log.read('cr/cr-1', 0, 10)).not.toHaveLength(0);
      return 1;
    });
    await h.run();
    expect((await h.log.read('cr/cr-1', 0, 10)).map((row) => row.eventId)).toEqual([
      'original-id',
      'redis:2-0',
    ]);
    expect(h.log.envelopes.size).toBe(0);
    expect(h.client.xack).toHaveBeenCalledTimes(2);
    expect(h.client.eval).toHaveBeenCalledTimes(1);
  });

  it('leaves an append failure unacknowledged and preserves the group for retry', async () => {
    const h = harness();
    h.client.xpending.mockResolvedValueOnce([['1-0', 'old', 1, 1]]);
    h.client.xrange.mockResolvedValueOnce([['1-0', fields()]]);
    vi.spyOn(h.log, 'append').mockRejectedValueOnce(new Error('database down'));
    await expect(h.run()).rejects.toThrow('database down');
    expect(h.client.xack).not.toHaveBeenCalled();
    expect(h.client.eval).not.toHaveBeenCalled();
  });

  it('deduplicates a retained message whose acknowledgement failed on the previous pass', async () => {
    const h = harness();
    h.client.xpending.mockResolvedValue([['1-0', 'old', 1, 1]]);
    h.client.xrange.mockResolvedValue([['1-0', fields()]]);
    h.client.xack.mockRejectedValueOnce(new Error('lost acknowledgement'));
    await expect(h.run()).rejects.toThrow('lost acknowledgement');
    await h.run();
    expect(await h.log.read('cr/cr-1', 0, 10)).toHaveLength(1);
    expect(h.client.eval).toHaveBeenCalledTimes(1);
  });

  it('acknowledges transient refetches and gone CR exclusions, warning only on the latter', async () => {
    const h = harness();
    h.client.xreadgroup.mockResolvedValueOnce([
      [
        'rogo:events',
        [
          ['1-0', fields({ type: 'cr.changed' })],
          ['2-0', fields()],
        ],
      ],
    ]);
    vi.spyOn(h.log, 'append').mockRejectedValueOnce(new EventLogOrphanError('cr-1'));
    await h.run();
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(h.client.xack).toHaveBeenCalledTimes(2);
  });

  it('refuses malformed data without acknowledgement or destruction', async () => {
    const h = harness();
    const invalid = fields();
    invalid[invalid.indexOf('data') + 1] = '{invalid';
    h.client.xreadgroup.mockResolvedValueOnce([['rogo:events', [['1-0', invalid]]]]);
    await expect(h.run()).rejects.toThrow('invalid data');
    expect(h.client.xack).not.toHaveBeenCalled();
    expect(h.client.eval).not.toHaveBeenCalled();
  });

  it('refuses a trimmed pending message instead of dropping its group', async () => {
    const h = harness();
    h.client.xpending.mockResolvedValueOnce([['1-0', 'old', 1, 1]]);
    await expect(h.run()).rejects.toThrow('was trimmed');
    expect(h.client.xack).not.toHaveBeenCalled();
    expect(h.client.eval).not.toHaveBeenCalled();
  });

  it('loops when the atomic guard finds work claimed after the prior scan', async () => {
    const h = harness();
    h.client.xpending.mockResolvedValueOnce([]).mockResolvedValueOnce([['2-0', 'raced', 1, 1]]);
    h.client.xrange.mockResolvedValueOnce([['2-0', fields()]]);
    h.client.eval.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await h.run();
    expect((await h.log.read('cr/cr-1', 0, 10)).map((row) => row.eventId)).toEqual(['redis:2-0']);
    expect(h.client.eval).toHaveBeenCalledTimes(2);
  });

  it('bounds each pass, refuses readiness while backlog remains, then resumes without duplicate identities', async () => {
    const h = harness();
    h.client.xreadgroup.mockResolvedValueOnce([['rogo:events', [['1-0', fields()]]]]);
    h.client.eval.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(h.run({ maxEvents: 1 })).rejects.toBeInstanceOf(EventArchiverRetirementPending);
    h.client.xpending.mockResolvedValueOnce([['2-0', 'migration', 1, 1]]);
    h.client.xrange.mockResolvedValueOnce([['2-0', fields()]]);
    await h.run({ maxEvents: 1 });
    expect((await h.log.read('cr/cr-1', 0, 10)).map((row) => row.eventId)).toEqual([
      'redis:1-0',
      'redis:2-0',
    ]);
    expect(h.log.envelopes.size).toBe(0);
  });
});
