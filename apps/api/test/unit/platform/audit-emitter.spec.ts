// PinoAuditEmitter (audit-pipeline Phase 2): what the envelope carries and
// where each field comes from, and that a broken logger never reaches the
// step. Outside a correlation frame and with no OTel provider registered
// (the unit suite), the defaults yield no correlation id and no span.

import { parseAuditEvent } from '@rogo/audit-events';
import { describe, expect, it } from 'vitest';
import { runWithCorrelation } from '../../../src/logger.js';
import { PinoAuditEmitter } from '../../../src/platform/infrastructure/observability/PinoAuditEmitter.js';

const STARTED = {
  type: 'activity.started',
  subject: { changeRequestId: 'cr_1', activityRecordId: 'rec_1', activityType: 'developer' },
  payload: {
    temporal: { workflowId: 'wf', runId: 'run', activityId: '7', attempt: 2 },
    activityFn: 'executeActivity',
  },
} as const;

function capture() {
  const lines: { obj: Record<string, unknown>; msg: string | undefined }[] = [];
  const warnings: unknown[] = [];
  const logger = {
    info: (obj: unknown, msg?: string) => {
      lines.push({ obj: obj as Record<string, unknown>, msg });
    },
    warn: (obj: unknown) => {
      warnings.push(obj);
    },
  };
  return { lines, warnings, logger: logger as never };
}

describe('PinoAuditEmitter', () => {
  it('writes one line that parses as the event, stamped with process, clock and a fresh id', () => {
    const { lines, logger } = capture();
    const emitter = new PinoAuditEmitter({
      process: 'worker',
      deploySha: 'abc1234',
      logger,
      now: () => new Date('2026-09-16T09:00:00.000Z'),
    });

    emitter.emit(STARTED);
    emitter.emit(STARTED);

    expect(lines).toHaveLength(2);
    expect(lines[0]?.msg).toBe('audit activity.started');
    const parsed = parseAuditEvent(
      JSON.stringify({ kind: 'audit', level: 'info', ...lines[0]?.obj }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.event).toMatchObject({
      schemaVersion: 1,
      type: 'activity.started',
      occurredAt: '2026-09-16T09:00:00.000Z',
      subject: STARTED.subject,
      source: { service: 'rogo-api', process: 'worker', deploySha: 'abc1234' },
      payload: STARTED.payload,
    });
    expect(parsed.event).not.toHaveProperty('traceId');
    expect(parsed.event).not.toHaveProperty('correlationId');
    expect(lines[0]?.obj['eventId']).not.toBe(lines[1]?.obj['eventId']);
  });

  it('stamps the stack when it is told one, and leaves it out when not', () => {
    const { lines, logger } = capture();
    new PinoAuditEmitter({ process: 'api', stack: 'rogo-develop', logger }).emit(STARTED);
    new PinoAuditEmitter({ process: 'api', logger }).emit(STARTED);
    expect(lines[0]?.obj['source']).toEqual({
      service: 'rogo-api',
      process: 'api',
      stack: 'rogo-develop',
    });
    expect(lines[1]?.obj['source']).toEqual({ service: 'rogo-api', process: 'api' });
    const parsed = parseAuditEvent(
      JSON.stringify({ kind: 'audit', level: 'info', ...lines[0]?.obj }),
    );
    expect(parsed.ok && parsed.event.source.stack).toBe('rogo-develop');
  });

  // _plans/review-panels.md 5.3: the write path keeps a panel run's place on its subject.
  it("writes a panel run's subject as it was given, and the line parses back with it", () => {
    const { lines, logger } = capture();
    const emitter = new PinoAuditEmitter({ process: 'worker', logger });
    emitter.emit({
      ...STARTED,
      subject: { ...STARTED.subject, panel: { role: 'member', key: 'm2' } },
    });
    emitter.emit({ ...STARTED, subject: { ...STARTED.subject, panel: { role: 'consolidator' } } });

    const panels = lines.map((line) => {
      const parsed = parseAuditEvent(JSON.stringify({ kind: 'audit', level: 'info', ...line.obj }));
      return parsed.ok ? parsed.event.subject.panel : parsed.error;
    });
    expect(panels).toEqual([{ role: 'member', key: 'm2' }, { role: 'consolidator' }]);
  });

  it('carries the active span when there is one', () => {
    const { lines, logger } = capture();
    const emitter = new PinoAuditEmitter({
      process: 'api',
      logger,
      activeSpanContext: () => ({
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
        traceFlags: 1,
      }),
    });
    emitter.emit(STARTED);
    expect(lines[0]?.obj).toMatchObject({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
    });
  });

  it('ignores an invalid (all-zero) span context — the no-op tracer when OTel is off', () => {
    const { lines, logger } = capture();
    const emitter = new PinoAuditEmitter({
      process: 'api',
      logger,
      activeSpanContext: () => ({
        traceId: '00000000000000000000000000000000',
        spanId: '0000000000000000',
        traceFlags: 0,
      }),
    });
    emitter.emit(STARTED);
    expect(lines[0]?.obj).not.toHaveProperty('traceId');
  });

  it('takes the correlation id from the ALS frame, and the event may override it', () => {
    const { lines, logger } = capture();
    const emitter = new PinoAuditEmitter({ process: 'api', logger });

    runWithCorrelation('corr_frame', () => {
      emitter.emit(STARTED);
      emitter.emit({ ...STARTED, correlationId: 'corr_explicit' });
    });
    emitter.emit(STARTED);

    expect(lines.map((line) => line.obj['correlationId'])).toEqual([
      'corr_frame',
      'corr_explicit',
      undefined,
    ]);
  });

  it('omits deploySha when the process has none', () => {
    const { lines, logger } = capture();
    new PinoAuditEmitter({ process: 'api', logger }).emit(STARTED);
    expect(lines[0]?.obj['source']).toEqual({ service: 'rogo-api', process: 'api' });
  });

  it('never throws — a failing logger is reported as a warning, and a dead one is swallowed', () => {
    const warnings: unknown[] = [];
    const failing = {
      info: () => {
        throw new Error('stdout closed');
      },
      warn: (obj: unknown) => {
        warnings.push(obj);
      },
    } as never;
    expect(() => {
      new PinoAuditEmitter({ process: 'api', logger: failing }).emit(STARTED);
    }).not.toThrow();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ type: 'activity.started' });

    const dead = {
      info: () => {
        throw new Error('stdout closed');
      },
      warn: () => {
        throw new Error('still closed');
      },
    } as never;
    expect(() => {
      new PinoAuditEmitter({ process: 'api', logger: dead }).emit(STARTED);
    }).not.toThrow();
  });
});
