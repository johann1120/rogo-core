// Baseline (_plans/cr-diagnosis-finds-the-cause.md, 0.2): the run record's logs part
// (run-record/assemble/logs.ts) with a fixed fake RunLogSource — the query it makes and the lines
// it stores, as they are before `cr_logs` gains its attempt read (Phase 3). Phase 3 must leave
// this read unchanged: the run record keeps `warnAndErrorLines` alone.

import { describe, expect, it } from 'vitest';
import type { CrInput } from '../../../src/run-insights/core/run-record/assemble/assembler.js';
import { logsAssembler } from '../../../src/run-insights/core/run-record/assemble/logs.js';
import { contentOf } from '../../../src/run-insights/core/run-record/domain/part.js';
import type { AttemptRows } from '../../../src/run-insights/core/run-record/domain/sources.js';
import type {
  RunLogQuery,
  RunLogSource,
  RunLogs,
} from '../../../src/run-insights/core/run-record/ports/RunLogSource.port.js';

const CR = 'cr-logs-part-1';
const HOUR = 3_600_000;
const NOW = new Date('2026-10-27T12:00:00.000Z');
const LINES = [
  '{"level":"warn","correlationId":"corr-a","msg":"slow"}',
  '{"level":"error","correlationId":"corr-b","msg":"activity.attempt.failed"}',
];

class FixedLogs implements RunLogSource {
  readonly queries: RunLogQuery[] = [];
  constructor(private readonly answer: RunLogs) {}
  warnAndErrorLines(query: RunLogQuery): Promise<RunLogs> {
    this.queries.push(query);
    return Promise.resolve(this.answer);
  }
}

function attempt(correlationId: string | null, startedAt: Date | null): AttemptRows {
  return { correlationId, startedAt } as unknown as AttemptRows;
}

function input(attempts: AttemptRows[]): CrInput {
  return {
    changeRequestId: CR,
    kind: 'final',
    run: { generation: 0, runId: null, endedAt: null },
    cr: null,
    identity: null,
    attempts,
    finalHead: null,
  } as unknown as CrInput;
}

const retention = (ms: number) => () => Promise.resolve(ms);

describe('the run record logs part, baseline', () => {
  it('no attempts: no query, nothing stored', async () => {
    const source = new FixedLogs({ available: true, lines: LINES, truncated: false });
    const out = await logsAssembler(source, () => NOW, retention(72 * HOUR)).assemble(input([]));
    expect(out).toEqual({ parts: [], gaps: [] });
    expect(source.queries).toEqual([]);
  });

  it('the query: the CR id, distinct correlation ids, earliest start or an hour, 2000 lines', async () => {
    const source = new FixedLogs({ available: true, lines: LINES, truncated: false });
    const out = await logsAssembler(source, () => NOW, retention(72 * HOUR)).assemble(
      input([
        attempt('corr-a', new Date(NOW.getTime() - 3 * HOUR)),
        attempt('corr-a', new Date(NOW.getTime() - 2 * HOUR)),
        attempt(null, null),
        attempt('corr-b', new Date(NOW.getTime() - 10 * 60_000)),
      ]),
    );
    expect(source.queries).toEqual([
      {
        changeRequestId: CR,
        correlationIds: ['corr-a', 'corr-b'],
        from: new Date(NOW.getTime() - 3 * HOUR),
        to: NOW,
        limit: 2000,
      },
    ]);
    expect(out.gaps).toEqual([]);
    expect(out.parts).toHaveLength(1);
    expect(out.parts[0]?.role).toBe('logs');
    expect(out.parts[0]?.part.kind).toBe('logs');
    const part = out.parts[0]?.part;
    const body =
      part === undefined ? null : contentOf({ encoding: 'gzip', blob: part.blob ?? null });
    expect(body?.toString('utf8')).toBe(LINES.join('\n'));
  });

  it('a short window is an hour; one past retention is cut to it, with an expected gap', async () => {
    const short = new FixedLogs({ available: true, lines: [], truncated: false });
    await logsAssembler(short, () => NOW, retention(72 * HOUR)).assemble(
      input([attempt('c', new Date(NOW.getTime() - 60_000))]),
    );
    expect(short.queries[0]?.from).toEqual(new Date(NOW.getTime() - HOUR));

    const old = new FixedLogs({ available: true, lines: [], truncated: false });
    const out = await logsAssembler(old, () => NOW, retention(24 * HOUR)).assemble(
      input([attempt('c', new Date(NOW.getTime() - 48 * HOUR))]),
    );
    expect(old.queries[0]?.from).toEqual(new Date(NOW.getTime() - 24 * HOUR));
    expect(out.gaps).toEqual([
      {
        role: 'logs',
        kind: 'logs',
        reason: 'retention',
        expected: true,
        detail: 'lines older than 1 day are gone',
      },
    ]);
  });

  it('truncated is an expected gap; unavailable is a gap with its reason and no part', async () => {
    const cut = new FixedLogs({ available: true, lines: LINES, truncated: true });
    const out = await logsAssembler(cut, () => NOW, retention(72 * HOUR)).assemble(
      input([attempt('c', NOW)]),
    );
    expect(out.gaps).toEqual([
      {
        role: 'logs',
        kind: 'logs',
        reason: 'truncated',
        expected: true,
        detail: 'first 2000 lines',
      },
    ]);
    const dark = new FixedLogs({ available: false, reason: 'LOKI_URL is not set' });
    expect(
      await logsAssembler(dark, () => NOW, retention(72 * HOUR)).assemble(
        input([attempt('c', NOW)]),
      ),
    ).toEqual({
      parts: [],
      gaps: [
        {
          role: 'logs',
          kind: 'logs',
          reason: 'unavailable',
          expected: false,
          detail: 'LOKI_URL is not set',
        },
      ],
    });
  });
});
