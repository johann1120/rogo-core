import { describe, expect, it } from 'vitest';

import { commandKey } from './command-key.js';

describe('commandKey', () => {
  it('reads two spellings of one command as one key', () => {
    expect(commandKey('pnpm  run\tlint')).toBe('pnpm run lint');
    expect(commandKey(' pnpm run lint\n')).toBe(commandKey('pnpm run lint'));
  });

  it('collapses every whitespace run, line breaks and CRLF included, and trims the ends', () => {
    expect(commandKey('  a\t\tb \n\n c  ')).toBe('a b c');
    expect(commandKey('one\r\ntwo')).toBe('one two');
  });

  it('keeps the words as they are: quoting and case are the caller’s', () => {
    expect(commandKey(`bash -c "pnpm  test"`)).toBe('bash -c "pnpm test"');
    expect(commandKey('PNPM Lint')).toBe('PNPM Lint');
  });

  it('gives an empty or blank command the empty key', () => {
    expect(commandKey('')).toBe('');
    expect(commandKey(' \t\n')).toBe('');
  });
});
