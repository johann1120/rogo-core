// An error's cause chain as the records keep it (_plans/cr-diagnosis-finds-the-cause.md 1.4).

import { describe, expect, it } from 'vitest';
import {
  errorDetailOf,
  innermostMessageOf,
  messageChainOf,
} from '../../../src/agent-execution/core/domain/error-detail.js';

describe('errorDetailOf', () => {
  it('lists the chain outermost first, innermost last, with a code where the error has one', () => {
    const inner = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    const middle = new TypeError('write failed', { cause: inner });
    const outer = new Error('save failed', { cause: middle });
    expect(errorDetailOf(outer)).toEqual([
      { name: 'Error', message: 'save failed' },
      { name: 'TypeError', message: 'write failed' },
      { name: 'Error', message: 'connection reset', code: 'ECONNRESET' },
    ]);
  });

  it('keeps a numeric code as text and a thrown non-Error as one entry', () => {
    expect(errorDetailOf(Object.assign(new Error('x'), { code: 42 }))).toEqual([
      { name: 'Error', message: 'x', code: '42' },
    ]);
    expect(errorDetailOf('plain text')).toEqual([{ name: 'string', message: 'plain text' }]);
    expect(errorDetailOf(new Error('wrapped', { cause: 'a reason' }))).toEqual([
      { name: 'Error', message: 'wrapped' },
      { name: 'string', message: 'a reason' },
    ]);
  });

  it('stops at a cycle and at a bounded depth', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as { cause?: unknown }).cause = b;
    expect(errorDetailOf(b).map((e) => e.message)).toEqual(['b', 'a']);
    let deep: Error = new Error('0');
    for (let i = 1; i < 30; i += 1) deep = new Error(String(i), { cause: deep });
    expect(errorDetailOf(deep)).toHaveLength(10);
  });

  it('scrubs a secret and bounds each message', () => {
    const [entry] = errorDetailOf(new Error(`token ghp_${'a'.repeat(30)} ${'y'.repeat(4000)}`));
    expect(entry?.message).not.toContain('ghp_');
    expect(entry?.message).toContain('truncated from');
  });
});

describe('messageChainOf and innermostMessageOf', () => {
  it('joins the chain outermost first, and names the innermost', () => {
    const error = new Error('outer', { cause: new Error('middle', { cause: new Error('inner') }) });
    expect(messageChainOf(error)).toBe('outer <- middle <- inner');
    expect(innermostMessageOf(error)).toBe('inner');
  });

  it('bounds the joined chain', () => {
    let error = new Error('m'.repeat(900));
    for (let i = 0; i < 5; i += 1) error = new Error('m'.repeat(900), { cause: error });
    expect(messageChainOf(error)).toContain('truncated from');
  });
});

// run-logging 2.3: an error's `evidence` (what its failure was decided on) sits beside its message
// on its own link, bounded at 4 KB and scrubbed — never cut to a message's 1 KB.
describe('errorDetailOf keeps an error’s evidence', () => {
  it('keeps evidence over 1 KB whole on its link, and bounds it at 4 KB', () => {
    const reply = `${'x'.repeat(2000)} the telling end`;
    const judged = Object.assign(new Error('judge unavailable'), { evidence: reply });
    expect(errorDetailOf(new Error('step failed', { cause: judged }))).toEqual([
      { name: 'Error', message: 'step failed' },
      { name: 'Error', message: 'judge unavailable', evidence: reply },
    ]);
    const huge = Object.assign(new Error('e'), { evidence: 'y'.repeat(10_000) });
    const [link] = errorDetailOf(huge);
    expect(link?.evidence?.length).toBeLessThanOrEqual(4096);
    expect(link?.evidence).toContain('characters cut');
  });

  it('scrubs a secret in the evidence and ignores a non-string one', () => {
    const leaked = Object.assign(new Error('e'), {
      evidence: 'token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 in the reply',
    });
    expect(errorDetailOf(leaked)[0]?.evidence).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(errorDetailOf(Object.assign(new Error('e'), { evidence: 42 }))[0]).toEqual({
      name: 'Error',
      message: 'e',
    });
  });
});
