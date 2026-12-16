// The run's ids on every line (run-logging-and-error-handling, Area 0): the mixin writes the
// frame's ids on a logger taken before the frame, each key once; a `crLogger`'s own id wins; the
// audit logger carries no frame; frames are copied, never shared; a sweep keeps one correlation
// id; the `err` serializer scrubs; and the helpers the areas build on.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { crLogger, getAuditLogger, getLogger, type RunIds } from '../../../src/logger.js';
import { currentRunIds, withRunContext, withSweep } from '../../../src/run-context.js';
import { absentOn, isAbsence } from '../../../src/shared/core/domain/absent-on.js';
import { failureEvidence } from '../../../src/shared/core/domain/failure-evidence.js';
import { readJsonReply } from '../../../src/shared/core/domain/model-reply.js';
import { scrubSecrets } from '../../../src/shared/core/domain/secret-scrub.js';

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const audit = getAuditLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let originalAudit: unknown;
let level: string;
let raw: string[];
let lines: Line[];

const capture = {
  write: (chunk: string) => {
    raw.push(chunk);
    lines.push(JSON.parse(chunk) as Line);
  },
};

// How many times `key` is written on one raw line — JSON.parse would hide a duplicate.
function occurrences(chunk: string | undefined, key: string): number {
  return (chunk ?? '').split(`"${key}":`).length - 1;
}

beforeEach(() => {
  raw = [];
  lines = [];
  original = base[pino.symbols.streamSym];
  originalAudit = audit[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'debug';
  base[pino.symbols.streamSym] = capture;
  audit[pino.symbols.streamSym] = capture;
});

afterEach(() => {
  base[pino.symbols.streamSym] = original;
  audit[pino.symbols.streamSym] = originalAudit;
  logger.level = level;
});

describe('the frame on every line', () => {
  it('reaches a logger taken before the frame, each key once', () => {
    const wired = getLogger().child({ component: 'wired-at-boot' });
    withRunContext({ correlationId: 'c-1', changeRequestId: 'cr-a', stepAttempt: 2 }, () => {
      wired.info('it.happened');
    });
    expect(lines[0]).toMatchObject({
      correlationId: 'c-1',
      changeRequestId: 'cr-a',
      stepAttempt: 2,
      component: 'wired-at-boot',
    });
    expect(occurrences(raw[0], 'correlationId')).toBe(1);
    expect(occurrences(raw[0], 'changeRequestId')).toBe(1);
    expect(lines[0]).not.toHaveProperty('canonical');
  });

  it("keeps a crLogger's own id — once — inside a frame of the same CR, another CR and none", () => {
    const held = crLogger('cr-held');
    withRunContext({ changeRequestId: 'cr-held' }, () => {
      held.info('same');
    });
    withRunContext({ changeRequestId: 'cr-other', activityRecordId: 'rec-1' }, () => {
      held.info('other');
    });
    held.info('none');
    for (const line of lines) expect(line['changeRequestId']).toBe('cr-held');
    for (const chunk of raw) expect(occurrences(chunk, 'changeRequestId')).toBe(1);
    // The frame fills what the child did not say.
    expect(lines[1]?.['activityRecordId']).toBe('rec-1');
  });

  it('a field on the line itself wins over the frame, written once', () => {
    withRunContext({ changeRequestId: 'cr-frame' }, () => {
      getLogger().info({ changeRequestId: 'cr-line' }, 'explicit');
    });
    expect(lines[0]?.['changeRequestId']).toBe('cr-line');
    expect(occurrences(raw[0], 'changeRequestId')).toBe(1);
  });

  it("writes the line's own fields before the frame's ids", () => {
    withRunContext({ correlationId: 'c-3', changeRequestId: 'cr-c' }, () => {
      getLogger().error({ field: 'result', bytes: 3 }, 'activity.payload.size');
    });
    const text = raw[0] ?? '';
    expect(text.indexOf('"field"')).toBeLessThan(text.indexOf('"changeRequestId"'));
    expect(text.indexOf('"bytes"')).toBeLessThan(text.indexOf('"correlationId"'));
  });

  it('leaves an audit line without the frame', () => {
    withRunContext({ correlationId: 'c-2', changeRequestId: 'cr-b' }, () => {
      getAuditLogger().info({ type: 'activity.started' }, 'audit');
    });
    expect(lines[0]).toMatchObject({ kind: 'audit', type: 'activity.started' });
    expect(lines[0]).not.toHaveProperty('changeRequestId');
    expect(lines[0]).not.toHaveProperty('correlationId');
  });

  it('writes nothing of a frame outside one', () => {
    getLogger().info('bare');
    expect(lines[0]).not.toHaveProperty('correlationId');
  });
});

describe('withRunContext', () => {
  it('copies the frame it enters: concurrent frames keep their own ids', async () => {
    const seen: RunIds[] = [];
    await withRunContext({ correlationId: 'outer', actor: 'person-1' }, () =>
      Promise.all(
        ['cr-1', 'cr-2'].map((changeRequestId, i) =>
          withRunContext({ changeRequestId }, async () => {
            await new Promise((resolve) => setTimeout(resolve, 5 * (2 - i)));
            seen.push(currentRunIds());
          }),
        ),
      ),
    );
    expect(seen).toHaveLength(2);
    for (const ids of seen) {
      expect(ids).toMatchObject({ correlationId: 'outer', actor: 'person-1' });
    }
    expect(new Set(seen.map((ids) => ids.changeRequestId))).toEqual(new Set(['cr-1', 'cr-2']));
  });

  it('an absent id never blanks one the frame has', () => {
    withRunContext({ changeRequestId: 'cr-1' }, () => {
      withRunContext({ changeRequestId: undefined, workItemId: 'wi-1' }, () => {
        expect(currentRunIds()).toMatchObject({ changeRequestId: 'cr-1', workItemId: 'wi-1' });
      });
    });
  });

  it("takes the CR's workflow id as its correlation when there is none to inherit", () => {
    withRunContext({ changeRequestId: 'abc' }, () => {
      expect(currentRunIds().correlationId).toBe('cr-abc');
    });
  });
});

describe('withSweep', () => {
  it('logs a thrown tick with err and reuses one correlation id across ticks', async () => {
    const ticks: RunIds[] = [];
    await withSweep('reaper', () => {
      ticks.push(currentRunIds());
      return Promise.resolve();
    });
    const result = await withSweep<string>('reaper', () => {
      ticks.push(currentRunIds());
      throw new Error('tick broke');
    });
    expect(result).toBeUndefined();
    expect(ticks[0]?.correlationId).toBe('sweep:reaper');
    expect(ticks[1]?.correlationId).toBe('sweep:reaper');
    expect(ticks[0]?.sweepRunId).not.toBe(ticks[1]?.sweepRunId);
    const failed = lines.find((line) => line['msg'] === 'sweep.tick.failed');
    expect(failed).toMatchObject({
      level: 'error',
      sweep: 'reaper',
      correlationId: 'sweep:reaper',
    });
    expect((failed?.['err'] as Line)['message']).toBe('tick broke');
  });
});

describe('scrubbing (0.9)', () => {
  it('logs an err holding a token URL scrubbed, message, stack and cause', () => {
    const url = 'https://x-access-token:ghs_abcdefghijklmnopqrstuvwxyz0123@github.com/o/r.git';
    getLogger().warn(
      { err: new Error(`push to ${url} failed`, { cause: new Error(`fetch ${url}`) }) },
      'git.push.failed',
    );
    const text = raw[0] ?? '';
    expect(text).not.toContain('ghs_abcdefghijklmnopqrstuvwxyz0123');
    expect(text).not.toContain('x-access-token:');
    expect((lines[0]?.['err'] as Line)['message'] as string).toContain('://***@github.com');
  });

  it("scrubs every string field of an error: a child process's cmd and stderr", () => {
    const token = 'ghs_abcdefghijklmnopqrstuvwxyz0123';
    const error = Object.assign(new Error('git push failed'), {
      cmd: `git push https://x-access-token:${token}@github.com/o/r.git`,
      stderr: `fatal: https://x-access-token:${token}@github.com denied`,
      task: { commands: ['push', `https://x-access-token:${token}@github.com/o/r.git`] },
    });
    getLogger().warn({ err: error }, 'git.failed');
    expect(raw[0]).not.toContain(token);
    expect((lines[0]?.['err'] as Line)['cmd']).toContain('://***@github.com');
  });

  it('scrubSecrets takes vendor keys and URL user-info', () => {
    expect(scrubSecrets('key sk-ant-abcdefghijklmnopqrstuvwx at https://u:p@host/x')).toBe(
      'key [REDACTED] at https://***@host/x',
    );
  });
});

function coded(code: string): Error {
  return Object.assign(new Error(code), { code });
}

describe('absentOn', () => {
  it('reads ENOENT as absent and rethrows EACCES', () => {
    expect(() => {
      absentOn(coded('ENOENT'));
    }).not.toThrow();
    expect(() => {
      absentOn(coded('EACCES'));
    }).toThrow('EACCES');
    expect(() => {
      absentOn(new Error('no code'));
    }).toThrow('no code');
    expect(() => {
      absentOn(coded('ENOTDIR'), ['ENOENT', 'ENOTDIR']);
    }).not.toThrow();
    expect(isAbsence(coded('EACCES'))).toBe(false);
  });
});

describe('failureEvidence', () => {
  it('keeps a short text whole, scrubbed; nothing for a blank one', () => {
    expect(failureEvidence('reply ghp_abcdefghijklmnopqrstuvwxyz')).toBe('reply [REDACTED]');
    expect(failureEvidence('  ')).toBeUndefined();
    expect(failureEvidence(null)).toBeUndefined();
  });

  it('cuts a long text in the middle, keeps both ends, never over the bound', () => {
    const text = `HEAD${'x'.repeat(10_000)}TAIL`;
    const kept = failureEvidence(text, 200) ?? '';
    expect(kept.length).toBeLessThanOrEqual(200);
    expect(kept.startsWith('HEAD')).toBe(true);
    expect(kept.endsWith('TAIL')).toBe(true);
    expect(kept).toMatch(/\[\d+ characters cut\]/);
  });
});

describe('readJsonReply', () => {
  const schema = z.object({ verdict: z.enum(['pass', 'fail']) });
  const FIRST_OBJECT = { mode: 'first_object' } as const;

  it('returns each kind', () => {
    expect(readJsonReply('{"verdict":"pass"}', schema, FIRST_OBJECT)).toEqual({
      ok: true,
      value: { verdict: 'pass' },
    });
    expect(readJsonReply('```json\n{"verdict":"fail"}\n```', schema, FIRST_OBJECT)).toMatchObject({
      ok: true,
    });
    expect(readJsonReply('', schema, FIRST_OBJECT)).toMatchObject({ ok: false, kind: 'empty' });
    expect(readJsonReply('I think it passes.', schema, FIRST_OBJECT)).toMatchObject({
      ok: false,
      kind: 'no_json',
      excerpt: 'I think it passes.',
    });
    expect(readJsonReply('{verdict: pass}', schema, FIRST_OBJECT)).toMatchObject({
      ok: false,
      kind: 'not_json',
    });
    const shape = readJsonReply('{"verdict":"maybe"}', schema, FIRST_OBJECT);
    expect(shape).toMatchObject({ ok: false, kind: 'schema', excerpt: '{"verdict":"maybe"}' });
    expect(shape.ok ? '' : shape.detail).toContain('verdict');
  });
});
