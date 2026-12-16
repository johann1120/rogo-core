// A timer's tick runs in its sweep frame (run-logging-and-error-handling, 0.3), shown on one
// converted timer, the outbox relay's: a thrown tick is logged `sweep.tick.failed` with `err` and
// swallowed, and every tick keeps the sweep's one `correlationId` with a `sweepRunId` of its own.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getLogger } from '../../../src/logger.js';
import { startEventDeliveryRelay } from '../../../src/shared/infrastructure/events/EventDeliveryRelay.js';

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

const capture = {
  write: (chunk: string) => {
    lines.push(JSON.parse(chunk) as Line);
  },
};

beforeEach(() => {
  lines = [];
  original = base[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'debug';
  base[pino.symbols.streamSym] = capture;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  base[pino.symbols.streamSym] = original;
  logger.level = level;
});

describe('the outbox relay timer in its sweep frame', () => {
  it('logs a thrown tick and gives every tick the sweep correlation with its own run id', async () => {
    let calls = 0;
    const relay = {
      run: (): Promise<number> => {
        calls += 1;
        if (calls === 1) throw new Error('the outbox is away');
        getLogger().info({ call: calls }, 'relay.ran');
        return Promise.resolve(0);
      },
      stop: (): Promise<void> => Promise.resolve(),
    };

    const stop = startEventDeliveryRelay(relay, 1000);
    await vi.advanceTimersByTimeAsync(2000);
    await stop();

    const failed = lines.filter((line) => line['msg'] === 'sweep.tick.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      level: 'error',
      correlationId: 'sweep:event_delivery_relay',
      sweep: 'event_delivery_relay',
      err: { message: 'the outbox is away' },
    });

    const ran = lines.filter((line) => line['msg'] === 'relay.ran');
    expect(ran).toHaveLength(2);
    for (const line of ran) {
      expect(line).toMatchObject({
        correlationId: 'sweep:event_delivery_relay',
        sweep: 'event_delivery_relay',
      });
      expect(typeof line['sweepRunId']).toBe('string');
    }
    expect(ran[0]?.['sweepRunId']).not.toBe(ran[1]?.['sweepRunId']);
    expect(ran[0]?.['sweepRunId']).not.toBe(failed[0]?.['sweepRunId']);
  });
});
