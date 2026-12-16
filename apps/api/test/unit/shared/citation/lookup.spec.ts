// `lookup` and `pathsToRead` (_plans/one-citation-reader-and-shared-helpers.md, 3.2): every branch
// of the lookup order (a commit's files, written, contents, removed, the listing), every `why` it
// answers, the place inside a file (section, line, test, symbol, name), what an excerpt needs, and
// what an async caller must read first — in batches of its cap. The D-rows of the plan's Inventory
// that a lookup decides are pinned here by their number. Bare test names have their own spec
// (`pathless-name.spec.ts`); the typed listing over real folders is `listing.spec.ts`.

import { describe, expect, it } from 'vitest';

import {
  parseLocator,
  structuredLocator,
} from '../../../../src/shared/core/domain/citation/locator.js';
import {
  type LookupRequest,
  lookup,
  pathsToRead,
  sourceEntryOf,
} from '../../../../src/shared/core/domain/citation/sources.js';
import type {
  CitationSources,
  Listing,
  ListingKind,
  LookupOptions,
  LookupResult,
  UnreadWhy,
} from '../../../../src/shared/core/domain/citation/types.js';

const SRC = 'export function retry() {\n  return 1;\n}\n\nexport const x = 2;\n';
const MD = '# Title\n\n## Install\n\nrun it\n\n## Usage\n\nuse it\n';
const SPEC = [
  "describe('the queue', () => {",
  "  it('stops', () => {});",
  '  // keeps it',
  "  it('keeps the order', () => {",
  '    expect(1).toBe(1);',
  '  });',
  '});',
  '',
].join('\n');
const TWELVE = Array.from({ length: 12 }, (_, index) => `line ${String(index + 1)}`).join('\n');

const PLACE: LookupOptions = { need: 'place' };
const PATH: LookupOptions = { need: 'path' };
const EXCERPT: LookupOptions = { need: 'excerpt' };
const NAME_TEST: LookupOptions = { need: 'place', evidenceKind: 'name_test' };

function listingOf(
  entries: Record<string, ListingKind>,
  unwalked: readonly string[] = [],
): Listing {
  return { entries: new Map(Object.entries(entries)), unwalked: new Set(unwalked) };
}

// Sources whose only read of `src/a.ts` gave `why`.
function unreadA(why: UnreadWhy): CitationSources {
  return { contents: new Map([['src/a.ts', { kind: 'unread', why } as const]]) };
}

function at(text: string, sources: CitationSources, options: LookupOptions = PLACE): LookupResult {
  return lookup(parseLocator(text), sources, options);
}

function request(text: string, options: LookupOptions = PLACE): LookupRequest {
  return { ...options, locator: parseLocator(text) };
}

describe('lookup — where a path is looked for', () => {
  it('a commit’s files alone: a file, a directory, a miss, and a commit not in the clone (D17)', () => {
    const commit = { commit: 'abc', files: new Set(['src/a.ts', 'src/lib/b.ts']) };
    expect(at('src/a.ts', { atCommit: commit }, PATH)).toEqual({
      found: true,
      kind: 'file',
      path: 'src/a.ts',
      via: 'commit',
    });
    expect(at('src', { atCommit: commit }, EXCERPT)).toEqual({
      found: true,
      kind: 'directory',
      path: 'src',
      via: 'commit',
      entries: ['a.ts', 'lib/'],
    });
    expect(at('src/c.ts', { atCommit: commit }, PATH)).toEqual({
      found: false,
      why: 'no_file',
      path: 'src/c.ts',
    });
    // D17: a commit that is not in the clone is not checked — never a refusal.
    expect(at('src/a.ts', { atCommit: { commit: 'abc', files: null } }, PATH)).toEqual({
      found: null,
      why: 'no_snapshot',
      path: 'src/a.ts',
    });
    // A commit's files carry no bytes: a line is not read.
    expect(at('src/a.ts:3', { atCommit: commit })).toMatchObject({ found: null, why: 'not_read' });
  });

  it('a commit’s files win over every other source', () => {
    const sources: CitationSources = {
      atCommit: { commit: 'abc', files: new Set() },
      written: [{ path: 'src/a.ts', content: SRC }],
      contents: new Map([['src/a.ts', SRC]]),
      listing: listingOf({ 'src/a.ts': 'file' }),
    };
    expect(at('src/a.ts', sources, PATH)).toMatchObject({ found: false, why: 'no_file' });
  });

  it('a written file: found with its own content, matched on the normalised path', () => {
    expect(
      at('./src//a.ts', { written: [{ path: String.raw`src\a.ts`, content: SRC }] }, PATH),
    ).toEqual({
      found: true,
      kind: 'file',
      path: 'src/a.ts',
      via: 'written',
      content: SRC,
    });
  });

  it('a written file without content takes the bytes read at its path, and is not read without them', () => {
    const written = [{ path: 'src/change.ts' }];
    expect(at('src/change.ts', { written }, PATH)).toEqual({
      found: true,
      kind: 'file',
      path: 'src/change.ts',
      via: 'written',
    });
    expect(
      at('src/change.ts:2', { written, contents: new Map([['src/change.ts', SRC]]) }),
    ).toMatchObject({ found: true, via: 'written', place: { how: 'line', line: 2 } });
    expect(at('src/change.ts#Install', { written })).toEqual({
      found: null,
      why: 'not_read',
      path: 'src/change.ts',
    });
    // The read at its path failed: that is why there are no bytes.
    expect(
      at('src/change.ts:2', { written, contents: new Map([['src/change.ts', null]]) }),
    ).toEqual({ found: null, why: 'unreadable', path: 'src/change.ts' });
  });

  it('contents: a string is a file, null a read that failed; the exact key, else a key that normalises to it', () => {
    expect(at('src/a.ts', { contents: new Map([['src/a.ts', SRC]]) }, PATH)).toEqual({
      found: true,
      kind: 'file',
      path: 'src/a.ts',
      via: 'contents',
      content: SRC,
    });
    expect(at('src/a.ts', { contents: new Map([['./src/a.ts', SRC]]) }, PATH)).toMatchObject({
      found: true,
      via: 'contents',
    });
    expect(at('src/a.ts', { contents: new Map([['src/a.ts', null]]) }, PATH)).toEqual({
      found: null,
      why: 'unreadable',
      path: 'src/a.ts',
    });
    expect(
      at('src/a.ts', { contents: new Map([['src/a.ts', { kind: 'file', content: SRC }]]) }, PATH),
    ).toMatchObject({ found: true, kind: 'file', content: SRC });
  });

  it('contents: a directory, with its entries and its total (D2c)', () => {
    const contents = new Map([
      ['src/feature', { kind: 'directory', entries: ['a.ts', 'lib/'], total: 240 } as const],
    ]);
    expect(at('src/feature/', { contents }, EXCERPT)).toEqual({
      found: true,
      kind: 'directory',
      path: 'src/feature',
      via: 'contents',
      entries: ['a.ts', 'lib/'],
      total: 240,
    });
  });

  it('contents: `absent` is the doer’s no_file; oversized, outside the tree, a cap or a failed read are not checked (D2d, D2e)', () => {
    expect(at('src/a.ts', unreadA('absent'), PATH)).toEqual({
      found: false,
      why: 'no_file',
      path: 'src/a.ts',
    });
    for (const why of ['oversized', 'outside_worktree', 'cap', 'unreadable'] as const) {
      expect(at('src/a.ts', unreadA(why), PATH)).toEqual({ found: null, why, path: 'src/a.ts' });
    }
  });

  it('removed: no_file — unless the path was read, which wins', () => {
    const removed = new Set(['./src/a.ts']);
    const listing = listingOf({ 'src/a.ts': 'file' });
    expect(at('src/a.ts', { removed, listing }, PATH)).toEqual({
      found: false,
      why: 'no_file',
      path: 'src/a.ts',
    });
    expect(
      at('src/a.ts', { removed, listing, contents: new Map([['src/a.ts', SRC]]) }, PATH),
    ).toMatchObject({ found: true, via: 'contents' });
  });

  it('listing: null or not taken is no_snapshot; the root is a directory', () => {
    expect(at('src/a.ts', { listing: null }, PATH)).toEqual({
      found: null,
      why: 'no_snapshot',
      path: 'src/a.ts',
    });
    expect(at('src/a.ts', {}, PATH)).toMatchObject({ found: null, why: 'no_snapshot' });
    expect(
      at(
        '.',
        { listing: listingOf({ src: 'directory', 'src/a.ts': 'file', 'b.md': 'file' }) },
        EXCERPT,
      ),
    ).toEqual({
      found: true,
      kind: 'directory',
      path: '',
      via: 'listing',
      entries: ['b.md', 'src/'],
    });
  });

  it('listing: a file and a directory are found (D2c); a path it does not list is no_file', () => {
    const listing = listingOf({
      src: 'directory',
      'src/feature': 'directory',
      'src/feature/a.ts': 'file',
      'src/feature/lib': 'directory',
      'src/feature/lib/b.ts': 'file',
    });
    expect(at('src/feature/a.ts', { listing }, PATH)).toEqual({
      found: true,
      kind: 'file',
      path: 'src/feature/a.ts',
      via: 'listing',
    });
    expect(at('src/feature/', { listing }, PATH)).toEqual({
      found: true,
      kind: 'directory',
      path: 'src/feature',
      via: 'listing',
    });
    expect(at('src/feature/', { listing }, EXCERPT)).toMatchObject({
      kind: 'directory',
      entries: ['a.ts', 'lib/'],
    });
    expect(at('src/nope.ts', { listing }, PATH)).toEqual({
      found: false,
      why: 'no_file',
      path: 'src/nope.ts',
    });
  });

  it('listing: a symlink is there when only the path is asked, and not read for a place (D2d)', () => {
    const listing = listingOf({
      src: 'directory',
      'src/escape.txt': 'symlink',
      'src/fifo': 'other',
    });
    expect(at('src/escape.txt', { listing }, PATH)).toMatchObject({ found: true, kind: 'file' });
    expect(at('src/escape.txt:1', { listing })).toEqual({
      found: null,
      why: 'not_read',
      path: 'src/escape.txt',
    });
    expect(at('src/fifo', { listing }, EXCERPT)).toMatchObject({ found: null, why: 'not_read' });
  });

  it('listing: a path under an unwalked directory is no_snapshot, under a symlink not_read (decision 7)', () => {
    const listing = listingOf({ node_modules: 'directory', linked: 'symlink', src: 'directory' }, [
      'node_modules',
    ]);
    expect(at('node_modules', { listing }, PATH)).toMatchObject({ found: true, kind: 'directory' });
    expect(at('node_modules/x/index.js', { listing }, PATH)).toEqual({
      found: null,
      why: 'no_snapshot',
      path: 'node_modules/x/index.js',
    });
    expect(at('linked/a.ts', { listing }, PATH)).toEqual({
      found: null,
      why: 'not_read',
      path: 'linked/a.ts',
    });
  });

  it('precedence: written, then contents, then removed, then the listing', () => {
    const listing = listingOf({ 'a.md': 'file' });
    const all: CitationSources = {
      written: [{ path: 'a.md', content: 'written\n' }],
      contents: new Map([['a.md', 'read\n']]),
      removed: new Set(['a.md']),
      listing,
    };
    expect(at('a.md', all, EXCERPT)).toMatchObject({ via: 'written', content: 'written\n' });
    expect(at('a.md', { ...all, written: [] }, EXCERPT)).toMatchObject({
      via: 'contents',
      content: 'read\n',
    });
    expect(at('a.md', { ...all, written: [], contents: new Map() }, PATH)).toMatchObject({
      found: false,
      why: 'no_file',
    });
    expect(at('a.md', { listing, removed: new Set() }, PATH)).toMatchObject({
      found: true,
      via: 'listing',
    });
  });
});

describe('lookup — a locator with no repo path', () => {
  it('a literal path outside the repo is the doer’s no_file, naming it (decision 2)', () => {
    expect(at('/etc/passwd', {}, PATH)).toEqual({
      found: false,
      why: 'no_file',
      path: null,
      outside: '/etc/passwd',
    });
    expect(at(String.raw`C:\x\a.ts:12`, {})).toMatchObject({
      found: false,
      why: 'no_file',
      outside: String.raw`C:\x\a.ts`,
    });
    expect(at('../x/a.ts', {})).toMatchObject({ why: 'no_file', outside: '../x/a.ts' });
  });

  it('a symlink that resolves outside the tree is not checked (decision 2)', () => {
    const contents = new Map([
      ['src/escape.txt', { kind: 'unread', why: 'outside_worktree' } as const],
    ]);
    expect(at('src/escape.txt:1', { contents })).toEqual({
      found: null,
      why: 'outside_worktree',
      path: 'src/escape.txt',
    });
  });

  it('a path-less `#P2.S3`, and a bare title cited as a file, are no_file (decision 8, D2f)', () => {
    expect(at('#P2.S3', {})).toEqual({ found: false, why: 'no_file', path: null });
    expect(at('stops on the third turn', { listing: listingOf({}) })).toEqual({
      found: false,
      why: 'no_file',
      path: null,
    });
  });

  it('a bare title under name_test is searched in the scope instead (D2f)', () => {
    const sources: CitationSources = {
      workFiles: new Set(['src/a.spec.ts']),
      contents: new Map([['src/a.spec.ts', "it('stops on the third turn', () => {});\n"]]),
    };
    expect(
      at('stops on the third turn', sources, { ...NAME_TEST, scope: { paths: ['src'] } }),
    ).toMatchObject({ found: true, path: 'src/a.spec.ts', place: { how: 'test', line: 1 } });
  });
});

describe('lookup — the place inside a file', () => {
  it('`need: path` asks existence only: a missing section is not looked for', () => {
    const contents = new Map([['docs/arch.md', MD]]);
    expect(at('docs/arch.md#Missing', { contents }, PATH)).toMatchObject({ found: true });
    expect(at('docs/arch.md#Missing', { contents }, PATH)).not.toHaveProperty('place');
  });

  it('a section: found with its lines; a missing one names the file’s sections (D2a)', () => {
    const contents = new Map([['docs/arch.md', MD]]);
    expect(at('docs/arch.md#Install', { contents })).toMatchObject({
      found: true,
      place: { how: 'section', section: { name: 'Install', startLine: 3, endLine: 6 } },
    });
    expect(at('docs/arch.md#Missing', { contents })).toEqual({
      found: false,
      why: 'no_section',
      path: 'docs/arch.md',
      section: 'Missing',
      sections: ['Install', 'Usage'],
    });
  });

  it('a section of a CRLF file (D2b), and a plan’s `P1.S5` (D1)', () => {
    const plan = 'phases:\n  - id: P1\n    steps:\n      - id: S5\n        title: x\n';
    const contents = new Map([
      ['docs/x.md', MD.replaceAll('\n', '\r\n')],
      ['docs/plan.yaml', plan],
    ]);
    expect(at('docs/x.md#Install', { contents })).toMatchObject({
      found: true,
      place: { how: 'section', section: { name: 'Install' } },
    });
    expect(at('docs/plan.yaml#P1.S5', { contents })).toMatchObject({
      found: true,
      place: { how: 'section', section: { name: 'P1.S5' } },
    });
  });

  it('two sections of one slug: no_section naming each with its line (decision 3)', () => {
    const contents = new Map([['docs/n.md', '## Notes\n\na\n\n## notes\n\nb\n']]);
    expect(at('docs/n.md#Notes', { contents })).toEqual({
      found: false,
      why: 'no_section',
      path: 'docs/n.md',
      section: 'Notes',
      ambiguous: [
        { name: 'Notes', line: 1 },
        { name: 'notes', line: 5 },
      ],
    });
  });

  it('a section of a directory names none; of a file whose bytes are not held, not read', () => {
    const listing = listingOf({ docs: 'directory', 'docs/arch.md': 'file' });
    expect(at('docs#Install', { listing })).toEqual({
      found: false,
      why: 'no_section',
      path: 'docs',
      section: 'Install',
      sections: [],
    });
    expect(at('docs/arch.md#Install', { listing })).toEqual({
      found: null,
      why: 'not_read',
      path: 'docs/arch.md',
    });
  });

  it('a written file with no content answers a section from the names its renderer declared', () => {
    const written = [{ path: 'docs/plan.yaml', sections: ['P1', 'P1.S5'] }];
    expect(at('docs/plan.yaml#P1.S5', { written })).toEqual({
      found: true,
      kind: 'file',
      path: 'docs/plan.yaml',
      via: 'written',
    });
    expect(at('docs/plan.yaml#S5', { written })).toEqual({
      found: false,
      why: 'no_section',
      path: 'docs/plan.yaml',
      section: 'S5',
      sections: ['P1', 'P1.S5'],
    });
  });

  it('a line: found with its end clamped; past the end by `splitLines` (D4)', () => {
    const contents = new Map([
      ['src/a.ts', SRC],
      ['src/two.txt', 'a\nb\n'],
    ]);
    expect(at('src/a.ts:2-99', { contents })).toMatchObject({
      found: true,
      place: { how: 'line', line: 2, lineEnd: 5 },
    });
    expect(at('src/two.txt:2', { contents })).toMatchObject({
      place: { how: 'line', line: 2, lineEnd: 2 },
    });
    // D4: a trailing newline ends the last line; it does not start a third.
    expect(at('src/two.txt:3', { contents })).toEqual({
      found: false,
      why: 'line_past_end',
      path: 'src/two.txt',
      line: 3,
      lineCount: 2,
    });
    expect(at('src/two.txt:0', { contents })).toMatchObject({ why: 'line_past_end', line: 0 });
  });

  it('a line of a directory is past its end; of a file not read, not read', () => {
    const listing = listingOf({ src: 'directory', 'src/a.ts': 'file' });
    expect(at('src:1', { listing })).toEqual({
      found: false,
      why: 'line_past_end',
      path: 'src',
      line: 1,
      lineCount: 0,
    });
    expect(at('src/a.ts:1', { listing })).toEqual({
      found: null,
      why: 'not_read',
      path: 'src/a.ts',
    });
  });

  it('`:L12` and `#L12` are line 12 (D19)', () => {
    const contents = new Map([['src/a.ts', TWELVE]]);
    for (const text of ['src/a.ts:L12', 'src/a.ts#L12']) {
      expect(at(text, { contents })).toMatchObject({
        found: true,
        place: { how: 'line', line: 12, lineEnd: 12 },
      });
    }
    expect(at('src/a.ts:L13', { contents })).toMatchObject({ why: 'line_past_end', lineCount: 12 });
  });

  it('a structured symbol: placed at its declaration, or the doer’s name_not_found', () => {
    const contents = new Map([['src/a.ts', SRC]]);
    expect(
      lookup(structuredLocator({ path: 'src/a.ts', symbol: 'retry' }), { contents }, PLACE),
    ).toMatchObject({
      found: true,
      place: { how: 'symbol', line: 1, declaration: { startLine: 1, endLine: 3 } },
    });
    expect(
      lookup(structuredLocator({ path: 'src/a.ts', symbol: 'nowhere' }), { contents }, PLACE),
    ).toEqual({
      found: false,
      why: 'name_not_found',
      path: 'src/a.ts',
      symbol: 'nowhere',
    });
    expect(
      lookup(
        structuredLocator({ path: 'src/a.ts', symbol: 'retry' }),
        { listing: listingOf({ 'src/a.ts': 'file' }) },
        PLACE,
      ),
    ).toMatchObject({ found: null, why: 'not_read' });
  });

  it('a name after a dash, for a kind that names no test, is a hint: placed when found, never a miss (D5)', () => {
    const contents = new Map([['src/a.ts', SRC]]);
    const cite: LookupOptions = { need: 'place', evidenceKind: 'cite_file' };
    expect(at('src/a.ts — retry', { contents }, cite)).toMatchObject({
      found: true,
      place: { how: 'name', line: 1 },
    });
    const missed = at('src/a.ts — the handler', { contents }, cite);
    expect(missed).toMatchObject({ found: true, path: 'src/a.ts' });
    expect(missed).not.toHaveProperty('place');
  });

  it('a named test in its file: found at its declaration, the separator and the name spelled any way (D2g, D2h)', () => {
    const contents = new Map([['src/a.spec.ts', SPEC]]);
    for (const text of [
      'src/a.spec.ts — stops',
      'src/a.spec.ts—stops',
      'src/a.spec.ts — "stops"',
      'src/a.spec.ts — the queue > stops',
    ]) {
      expect(at(text, { contents }, NAME_TEST)).toMatchObject({
        found: true,
        path: 'src/a.spec.ts',
        place: { how: 'test', line: 2, declaration: { startLine: 2, endLine: 2 } },
      });
    }
    // The declaration carries its leading comment; the line is the `it` itself.
    expect(at('src/a.spec.ts — keeps the order', { contents }, NAME_TEST)).toMatchObject({
      place: { how: 'test', line: 4, declaration: { startLine: 3, endLine: 6 } },
    });
  });

  it('a named test that is not there: the doer’s once the code exists, not written before', () => {
    const contents = new Map([['src/a.spec.ts', SPEC]]);
    expect(at('src/a.spec.ts — waits', { contents }, { ...NAME_TEST, codeExists: true })).toEqual({
      found: false,
      why: 'name_not_found',
      path: 'src/a.spec.ts',
      name: 'waits',
      searched: ['src/a.spec.ts'],
      titles: ['stops', 'keeps the order'],
    });
    expect(at('src/a.spec.ts — waits', { contents }, NAME_TEST)).toEqual({
      found: null,
      why: 'test_not_written',
      path: 'src/a.spec.ts',
    });
  });

  it('a named test: a generated name or a file with generated titles is not checked; unread bytes are not read', () => {
    const generated = new Map([['src/a.spec.ts', "it.each([1])('adds %i', () => {});\n"]]);
    const options = { ...NAME_TEST, codeExists: true };
    expect(at('src/a.spec.ts — adds %i', { contents: generated }, options)).toMatchObject({
      found: null,
      why: 'title_generated',
    });
    expect(at('src/a.spec.ts — adds one', { contents: generated }, options)).toMatchObject({
      found: null,
      why: 'title_generated',
    });
    const listing = listingOf({ src: 'directory', 'src/a.spec.ts': 'file' });
    expect(at('src/a.spec.ts — stops', { listing }, options)).toEqual({
      found: null,
      why: 'not_read',
      path: 'src/a.spec.ts',
    });
  });

  it('a named test’s file that is not there: not written before the code exists, the doer’s after', () => {
    const contents = new Map([['src/b.spec.ts', { kind: 'unread', why: 'absent' } as const]]);
    expect(at('src/b.spec.ts — stops', { contents }, NAME_TEST)).toEqual({
      found: null,
      why: 'test_not_written',
      path: 'src/b.spec.ts',
    });
    expect(at('src/b.spec.ts — stops', { contents }, { ...NAME_TEST, codeExists: true })).toEqual({
      found: false,
      why: 'no_file',
      path: 'src/b.spec.ts',
    });
    const listing = listingOf({ src: 'directory' });
    expect(at('src/b.spec.ts — stops', { listing }, NAME_TEST)).toMatchObject({
      found: null,
      why: 'test_not_written',
    });
  });

  // 7.1: the title reader reads JS/TS only. A Python, Go or Ruby test file that is there is not
  // checked — for a place, an excerpt, before or after the code — and one that is not there is
  // still `no_file`; a file that is no test file reads as declaring none.
  it.each([
    ['tests/test_orders.py', 'def test_rejects_empty():\n    pass\n', 'test_rejects_empty'],
    ['pkg/orders_test.go', 'func TestRejectsEmpty(t *testing.T) {}\n', 'TestRejectsEmpty'],
    ['spec/orders_spec.rb', "it 'rejects empty' do\nend\n", 'rejects empty'],
  ])('a named test in %s: no_title_reader', (path, source, name) => {
    const contents = new Map([[path, source]]);
    for (const options of [
      NAME_TEST,
      { ...NAME_TEST, codeExists: true },
      { ...EXCERPT, evidenceKind: 'name_test', codeExists: true } as const,
    ]) {
      expect(at(`${path} — ${name}`, { contents }, options)).toEqual({
        found: null,
        why: 'no_title_reader',
        path,
      });
      expect(at(`${path} — no such test`, { contents }, options)).toMatchObject({
        found: null,
        why: 'no_title_reader',
      });
    }
    // Known only to the listing: still not checked, for the same reason.
    const listing = listingOf({ [path.split('/')[0] ?? '']: 'directory', [path]: 'file' });
    expect(at(`${path} — ${name}`, { listing }, { ...NAME_TEST, codeExists: true })).toEqual({
      found: null,
      why: 'no_title_reader',
      path,
    });
    // Not there: the doer's, as for any test file.
    const absent = new Map([[path, { kind: 'unread', why: 'absent' } as const]]);
    expect(
      at(`${path} — ${name}`, { contents: absent }, { ...NAME_TEST, codeExists: true }),
    ).toEqual({ found: false, why: 'no_file', path });
  });

  it('a named test in a file that is no test file and has no title reader declares none', () => {
    const contents = new Map([['app/orders.py', 'def place():\n    pass\n']]);
    expect(
      at('app/orders.py — test_place', { contents }, { ...NAME_TEST, codeExists: true }),
    ).toMatchObject({ found: false, why: 'name_not_found', path: 'app/orders.py', titles: [] });
  });

  it('an excerpt needs the bytes or the entries: a listed file is not read, a listed directory has its children', () => {
    const listing = listingOf({ src: 'directory', 'src/a.ts': 'file', 'src/empty': 'directory' });
    expect(at('src/a.ts', { listing }, EXCERPT)).toEqual({
      found: null,
      why: 'not_read',
      path: 'src/a.ts',
    });
    expect(at('src/a.ts', { listing }, PLACE)).toMatchObject({ found: true });
    expect(at('src/empty/', { listing }, EXCERPT)).toMatchObject({
      found: true,
      kind: 'directory',
      entries: [],
    });
    expect(at('src/a.ts', { contents: new Map([['src/a.ts', SRC]]) }, EXCERPT)).toMatchObject({
      found: true,
      content: SRC,
    });
  });

  it('evidence `none` with a stray locator: nothing is read, so the lookup says not read (D2i)', () => {
    const listing = listingOf({ src: 'directory', 'src/a.ts': 'file' });
    const none: LookupOptions = { need: 'excerpt', evidenceKind: 'none' };
    expect(pathsToRead([request('src/a.ts:3', none)], { listing }, { cap: 50 })).toEqual([]);
    expect(at('src/a.ts:3', { listing }, none)).toEqual({
      found: null,
      why: 'not_read',
      path: 'src/a.ts',
    });
  });
});

describe('pathsToRead — what an async caller reads first', () => {
  const listing = listingOf(
    {
      docs: 'directory',
      'docs/arch.md': 'file',
      src: 'directory',
      'src/a.ts': 'file',
      'src/link.ts': 'symlink',
      node_modules: 'directory',
    },
    ['node_modules'],
  );

  it('bytes: a section, a line, a quote, a symbol, a test name, an excerpt — of a file on disk too (D2a)', () => {
    expect(
      pathsToRead(
        [
          request('docs/arch.md#Missing'),
          request('src/a.ts:3'),
          request('src/b.ts:3 — const x = 1', { need: 'place', evidenceKind: 'quote_line' }),
          request('src/c.spec.ts — stops', NAME_TEST),
          request('src/d.ts', EXCERPT),
        ],
        { listing },
        { cap: 50 },
      ),
    ).toEqual([['docs/arch.md', 'src/a.ts', 'src/b.ts', 'src/c.spec.ts', 'src/d.ts']]);
    expect(
      pathsToRead(
        [{ need: 'place', locator: structuredLocator({ path: 'src/a.ts', symbol: 'retry' }) }],
        { listing },
        { cap: 50 },
      ),
    ).toEqual([['src/a.ts']]);
  });

  it('existence: what the listing does not have, a symlink, under an unwalked directory, removed, or no listing at all', () => {
    expect(
      pathsToRead(
        [
          request('src/a.ts'),
          request('src/link.ts'),
          request('src/new.ts'),
          request('node_modules/x/index.js'),
          request('docs', PATH),
        ],
        { listing },
        { cap: 50 },
      ),
    ).toEqual([['src/link.ts', 'src/new.ts', 'node_modules/x/index.js']]);
    expect(
      pathsToRead(
        [request('src/a.ts', PATH)],
        { listing, removed: new Set(['src/a.ts']) },
        { cap: 50 },
      ),
    ).toEqual([['src/a.ts']]);
    expect(pathsToRead([request('src/a.ts', PATH)], { listing: null }, { cap: 50 })).toEqual([
      ['src/a.ts'],
    ]);
    expect(pathsToRead([request('src/a.ts', PATH)], {}, { cap: 50 })).toEqual([['src/a.ts']]);
  });

  it('a created file the listing taken before the run cannot know is read, bare or with a line (D6)', () => {
    const before = listingOf({ src: 'directory' });
    const requests = [request('src/helper.ts'), request('src/helper.ts:5')];
    expect(pathsToRead(requests, { listing: before }, { cap: 50 })).toEqual([['src/helper.ts']]);
    const contents = new Map([['src/helper.ts', 'a\nb\nc\nd\ne\n']]);
    expect(at('src/helper.ts', { listing: before, contents })).toMatchObject({ found: true });
    expect(at('src/helper.ts:5', { listing: before, contents })).toMatchObject({
      found: true,
      place: { how: 'line', line: 5 },
    });
  });

  it('nothing: what is held, written with content, a section a written file declares, a listed directory, the root, a path outside, a commit', () => {
    expect(
      pathsToRead(
        [
          request('src/held.ts:3'),
          request('src/w.ts:3'),
          request('docs/plan.yaml#P1.S5'),
          request('docs:3'),
          request('docs', EXCERPT),
          request('.', EXCERPT),
          request('/etc/passwd'),
          request('#P2.S3'),
          request('src/a.ts', PATH),
        ],
        {
          listing,
          contents: new Map([['./src/held.ts', null]]),
          written: [
            { path: 'src/w.ts', content: SRC },
            { path: 'docs/plan.yaml', sections: ['P1.S5'] },
          ],
        },
        { cap: 50 },
      ),
    ).toEqual([]);
    expect(
      pathsToRead(
        [request('src/x.ts:3')],
        { atCommit: { commit: 'abc', files: null } },
        { cap: 50 },
      ),
    ).toEqual([]);
  });

  it('a written file with no content is read for a line, not for its declared section', () => {
    const written = [{ path: 'src/change.ts' }, { path: 'docs/plan.yaml', sections: ['P1'] }];
    expect(
      pathsToRead(
        [request('src/change.ts'), request('src/change.ts:4'), request('docs/plan.yaml#P1')],
        { written, listing },
        { cap: 50 },
      ),
    ).toEqual([['src/change.ts']]);
  });

  it('each path once, in request order, normalised', () => {
    expect(
      pathsToRead(
        [
          request('src/b.ts:1'),
          request('./src/a.ts:2'),
          request(String.raw`src\b.ts:9`),
          request('src/a.ts#X'),
        ],
        {},
        { cap: 50 },
      ),
    ).toEqual([['src/b.ts', 'src/a.ts']]);
  });

  it('cut into batches of the cap, so past the cap is a later batch, never unreadable (D2e, decision 6)', () => {
    const requests = Array.from({ length: 120 }, (_, index) =>
      request(`src/f${String(index).padStart(3, '0')}.ts:1`),
    );
    const batches = pathsToRead(requests, { listing }, { cap: 50 });
    expect(batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
    expect(batches.flat()).toEqual(requests.map((one) => one.locator.path));
    expect(pathsToRead(requests.slice(0, 3), {}, { cap: 0 })).toEqual([
      ['src/f000.ts'],
      ['src/f001.ts'],
      ['src/f002.ts'],
    ]);
    // A caller that cannot read more holds the rest as `cap`: not checked.
    const capped = new Map([['src/f119.ts', { kind: 'unread', why: 'cap' } as const]]);
    expect(at('src/f119.ts:1', { contents: capped })).toEqual({
      found: null,
      why: 'cap',
      path: 'src/f119.ts',
    });
  });
});

describe('sourceEntryOf — a worktree read as the reader holds it', () => {
  it('a file, a directory with its entries, and each reason a read gives', () => {
    expect(sourceEntryOf({ content: 'x\n' })).toEqual({ kind: 'file', content: 'x\n' });
    expect(sourceEntryOf({ content: '' })).toEqual({ kind: 'file', content: '' });
    expect(
      sourceEntryOf({ content: null, notChecked: 'not_a_file', entries: ['a.ts', 'lib/'] }),
    ).toEqual({
      kind: 'directory',
      entries: ['a.ts', 'lib/'],
    });
    expect(
      sourceEntryOf({ content: null, notChecked: 'not_a_file', entries: ['a'], total: 300 }),
    ).toEqual({ kind: 'directory', entries: ['a'], total: 300 });
    const reasons: [string | undefined, string][] = [
      ['absent', 'absent'],
      ['oversized', 'oversized'],
      ['outside_worktree', 'outside_worktree'],
      ['unreadable', 'unreadable'],
      ['over_file_cap', 'cap'],
      ['not_a_file', 'unreadable'],
      [undefined, 'unreadable'],
    ];
    for (const [notChecked, why] of reasons) {
      expect(
        sourceEntryOf({ content: null, ...(notChecked !== undefined && { notChecked }) }),
      ).toEqual({
        kind: 'unread',
        why,
      });
    }
  });
});
