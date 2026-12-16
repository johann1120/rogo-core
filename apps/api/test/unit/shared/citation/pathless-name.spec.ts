// A test name with no path (_plans/one-citation-reader-and-shared-helpers.md, 3.1–3.2, D2f): the
// `name_test` evidence `stops on the third turn` is looked for in the test files under the
// answering document's `paths`, in the work's files — and the gate and the judge now ask the same
// `lookup` for it. Pinned: the scope decides between identical titles, a missing listing and an
// unread file are not checked, a generated title is not checked, and a test that is not there is
// the doer's only once the work's code exists.

import { describe, expect, it } from 'vitest';

import { parseLocator } from '../../../../src/shared/core/domain/citation/locator.js';
import { lookup, pathsToRead } from '../../../../src/shared/core/domain/citation/sources.js';
import type {
  CitationSources,
  DocumentScope,
  Listing,
  LookupOptions,
  LookupResult,
  SourceEntry,
} from '../../../../src/shared/core/domain/citation/types.js';

const FEATURE = 'src/feature/queue.spec.ts';
const OTHER = 'src/other/queue.spec.ts';
const SPEC_OF = (...titles: string[]): string =>
  titles.map((title) => `it(${JSON.stringify(title)}, () => {});\n`).join('');

const SCOPE: DocumentScope = { paths: ['src/feature'] };
const ALL_FILES = new Set([FEATURE, OTHER, 'src/feature/queue.ts', 'README.md']);

function search(
  text: string,
  sources: CitationSources,
  options: Partial<LookupOptions> = {},
): LookupResult {
  return lookup(parseLocator(text), sources, {
    need: 'place',
    evidenceKind: 'name_test',
    scope: SCOPE,
    ...options,
  });
}

function listingOf(paths: readonly string[]): Listing {
  const entries = new Map<string, 'file' | 'directory'>();
  for (const file of paths) {
    const segments = file.split('/');
    for (let length = 1; length < segments.length; length += 1) {
      entries.set(segments.slice(0, length).join('/'), 'directory');
    }
    entries.set(file, 'file');
  }
  return { entries, unwalked: new Set() };
}

describe('a test name with no path — the scope decides', () => {
  it('an identical title inside and outside the scope: the one inside is found', () => {
    const contents = new Map([
      [FEATURE, SPEC_OF('keeps the order', 'stops on the third turn')],
      [OTHER, SPEC_OF('stops on the third turn')],
    ]);
    expect(search('stops on the third turn', { workFiles: ALL_FILES, contents })).toMatchObject({
      found: true,
      kind: 'file',
      path: FEATURE,
      via: 'contents',
      place: { how: 'test', line: 2 },
    });
    expect(
      search(
        'stops on the third turn',
        { workFiles: ALL_FILES, contents },
        { scope: { paths: ['src/other'] } },
      ),
    ).toMatchObject({ found: true, path: OTHER, place: { line: 1 } });
  });

  it('a title declared only outside the scope is not there: only the scope’s files are searched', () => {
    const contents = new Map([
      [FEATURE, SPEC_OF('keeps the order')],
      [OTHER, SPEC_OF('stops on the third turn')],
    ]);
    expect(
      search('stops on the third turn', { workFiles: ALL_FILES, contents }, { codeExists: true }),
    ).toEqual({
      found: false,
      why: 'name_not_found',
      path: null,
      name: 'stops on the third turn',
      searched: [FEATURE],
      titles: ['keeps the order'],
    });
  });

  it('`excludePaths` takes files out of the scope', () => {
    const contents = new Map([[FEATURE, SPEC_OF('stops')]]);
    expect(
      search(
        'stops',
        { workFiles: ALL_FILES, contents },
        {
          scope: { paths: ['src'], excludePaths: ['src/feature'] },
        },
      ),
    ).toEqual({ found: null, why: 'not_read', path: null });
  });

  it('no scope, a repo-wide scope, or no test file under it: no_test_files', () => {
    const sources = { workFiles: ALL_FILES };
    const noScope = lookup(parseLocator('stops'), sources, {
      need: 'place',
      evidenceKind: 'name_test',
    });
    expect(noScope).toEqual({ found: null, why: 'no_test_files', path: null });
    expect(search('stops', sources, { scope: { paths: [] } })).toMatchObject({
      why: 'no_test_files',
    });
    expect(search('stops', sources, { scope: { paths: ['docs'] } })).toMatchObject({
      why: 'no_test_files',
    });
  });

  it('a suite path, `outer > title`, and a quoted or code-spanned name', () => {
    const contents = new Map([
      [FEATURE, "describe('the queue', () => {\n  it('stops', () => {});\n});\n"],
    ]);
    for (const text of ['the queue > stops', '"stops"', '`stops`', 'stops']) {
      expect(search(text, { workFiles: ALL_FILES, contents })).toMatchObject({
        found: true,
        path: FEATURE,
        place: { how: 'test', line: 2, declaration: { startLine: 2, endLine: 2 } },
      });
    }
  });

  it('a bare token is read whole as a test name — dash and all', () => {
    const contents = new Map([[FEATURE, SPEC_OF('works', 'rejects — when sent twice')]]);
    expect(search('works', { workFiles: ALL_FILES, contents })).toMatchObject({ found: true });
    expect(search('rejects — when sent twice', { workFiles: ALL_FILES, contents })).toMatchObject({
      found: true,
      place: { line: 2 },
    });
    // The same text cited as a file is a path, not a name.
    expect(
      lookup(parseLocator('works'), { listing: listingOf([...ALL_FILES]) }, { need: 'path' }),
    ).toEqual({ found: false, why: 'no_file', path: 'works' });
  });
});

describe('a test name with no path — what cannot be told', () => {
  it('a missing listing: no work files and no listing, or work files that could not be taken', () => {
    expect(search('stops', {})).toEqual({ found: null, why: 'no_snapshot', path: null });
    expect(search('stops', { listing: null })).toEqual({
      found: null,
      why: 'no_snapshot',
      path: null,
    });
    expect(search('stops', { workFiles: null, listing: listingOf([FEATURE]) })).toEqual({
      found: null,
      why: 'no_snapshot',
      path: null,
    });
  });

  it('without the work’s files, the listing’s files are searched, with the written added and the removed taken out', () => {
    const written = [{ path: 'src/feature/new.spec.ts', content: SPEC_OF('stops') }];
    expect(search('stops', { listing: listingOf(['README.md']), written })).toMatchObject({
      found: true,
      path: 'src/feature/new.spec.ts',
      via: 'written',
    });
    const contents = new Map([[FEATURE, SPEC_OF('stops')]]);
    expect(
      search('stops', { listing: listingOf([FEATURE]), contents, removed: new Set([FEATURE]) }),
    ).toMatchObject({ found: null, why: 'no_test_files' });
  });

  it('an unread file is not checked, by the reason it was not read — unless another file declares it', () => {
    const sources = (entry: string | null | { kind: 'unread'; why: 'cap' | 'oversized' }) => ({
      workFiles: new Set([FEATURE, 'src/feature/z.spec.ts']),
      contents: new Map<string, string | null | { kind: 'unread'; why: 'cap' | 'oversized' }>([
        [FEATURE, entry],
        ['src/feature/z.spec.ts', SPEC_OF('keeps the order')],
      ]),
    });
    const options = { codeExists: true };
    expect(search('stops', sources(null), options)).toEqual({
      found: null,
      why: 'unreadable',
      path: null,
    });
    expect(search('stops', sources({ kind: 'unread', why: 'cap' }), options)).toMatchObject({
      found: null,
      why: 'cap',
    });
    expect(search('stops', sources({ kind: 'unread', why: 'oversized' }), options)).toMatchObject({
      why: 'oversized',
    });
    expect(search('keeps the order', sources(null), options)).toMatchObject({
      found: true,
      path: 'src/feature/z.spec.ts',
    });
    // Not read at all.
    expect(search('stops', { workFiles: new Set([FEATURE]) }, options)).toEqual({
      found: null,
      why: 'not_read',
      path: null,
    });
  });

  it('a file that reads absent is not there: it declares nothing', () => {
    const contents = new Map<string, SourceEntry | string>([
      [FEATURE, { kind: 'unread', why: 'absent' }],
      ['src/feature/z.spec.ts', SPEC_OF('keeps the order')],
    ]);
    const workFiles = new Set([FEATURE, 'src/feature/z.spec.ts']);
    expect(search('stops', { workFiles, contents }, { codeExists: true })).toMatchObject({
      found: false,
      why: 'name_not_found',
      titles: ['keeps the order'],
    });
  });

  it('generated: a parameterised name, or a searched file with a title the code cannot read — unless a title matches', () => {
    const contents = new Map([
      [FEATURE, "it.each([1, 2])('adds %i', () => {});\nit('stops', () => {});\n"],
    ]);
    const sources = { workFiles: ALL_FILES, contents };
    expect(search('adds %i', sources)).toEqual({ found: null, why: 'title_generated', path: null });
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a title with a literal `${n}`, as a model writes one
    expect(search('adds ${n}', sources)).toMatchObject({ why: 'title_generated' });
    expect(search('adds one', sources, { codeExists: true })).toEqual({
      found: null,
      why: 'title_generated',
      path: null,
    });
    expect(search('stops', sources)).toMatchObject({ found: true, place: { line: 2 } });
  });

  it('codeExists: a test that is not there is not written yet before the code exists, the doer’s after', () => {
    const contents = new Map([[FEATURE, SPEC_OF('keeps the order')]]);
    const sources = { workFiles: ALL_FILES, contents };
    expect(search('stops', sources)).toEqual({ found: null, why: 'test_not_written', path: null });
    expect(search('stops', sources, { codeExists: false })).toMatchObject({
      why: 'test_not_written',
    });
    expect(search('stops', sources, { codeExists: true })).toMatchObject({
      found: false,
      why: 'name_not_found',
      name: 'stops',
    });
  });
});

// 7.1: a Python, Go or Ruby test file is a test file, searched like any other, but the title
// reader reads JS/TS only: a name no JS/TS test declares is not checked while one of them is in
// scope, and their bytes are never asked for.
describe('a test name with no path — a test file with no title reader', () => {
  const PYTHON = 'src/feature/test_queue.py';
  const GO = 'src/feature/queue_test.go';
  const RUBY = 'src/feature/queue_spec.rb';
  const contents = new Map([
    [FEATURE, SPEC_OF('keeps the order')],
    [PYTHON, 'def test_stops():\n    pass\n'],
    [GO, 'func TestStops(t *testing.T) {}\n'],
    [RUBY, "it 'stops' do\nend\n"],
  ]);
  const options = { codeExists: true };

  it.each([PYTHON, GO, RUBY])('only %s in scope: no_title_reader', (file) => {
    expect(search('test_stops', { workFiles: new Set([file]), contents }, options)).toEqual({
      found: null,
      why: 'no_title_reader',
      path: null,
    });
  });

  it('beside a JS/TS test: a name it declares is found, any other is not checked', () => {
    const workFiles = new Set([FEATURE, PYTHON, GO, RUBY]);
    expect(search('keeps the order', { workFiles, contents }, options)).toMatchObject({
      found: true,
      path: FEATURE,
    });
    expect(search('stops', { workFiles, contents }, options)).toEqual({
      found: null,
      why: 'no_title_reader',
      path: null,
    });
    // Before the code exists the same answer: no reader decides before "not written yet".
    expect(search('stops', { workFiles, contents })).toMatchObject({ why: 'no_title_reader' });
  });

  it('a generated title in a JS/TS test still wins; JS/TS tests alone are refused as before', () => {
    const generated = new Map([[FEATURE, "it.each([1])('adds %i', () => {});\n"]]);
    expect(
      search('stops', { workFiles: new Set([FEATURE, PYTHON]), contents: generated }, options),
    ).toMatchObject({ found: null, why: 'title_generated' });
    expect(search('stops', { workFiles: new Set([FEATURE]), contents }, options)).toMatchObject({
      found: false,
      why: 'name_not_found',
      searched: [FEATURE],
    });
  });

  it('their bytes are not read first', () => {
    const request = {
      need: 'place',
      evidenceKind: 'name_test',
      scope: SCOPE,
      locator: parseLocator('stops'),
    } as const;
    expect(
      pathsToRead([request], { workFiles: new Set([FEATURE, PYTHON, GO, RUBY]) }, { cap: 50 }),
    ).toEqual([[FEATURE]]);
  });
});

describe('a test name with no path — what to read first', () => {
  it('the test files under the scope, in path order; nothing for a generated name or without a scope', () => {
    const workFiles = new Set([
      'src/feature/b.spec.ts',
      'src/feature/a.test.ts',
      OTHER,
      'src/feature/x.ts',
    ]);
    const requests = [
      { need: 'place', evidenceKind: 'name_test', scope: SCOPE, locator: parseLocator('stops') },
      { need: 'place', evidenceKind: 'name_test', scope: SCOPE, locator: parseLocator('adds %s') },
      { need: 'place', evidenceKind: 'name_test', locator: parseLocator('works') },
    ] as const;
    expect(pathsToRead(requests, { workFiles }, { cap: 1 })).toEqual([
      ['src/feature/a.test.ts'],
      ['src/feature/b.spec.ts'],
    ]);
    expect(pathsToRead(requests, { workFiles: null }, { cap: 50 })).toEqual([]);
  });
});
