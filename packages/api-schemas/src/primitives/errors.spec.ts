// `errorMessage`'s contract (_plans/one-citation-reader-and-shared-helpers.md, 2.2):
// `e instanceof Error ? e.message : fallback`, the fallback defaulting to `String(e)`.

import { describe, expect, it } from 'vitest';
import { errorMessage, rpcErrorText } from './errors.js';

class NamedFailure extends Error {
  override readonly name = 'NamedFailure';
}

describe('errorMessage', () => {
  it.each([
    ['an Error', new Error('boom'), 'boom'],
    ['a TypeError', new TypeError('bad type'), 'bad type'],
    ['an Error subclass', new NamedFailure('named'), 'named'],
    // eslint-disable-next-line unicorn/error-message -- the empty message is the case under test
    ['an Error with an empty message', new Error(''), ''],
    ['an Error with a cause', new Error('outer', { cause: new Error('inner') }), 'outer'],
    ['a non-ASCII message', new Error('Риски'), 'Риски'],
    ['a thrown string', 'boom', 'boom'],
    ['an empty string', '', ''],
    ['undefined', undefined, 'undefined'],
    ['null', null, 'null'],
    ['a number', 42, '42'],
    ['a symbol', Symbol('s'), 'Symbol(s)'],
    ['an object', { a: 1 }, '[object Object]'],
    ['an error-like object', { message: 'not an Error' }, '[object Object]'],
  ])('reads %s', (_label, value, expected) => {
    expect(errorMessage(value)).toBe(expected);
  });

  it('uses the fallback for anything but an Error', () => {
    expect(errorMessage('x', 'fallback')).toBe('fallback');
    expect(errorMessage(undefined, '')).toBe('');
    expect(errorMessage(new Error('m'), 'fallback')).toBe('m');
  });

  it('never throws, even where String does', () => {
    const bare = Object.create(null) as unknown;
    const hostile = {
      toString(): string {
        throw new Error('no');
      },
    };
    expect(errorMessage(bare)).toBe('[object Object]');
    expect(errorMessage(hostile)).toBe('[object Object]');
  });
});

describe('rpcErrorText', () => {
  const details = 'Input exceeds the maximum length of 1048576 characters.';
  it('keeps the complete RPC data for classifiers, and its details for a readable message', () => {
    const error = {
      code: -32_603,
      message: 'Internal error',
      data: { details, codexErrorInfo: 'usageLimitExceeded' },
    };
    expect(rpcErrorText(error)).toBe(`Internal error: ${JSON.stringify(error.data)}`);
    expect(rpcErrorText(error, { detailsOnly: true })).toBe(`Internal error: ${details}`);
  });
  it('preserves ordinary error messages and does not display unrelated data', () => {
    expect(rpcErrorText(new Error('plain'), { detailsOnly: true })).toBe('plain');
    expect(rpcErrorText({ message: 'rpc', data: { status: 500 } }, { detailsOnly: true })).toBe(
      'rpc',
    );
    expect(rpcErrorText({ message: 'rpc', data: 'out of credits' })).toBe('rpc: out of credits');
    expect(rpcErrorText('thrown text')).toBe('thrown text');
    expect(rpcErrorText(null)).toBe('null');
  });
  it('does not replace the failure when its data cannot serialize', () => {
    const data: { self?: unknown } = {};
    data.self = data;
    expect(rpcErrorText({ message: 'rpc', data })).toBe('rpc: [object Object]');
  });
});
