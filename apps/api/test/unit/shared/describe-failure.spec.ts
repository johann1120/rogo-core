// describeFailure (_plans/failure-logging-and-diagnosis.md, 1.2): the portable description
// of a caught failure — innermost message, bounded chain, the record id met on the chain,
// a stack only when asked for.

import { describe, expect, it } from 'vitest';

import { RecordedActivityFailure } from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';
import { causeChainOf, describeFailure } from '../../../src/shared/core/domain/describe-failure.js';

class NamedError extends Error {
  constructor(name: string, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = name;
  }
}

describe('describeFailure', () => {
  it('a plain Error: its own message and name, a one-link chain, no stack by default', () => {
    expect(describeFailure(new Error('plain'))).toEqual({
      message: 'plain',
      type: 'Error',
      chain: [{ type: 'Error', message: 'plain' }],
    });
  });

  it('a three-deep chain: the innermost message and its type, the chain outermost first', () => {
    const error = new NamedError(
      'Outer',
      'outer',
      new NamedError('Middle', 'middle', new NamedError('Root', 'root cause')),
    );
    expect(describeFailure(error)).toEqual({
      message: 'root cause',
      type: 'Root',
      chain: [
        { type: 'Outer', message: 'outer' },
        { type: 'Middle', message: 'middle' },
        { type: 'Root', message: 'root cause' },
      ],
    });
  });

  it('an empty message on the way keeps the last non-empty one', () => {
    const error = new NamedError('Outer', 'outer', new NamedError('Root', ''));
    const out = describeFailure(error);
    expect(out.message).toBe('outer');
    expect(out.type).toBe('Outer');
    expect(out.chain).toEqual([
      { type: 'Outer', message: 'outer' },
      { type: 'Root', message: '' },
    ]);
  });

  it('an Error with no message anywhere is its String()', () => {
    // eslint-disable-next-line unicorn/error-message -- the empty message is the case under test
    expect(describeFailure(new Error('')).message).toBe('Error');
  });

  it('non-Error inputs are stringified, typed NonError', () => {
    expect(describeFailure('just text')).toEqual({
      message: 'just text',
      type: 'NonError',
      chain: [{ type: 'NonError', message: 'just text' }],
    });
    expect(describeFailure({ code: 1 }).message).toBe('[object Object]');
    expect(describeFailure(void 0).message).toBe('undefined');
    expect(describeFailure(null).message).toBe('null');
    expect(describeFailure(42).message).toBe('42');
  });

  it('a non-Error cause ends the chain and gives no message', () => {
    const out = describeFailure(new Error('outer', { cause: 'a string cause' }));
    expect(out.message).toBe('outer');
    expect(out.chain).toEqual([
      { type: 'Error', message: 'outer' },
      { type: 'NonError', message: 'a string cause' },
    ]);
  });

  it('RecordedActivityFailure: its record id is picked up, the cause’s message kept', () => {
    const out = describeFailure(
      new RecordedActivityFailure('rec-1', new Error('the store is down')),
    );
    expect(out).toEqual({
      message: 'the store is down',
      type: 'Error',
      chain: [
        { type: 'RecordedActivityFailure', message: 'the store is down' },
        { type: 'Error', message: 'the store is down' },
      ],
      activityRecordId: 'rec-1',
    });
  });

  it('an activityRecordId deeper on the chain is picked up too', () => {
    const inner = Object.assign(new Error('inner'), { activityRecordId: 'rec-deep' });
    expect(describeFailure(new Error('outer', { cause: inner })).activityRecordId).toBe('rec-deep');
  });

  it('a chain longer than five keeps the outermost and the innermost four, counting the rest', () => {
    let error: Error = new NamedError('L7', 'level 7');
    for (let level = 6; level >= 1; level -= 1) {
      error = new NamedError(`L${level}`, `level ${level}`, error);
    }
    const out = describeFailure(error);
    expect(out.message).toBe('level 7');
    expect(out.chain.map((link) => link.type)).toEqual(['L1', 'L4', 'L5', 'L6', 'L7']);
    expect(out.chainOmitted).toBe(2);
  });

  it('a link message over 1 KB is cut to 1024 characters; the reason itself is kept whole', () => {
    const long = 'x'.repeat(5000);
    const out = describeFailure(new Error(long));
    expect(out.message).toBe(long);
    const [first] = out.chain;
    expect(first?.message).toHaveLength(1024);
    expect(first?.message.endsWith('…')).toBe(true);
  });

  it('a cause cycle stops the walk', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as { cause?: unknown }).cause = b;
    expect(causeChainOf(a)).toEqual([a, b]);
    expect(describeFailure(a).message).toBe('b');
  });

  it('the stack is included only when asked for, from the innermost Error', () => {
    const root = new Error('root');
    const out = describeFailure(new Error('outer', { cause: root }), { stack: true });
    expect(out.stack).toBe(root.stack);
    expect(describeFailure(new Error('outer', { cause: root }))).not.toHaveProperty('stack');
    expect(describeFailure('text', { stack: true })).not.toHaveProperty('stack');
  });

  it('the output is plain JSON', () => {
    const out = describeFailure(new RecordedActivityFailure('rec-1', new Error('x')));
    const text = JSON.stringify(out);
    expect(JSON.parse(text)).toEqual(out);
  });
});
