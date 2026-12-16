import { describe, expect, it, vi } from 'vitest';
import { batchedPathChurn } from '../../../src/shared/infrastructure/git/GitChurnBatch.js';
import {
  type ChurnCommit,
  countChurn,
  parseChurnHistory,
} from '../../../src/shared/infrastructure/git/GitChurnHistory.js';
import type { GitExecutionRequest } from '../../../src/shared/infrastructure/git/GitExecution.js';
import { churnPathspec } from '../../../src/shared/infrastructure/git/GitPathspec.js';

const oid = (character: string) => character.repeat(40);
function frame(id: string, parents: string[], filenames: Buffer[], from?: string): Buffer {
  const parentLines = parents.map((parent) => `parent ${parent}\n`).join('');
  const fromHeader = from ? ` (from ${from})` : '';
  const payload = Buffer.from(
    `tree ${oid('f')}\n${parentLines}author a <a@b> 1 +0000\ncommitter a <a@b> 1 +0000\n\n    雪\n    commit ${oid('0')}\nlog size 99999\n\0arbitrary message\n`,
  );
  return Buffer.concat([
    Buffer.from(`commit ${id}${fromHeader}\nlog size ${payload.length}\n`),
    payload,
    ...filenames.flatMap((name) => [
      Buffer.from(`\n:100644 100644 ${oid('1')} ${oid('2')} M\0`),
      name,
      Buffer.from([0]),
    ]),
    Buffer.from([0]),
  ]);
}
const fixtureCommit = (
  id: string,
  parents: string[],
  changes: [string | null, string[]][],
): ChurnCommit => ({
  oid: id,
  parents,
  changes: new Map(
    changes.map(([parent, names]) => [parent, names.map((name) => Buffer.from(name))]),
  ),
});

describe('Git churn raw history', () => {
  it('frames arbitrary body and filename bytes without interpreting fake headers', () => {
    const filename = Buffer.from([255, 10, 34, 92, 58]);
    const parsed = parseChurnHistory(frame(oid('a'), [], [filename]));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.changes.get(null)).toEqual([filename]);
    expect(countChurn(parsed, (name) => churnPathspec('�').matches(name))).toBe(0);
  });
  it('retains original parent ordering and merges separate parent diff frames', () => {
    const id = oid('a');
    const parents = [oid('b'), oid('c'), oid('d')];
    const parsed = parseChurnHistory(
      Buffer.concat([
        frame(id, parents, [Buffer.from('one')], parents[0]),
        frame(id, parents, [Buffer.from('two')], parents[2]),
      ]),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.parents).toEqual(parents);
    expect(parsed[0]?.changes.has(parents[1] ?? '')).toBe(false);
  });
  it('follows only the first TREESAME parent and counts a root only if changed', () => {
    const commits = [
      fixtureCommit('merge', ['first', 'second', 'third'], [['third', ['a']]]),
      fixtureCommit('first', [], [[null, ['a']]]),
      fixtureCommit('second', [], [[null, ['a']]]),
      fixtureCommit('third', [], [[null, ['a']]]),
    ];
    expect(countChurn(commits, (name) => name.toString() === 'a')).toBe(1);
    expect(countChurn(commits, () => false)).toBe(0);
  });
  it('counts a merge differing from all parents and stops on omitted cutoff edges', () => {
    const commits = [
      fixtureCommit(
        'merge',
        ['first', 'omitted'],
        [
          ['first', ['a']],
          ['omitted', ['a']],
        ],
      ),
      fixtureCommit('first', [], [[null, ['a']]]),
    ];
    expect(countChurn(commits, () => true)).toBe(2);
    expect(countChurn([], () => true)).toBe(0);
  });
  it('rejects truncated payloads, raw paths, and malformed frames', () => {
    expect(() => parseChurnHistory(Buffer.from(`commit ${oid('a')}\nlog size 999\nshort`))).toThrow(
      'Truncated',
    );
    const complete = frame(oid('a'), [], [Buffer.from('file')]);
    expect(() => parseChurnHistory(complete.subarray(0, -2))).toThrow('Truncated');
    expect(() => parseChurnHistory(Buffer.from('not a header\nlog size 0\n'))).toThrow('Invalid');
  });
});

describe('Git pathspec byte matching', () => {
  const cases: [string, string, boolean][] = [
    ['dir', 'dir/a', true],
    ['dir/', 'dir/a', true],
    ['./', 'anything', true],
    ['dir/*/', 'dir/deep/a', false],
    ['dir/*.ts', 'dir/deep/a.ts', true],
    [':(glob)dir/*.ts', 'dir/deep/a.ts', false],
    [':(glob)dir/**/*.ts', 'dir/a.ts', true],
    [':(glob)dir/**/*.ts', 'dir/deep/a.ts', true],
    ['x[1].ts', 'x[1].ts', true],
    ['x[1].ts', 'x1.ts', true],
    [':(literal)x[1].ts', 'x1.ts', false],
    ['*[[:digit:]]*', 'one2', true],
    ['*[[:digit:]]*', 'one', false],
    ['*[[:space:]]*', 'line\nbreak', true],
    ['*?', 'trailing\n', true],
    [':!dir', 'other', true],
    [':!dir', 'dir/a', false],
    [':(icase)CASE/a.ts', 'case/A.TS', true],
    ['?', '雪', false],
    ['???', '雪', true],
    [':(icase,literal)[:upper:]', '[:UPPER:]', true],
    [':(icase)[:upper:]', '[:UPPER:]', true],
    [':(prefix:4,icase,exclude)dir/*.ts', 'DIR/a.ts', true],
    ['*open[', 'open[', false],
    ['*[[:bogus:]]*', 'bogus', false],
    [String.raw`*[\d]*`, 'digit', true],
    [String.raw`*[\d]*`, '123', false],
  ];
  it.each(cases)('matches %j against %j as %s', (spec, filename, expected) => {
    expect(churnPathspec(spec, {}).matches(Buffer.from(filename))).toBe(expected);
  });
  it('routes attribute conjunctions and exclusions to native Git without interpreting value states', () => {
    for (const input of [':(attr:set -unset valued=ok !missing)*', ':(exclude,attr:set)*']) {
      const spec = churnPathspec(input, {});
      expect(spec.needsAttributes).toBe(true);
      expect(() => spec.matches(Buffer.from('a'))).toThrow('native Git');
    }
  });
  it('honors literal, glob, noglob, and case environment defaults', () => {
    expect(churnPathspec('a*', { GIT_NOGLOB_PATHSPECS: '1' }).matches(Buffer.from('abc'))).toBe(
      false,
    );
    expect(
      churnPathspec(':(glob)a*', { GIT_NOGLOB_PATHSPECS: '1' }).matches(Buffer.from('abc')),
    ).toBe(true);
    expect(
      churnPathspec(':(glob)a*', { GIT_LITERAL_PATHSPECS: '1' }).matches(Buffer.from('abc')),
    ).toBe(false);
    expect(churnPathspec('A', { GIT_ICASE_PATHSPECS: '2k' }).matches(Buffer.from('a'))).toBe(true);
    expect(churnPathspec('A', { GIT_ICASE_PATHSPECS: 'true' }).matches(Buffer.from('a'))).toBe(
      true,
    );
    expect(churnPathspec('a/*', { GIT_GLOB_PATHSPECS: '1' }).matches(Buffer.from('a/b/c'))).toBe(
      false,
    );
  });
  it('rejects invalid syntax and incompatible environment modes', () => {
    for (const input of ['', ':(unknown)a', ':(glob,literal)a', ':(glob', '../outside'])
      expect(() => churnPathspec(input, {})).toThrow();
    expect(() =>
      churnPathspec('a', { GIT_GLOB_PATHSPECS: '1', GIT_NOGLOB_PATHSPECS: '1' }),
    ).toThrow();
  });
  it('bounds repeated wildcard work with memoized matching', () => {
    expect(churnPathspec(`${'a*'.repeat(30)}b`, {}).matches(Buffer.from('a'.repeat(100)))).toBe(
      false,
    );
  });
});

describe('Git churn batch ownership', () => {
  it('uses exactly one history read for each two hundred distinct inputs and preserves context', async () => {
    const execute = vi.fn((_request: GitExecutionRequest) =>
      Promise.resolve({
        stdout: Buffer.alloc(0),
        stderr: Buffer.alloc(0),
      }),
    );
    const paths = Array.from({ length: 401 }, (_, index) => `file-${index}`);
    const signal = new AbortController().signal;
    const result = await batchedPathChurn(
      { execute },
      '/bare',
      'head',
      [...paths, 'file-0'],
      new Date(0),
      { repository: '/common', signal },
    );
    expect(result).toEqual(paths.map((name) => ({ path: name, commits90d: 0 })));
    expect(execute).toHaveBeenCalledTimes(3);
    expect(
      execute.mock.calls.map(
        ([request]) => request.args.slice(request.args.indexOf('--') + 1).length,
      ),
    ).toEqual([200, 200, 1]);
    for (const [request] of execute.mock.calls)
      expect(request).toMatchObject({ repository: '/common', signal, cwd: '/bare' });
  });
  it('makes no starts for empty input, even with an invalid date', async () => {
    const execute = vi.fn();
    expect(
      await batchedPathChurn({ execute }, '/bare', 'invalid', [], new Date(Number.NaN)),
    ).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
  });
  it('uses native singleton history matching for attribute pathspecs', async () => {
    const raw = frame(oid('a'), [], [Buffer.from('file')]);
    const execute = vi.fn((_request: GitExecutionRequest) =>
      Promise.resolve({ stdout: raw, stderr: Buffer.alloc(0) }),
    );
    expect(
      await batchedPathChurn(
        { execute },
        '/bare',
        'head',
        [':(attr:selected)*', 'file'],
        new Date(0),
        { repository: '/common' },
      ),
    ).toEqual([
      { path: ':(attr:selected)*', commits90d: 1 },
      { path: 'file', commits90d: 1 },
    ]);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[0]?.[0].args.slice(-2)).toEqual(['--', ':(attr:selected)*']);
    expect(execute.mock.calls.every(([request]) => request.repository === '/common')).toBe(true);
  });
  it('uses the same explicit replacement environment for matching and execution', async () => {
    const env = { GIT_LITERAL_PATHSPECS: '1' };
    const execute = vi.fn((_request: GitExecutionRequest) =>
      Promise.resolve({
        stdout: frame(oid('a'), [], [Buffer.from('abc')]),
        stderr: Buffer.alloc(0),
      }),
    );
    expect(
      await batchedPathChurn({ execute }, '/bare', 'head', ['a*'], new Date(0), { env }),
    ).toEqual([{ path: 'a*', commits90d: 0 }]);
    expect(execute.mock.calls[0]?.[0].env).toBe(env);
  });
  it('propagates executor failures without partial counts', async () => {
    const failure = new Error('Git unavailable');
    await expect(
      batchedPathChurn(
        { execute: vi.fn().mockRejectedValue(failure) },
        '/bare',
        'head',
        ['file'],
        new Date(0),
      ),
    ).rejects.toBe(failure);
  });
});
