// A headless intake's run logs in the intake's frame (run-logging-and-error-handling 9.1): a run
// that throws ends the intake `failed` with why, as it always did, and its line is
// `cr_intake.run.failed` at error with the error under `err` (stack and cause) and `intakeId` from
// the frame. The lines are read off the base logger's stream, as in run-context.spec.ts.

import { randomUUID } from 'node:crypto';

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runHeadlessIntake } from '../../../src/change-requests/core/cr-intake/headless-run.js';
import { FakeIntakeCheckouts } from '../../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeCheckouts.js';
import { FakeIntakeStore } from '../../../src/change-requests/core/cr-intake/ports/__fakes__/FakeIntakeStore.js';
import {
  registerIntakeCheckouts,
  resetIntakeCheckouts,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeCheckouts.port.js';
import {
  registerIntakeStore,
  resetIntakeStore,
} from '../../../src/change-requests/core/cr-intake/ports/IntakeStore.port.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerWorkItemReader,
  resetWorkItemReader,
} from '../../../src/work-tracking/core/ports/WorkItemReader.port.js';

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

describe('a headless intake run', () => {
  let store: FakeIntakeStore;
  let checkouts: FakeIntakeCheckouts;

  beforeEach(() => {
    lines = [];
    original = base[pino.symbols.streamSym];
    level = logger.level;
    logger.level = 'debug';
    base[pino.symbols.streamSym] = capture;
    store = new FakeIntakeStore();
    checkouts = new FakeIntakeCheckouts();
    registerIntakeStore(store);
    registerIntakeCheckouts(checkouts);
  });

  afterEach(() => {
    base[pino.symbols.streamSym] = original;
    logger.level = level;
    resetIntakeStore();
    resetIntakeCheckouts();
    resetWorkItemReader();
  });

  it('that throws logs err with the intake id and still ends the intake failed with why', async () => {
    const cause = new Error('connect ECONNREFUSED 10.0.0.9:443');
    registerWorkItemReader({
      detail: () => Promise.resolve(null),
      get: () => Promise.reject(new Error('provider route unreachable', { cause })),
      similar: () => Promise.resolve([]),
      list: () => Promise.resolve([]),
      workAround: () => Promise.resolve({ comesAfter: [], comesBefore: [], openInProjects: [] }),
    });
    const intake = await store.create({
      customerId: 'customer-1',
      workItemId: randomUUID(),
      workItemRef: 'RQ-9',
      kind: 'request',
      mode: 'headless',
      pinned: {},
      doneWhen: [{ id: 'DW1', text: 'It logs in' }],
      workItemVersion: new Date('2026-10-28T10:00:00.000Z'),
      workItemDigest: 'd'.repeat(64),
      createdBy: null,
    });

    const result = await runHeadlessIntake({ intakeId: intake.id, agentId: 'agent-1' });

    // The outcome is what it always was.
    expect(result).toEqual({ status: 'failed', message: 'provider route unreachable' });
    await expect(store.get(intake.id)).resolves.toMatchObject({
      status: 'failed',
      failureReason: 'provider route unreachable',
    });
    expect(checkouts.released).toContain(intake.id);

    // …and the failure is on the log, with its stack and cause, in the intake's frame.
    const failed = lines.filter((line) => line['msg'] === 'cr_intake.run.failed');
    expect(failed).toHaveLength(1);
    const [line] = failed;
    expect(line).toMatchObject({
      level: 'error',
      intakeId: intake.id,
      correlationId: `cr-intake:${intake.id}`,
      agentId: 'agent-1',
      err: expect.objectContaining({ message: 'provider route unreachable' }) as unknown,
    });
    const err = line?.['err'] as { stack?: string; cause?: { message?: string } };
    expect(err.stack).toContain('provider route unreachable');
    expect(err.cause?.message).toBe('connect ECONNREFUSED 10.0.0.9:443');
  });
});
