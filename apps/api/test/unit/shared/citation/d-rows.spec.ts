// The Inventory's disagreements, D1–D20 (_plans/one-citation-reader-and-shared-helpers.md, 3.6),
// each one input with one answer: what `parseLocator` reads it as, what `lookup` answers over a
// hand-built `CitationSources`, and — where the judge's side read the place — the excerpt
// `excerptOf` cuts. Two readers once answered each of these differently; this is the one answer the reader gives
// every caller once Phase 4 moves them onto it. The answers follow the design's §2.3 table and the
// main session's §10 decisions, which close this spec.
//
// The sources are the D tree, held in
// memory: the files on disk as a worktree read gives them (`DISK`: the listing and the bytes), the
// listing alone (`LISTED`: what a gate holds before it reads), and the documents a design or plan
// submit renders (`written`).

import { describe, expect, it } from 'vitest';

import { OBLIGATION_EXCERPT_MAX_CHARS } from '../../../../src/governance/core/obligation-ledger/excerpt-bound.js';
import {
  type CitationSources,
  excerptOf,
  type Found,
  type LookupOptions,
  type LookupRequest,
  type LookupResult,
  lookup,
  parseLocator,
  pathsToRead,
  type SourceEntry,
  sourceEntryOf,
  structuredLocator,
  type WrittenFile,
} from '../../../../src/shared/core/domain/citation/index.js';
import { listingOf } from '../../../_helpers/citation-fixtures.js';

// ── the tree ─────────────────────────────────────────────────────────────────

const TREE: Readonly<Record<string, string>> = {
  'README.md': '# Readme\n\n## Install\n\nRun it.\n',
  'src/a.ts': [
    '// The request handler.',
    'export function handle(input: string): string {',
    '  // the handler trims its input',
    '  return input.trim();',
    '}',
    '',
  ].join('\n'),
  'src/a.test.ts': [
    "import { describe, it } from 'vitest';",
    '',
    "describe('outer', () => {",
    "  it('the title', () => {});",
    '});',
    '',
  ].join('\n'),
  'src/feature/index.ts': 'export const feature = 1;\n',
  'src/acp.ts': [
    '// AcpSession#close is the shutdown path; harness.run.error is logged on failure.',
    'export class AcpSession {',
    '  open(): void {}',
    '  close(): void {}',
    '}',
    '',
    'export function run(log: { error(fields: object, message: string): void }): void {',
    "  log.error({}, 'harness.run.error');",
    '}',
    '',
  ].join('\n'),
  'src/comment-only.ts':
    '// Emits harness.run.error when the run fails.\nexport function run(): void {}\n',
  'src/helper.ts': 'export function one(): number {\n  return 1;\n}\n\n// five\n',
  'docs/arch.md': '# Architecture\n\n## Layers\n\nThree layers.\n',
  'docs/x.md': '# X\r\n\r\n## Install\r\n\r\nRun it.\r\n',
  'docs/ru.md': '# Документ\n\n## Сроки\n\nДва дня.\n\n## Риски\n\nНет.\n',
  'lines.txt': 'a\nb\n',
};

// Paths a worktree read refuses, as `readWorktreeFiles` reports them: a file over the read cap,
// and a link out of the tree.
const BIG = 'big.txt';
const LINK = 'src/link.ts';

// 51 one-line files (D2e: more distinct cited files than one read takes).
const MANY = Array.from(
  { length: 51 },
  (_, index) => `many/f${String(index + 1).padStart(2, '0')}.txt`,
);

const LISTING = listingOf([...Object.keys(TREE), BIG, ...MANY], { [LINK]: 'symlink' });

const CONTENTS: ReadonlyMap<string, SourceEntry> = new Map<string, SourceEntry>([
  ...Object.entries(TREE).map(([path, content]) => [path, sourceEntryOf({ content })] as const),
  ...MANY.map((path) => [path, sourceEntryOf({ content: 'one\n' })] as const),
  [BIG, sourceEntryOf({ content: null, notChecked: 'oversized' })],
  [LINK, sourceEntryOf({ content: null, notChecked: 'outside_worktree' })],
]);

// The worktree as a gate holds it once it has read: the listing and the bytes.
const DISK: CitationSources = { listing: LISTING, contents: CONTENTS };
// The listing alone: a gate before it reads, or a caller that only asks whether a path is there.
const LISTED: CitationSources = { listing: LISTING };

// ── the documents a submit renders ───────────────────────────────────────────

const D_DOCS = '_rogo/change-requests/CR-9-d-rows';
const PLAN_PATH = `${D_DOCS}/plan.yaml`;
const DESIGN_PATH = `${D_DOCS}/design/design.md`;

// A plan file of two phases, the first of five steps (D1's `P1.S5`); the second repeats `S1`, so a
// bare step id would name two steps.
const PLAN_YAML = [
  'version: 1',
  'cr: CR-9',
  'phases:',
  '  - id: P1',
  '    title: The first phase',
  '    steps:',
  '      - id: S1',
  '        title: Step one',
  '      - id: S2',
  '        title: Step two',
  '      - id: S3',
  '        title: Step three',
  '      - id: S4',
  '        title: Step four',
  '      - id: S5',
  '        title: Step five',
  '  - id: P2',
  '    title: The second phase',
  '    steps:',
  '      - id: S1',
  '        title: Step one of P2',
  '',
].join('\n');

// A design document: its `#` title (D3), a `###` section (D13), a heading inside a `~~~` fence
// (D14), and a section long enough that line 40 is in it (D20).
const DESIGN_MD = [
  '# Design — CR-9',
  '',
  '## Context',
  '',
  'The context.',
  '',
  '## Approach',
  '',
  'The approach.',
  '',
  '### Side effects',
  '',
  'One write, keyed by the CR id.',
  '',
  '### Install',
  '',
  'Run it.',
  '',
  '~~~md',
  '## Not a heading',
  '~~~',
  '',
  '## Components',
  '',
  ...Array.from({ length: 30 }, (_, index) => `- C${String(index + 1)}`),
  '',
].join('\n');

const WRITTEN: readonly WrittenFile[] = [
  { path: PLAN_PATH, content: PLAN_YAML },
  { path: DESIGN_PATH, content: DESIGN_MD },
];

// ── lookups ──────────────────────────────────────────────────────────────────

const PATH: LookupOptions = { need: 'path' };
const PLACE: LookupOptions = { need: 'place', evidenceKind: 'cite_file' };
const EXCERPT: LookupOptions = { need: 'excerpt', evidenceKind: 'cite_file' };
// A named test, where the work's code exists (the developer), searched under `src`.
const NAME_TEST: LookupOptions = {
  need: 'excerpt',
  evidenceKind: 'name_test',
  scope: { paths: ['src'] },
  codeExists: true,
};

function at(text: string, sources: CitationSources, options: LookupOptions): LookupResult {
  return lookup(parseLocator(text), sources, options);
}

function request(text: string, options: LookupOptions): LookupRequest {
  return { ...options, locator: parseLocator(text) };
}

// The excerpt of a found lookup, within the judge's bound; fails the spec when not found.
function excerpt(result: LookupResult): string | null {
  expect(result.found).toBe(true);
  return excerptOf(result as Found, OBLIGATION_EXCERPT_MAX_CHARS);
}

// ── D1–D20 ───────────────────────────────────────────────────────────────────

describe('the Inventory’s D-rows — one input, one answer', () => {
  it('D1: plan.yaml#P1.S5 is the step, read from the plan file’s own YAML', () => {
    const locator = `${PLAN_PATH}#P1.S5`;
    expect(parseLocator(locator)).toEqual({ raw: locator, path: PLAN_PATH, section: 'P1.S5' });
    const found = at(locator, { written: WRITTEN }, EXCERPT);
    expect(found).toMatchObject({
      found: true,
      kind: 'file',
      path: PLAN_PATH,
      via: 'written',
      place: { how: 'section', section: { name: 'P1.S5', startLine: 15, endLine: 16 } },
    });
    expect(excerpt(found)).toBe('      - id: S5\n        title: Step five');
    // Decision 4: a bare step id is no section — it would name a step of either phase.
    expect(at(`${PLAN_PATH}#S5`, { written: WRITTEN }, PLACE)).toEqual({
      found: false,
      why: 'no_section',
      path: PLAN_PATH,
      section: 'S5',
      sections: ['P1', 'P1.S1', 'P1.S2', 'P1.S3', 'P1.S4', 'P1.S5', 'P2', 'P2.S1'],
    });
    // A plan its renderer could not write: the ids it declares, `P1.S5` among them, no bare `S5`.
    const declared: WrittenFile = {
      path: PLAN_PATH,
      sections: ['P1', 'P1.S1', 'P1.S2', 'P1.S3', 'P1.S4', 'P1.S5', 'P2', 'P2.S1'],
    };
    expect(at(locator, { written: [declared] }, PLACE)).toEqual({
      found: true,
      kind: 'file',
      path: PLAN_PATH,
      via: 'written',
    });
    expect(at(`${PLAN_PATH}#S5`, { written: [declared] }, PLACE)).toMatchObject({
      found: false,
      why: 'no_section',
      section: 'S5',
    });
  });

  it('D2a: a section of a file on disk is read, and a missing one is the doer’s no_section', () => {
    const locator = 'docs/arch.md#Missing';
    expect(parseLocator(locator)).toEqual({
      raw: locator,
      path: 'docs/arch.md',
      section: 'Missing',
    });
    // Before the read: the bytes are what a section needs, so the gate reads them.
    expect(pathsToRead([request(locator, PLACE)], LISTED, { cap: 50 })).toEqual([['docs/arch.md']]);
    expect(at(locator, LISTED, PLACE)).toEqual({
      found: null,
      why: 'not_read',
      path: 'docs/arch.md',
    });
    expect(at(locator, DISK, PLACE)).toEqual({
      found: false,
      why: 'no_section',
      path: 'docs/arch.md',
      section: 'Missing',
      sections: ['Layers'],
    });
  });

  it('D2b: a CRLF file’s heading is a section, its excerpt free of carriage returns', () => {
    const found = at('docs/x.md#Install', DISK, EXCERPT);
    expect(found).toMatchObject({
      found: true,
      path: 'docs/x.md',
      via: 'contents',
      place: { how: 'section', section: { name: 'Install', startLine: 3, endLine: 5 } },
    });
    expect(excerpt(found)).toBe('## Install\n\nRun it.');
  });

  it('D2c, D9: a directory is found, its excerpt its entries — off the listing or a read', () => {
    expect(parseLocator('src/feature/')).toEqual({ raw: 'src/feature/', path: 'src/feature' });
    const listed = at('src/feature/', LISTED, EXCERPT);
    expect(listed).toEqual({
      found: true,
      kind: 'directory',
      path: 'src/feature',
      via: 'listing',
      entries: ['index.ts'],
    });
    expect(excerpt(listed)).toBe('index.ts');
    // The worktree read of a directory (`not_a_file` with its entries).
    const read = new Map([
      [
        'src/feature',
        sourceEntryOf({ content: null, notChecked: 'not_a_file', entries: ['index.ts'] }),
      ],
    ]);
    expect(at('src/feature/', { contents: read }, EXCERPT)).toEqual({
      found: true,
      kind: 'directory',
      path: 'src/feature',
      via: 'contents',
      entries: ['index.ts'],
    });
  });

  it('D2d: an oversized file and a link out of the tree are not checked — never the doer’s', () => {
    expect(at(BIG, DISK, EXCERPT)).toEqual({ found: null, why: 'oversized', path: BIG });
    expect(at(`${LINK}:1`, DISK, EXCERPT)).toEqual({
      found: null,
      why: 'outside_worktree',
      path: LINK,
    });
    // Off the listing alone, a link is there for a path asked about, and not read for more.
    expect(at(LINK, LISTED, PATH)).toEqual({
      found: true,
      kind: 'file',
      path: LINK,
      via: 'listing',
    });
    expect(at(`${LINK}:1`, LISTED, PLACE)).toEqual({ found: null, why: 'not_read', path: LINK });
  });

  it('D2e: 51 cited files are read in batches of the cap — the 51st is read, and judged', () => {
    const cited = MANY.map((path, index) => (index === 50 ? `${path}:5` : `${path}:1`));
    const batches = pathsToRead(
      cited.map((locator) => request(locator, PLACE)),
      LISTED,
      { cap: 50 },
    );
    expect(batches.map((batch) => batch.length)).toEqual([50, 1]);
    expect(batches[1]).toEqual(['many/f51.txt']);
    expect(at(cited[50] ?? '', DISK, PLACE)).toEqual({
      found: false,
      why: 'line_past_end',
      path: 'many/f51.txt',
      line: 5,
      lineCount: 1,
    });
  });

  it('D2f: a bare test title is searched in the test files under the scope', () => {
    expect(parseLocator('the title')).toEqual({
      raw: 'the title',
      path: null,
      name: 'the title',
    });
    const found = at('the title', DISK, NAME_TEST);
    expect(found).toMatchObject({
      found: true,
      kind: 'file',
      path: 'src/a.test.ts',
      via: 'contents',
      place: { how: 'test', line: 4 },
    });
    expect(excerpt(found)).toContain("it('the title'");
  });

  it('D2g: path—name with no spaces names the test in that file', () => {
    expect(parseLocator('src/a.test.ts—the title')).toEqual({
      raw: 'src/a.test.ts—the title',
      path: 'src/a.test.ts',
      name: 'the title',
    });
    const found = at('src/a.test.ts—the title', DISK, NAME_TEST);
    expect(found).toMatchObject({
      found: true,
      path: 'src/a.test.ts',
      place: { how: 'test', line: 4 },
    });
    expect(excerpt(found)).toContain("it('the title'");
  });

  it('D2h: a quoted name and an `outer > title` name are the same test', () => {
    expect(parseLocator('src/a.test.ts — "the title"')).toMatchObject({
      path: 'src/a.test.ts',
      name: 'the title',
    });
    expect(parseLocator('src/a.test.ts — outer > the title')).toMatchObject({
      path: 'src/a.test.ts',
      name: 'outer > the title',
    });
    for (const locator of ['src/a.test.ts — "the title"', 'src/a.test.ts — outer > the title']) {
      const found = at(locator, DISK, NAME_TEST);
      expect(found, locator).toMatchObject({
        found: true,
        path: 'src/a.test.ts',
        place: { how: 'test', line: 4 },
      });
      expect(excerpt(found), locator).toContain("it('the title'");
    }
  });

  it('D2i: a stray locator on evidence `none` is never read', () => {
    expect(
      pathsToRead(
        [{ locator: parseLocator('docs/missing.md'), need: 'excerpt', evidenceKind: 'none' }],
        LISTED,
        { cap: 50 },
      ),
    ).toEqual([]);
  });

  it('D3: the `#` title is not a section — the reader refuses it, as the gate does', () => {
    const locator = `${DESIGN_PATH}#Design — CR-9`;
    expect(parseLocator(locator)).toEqual({
      raw: locator,
      path: DESIGN_PATH,
      section: 'Design — CR-9',
    });
    expect(at(locator, { written: WRITTEN }, EXCERPT)).toEqual({
      found: false,
      why: 'no_section',
      path: DESIGN_PATH,
      section: 'Design — CR-9',
      sections: [
        'Context',
        'Approach',
        'Approach > Side effects',
        'Approach > Install',
        'Components',
      ],
    });
  });

  it('D4: line 3 of a two-line file ending in a newline is past its end', () => {
    expect(at('lines.txt:3', DISK, EXCERPT)).toEqual({
      found: false,
      why: 'line_past_end',
      path: 'lines.txt',
      line: 3,
      lineCount: 2,
    });
    expect(excerpt(at('lines.txt:2', DISK, EXCERPT))).toBe('a\nb');
  });

  it('D5: a cite_file with a name after its path cites the path; the name is a hint', () => {
    const locator = 'src/a.ts — the handler';
    expect(parseLocator(locator)).toEqual({ raw: locator, path: 'src/a.ts', name: 'the handler' });
    // Only in comments, so no place: the file is cited whole, never refused for the name.
    const found = at(locator, DISK, EXCERPT);
    expect(found).toEqual({
      found: true,
      kind: 'file',
      path: 'src/a.ts',
      via: 'contents',
      content: TREE['src/a.ts'],
    });
    expect(excerpt(found)).toBe(TREE['src/a.ts']?.trimEnd());
  });

  it('D6: a created file the listing predates is read, bare or with a line, and found', () => {
    const before: CitationSources = {
      listing: listingOf(
        [...LISTING.entries].flatMap(([path, kind]) =>
          kind === 'file' && path !== 'src/helper.ts' ? [path] : [],
        ),
      ),
    };
    const requests = [request('src/helper.ts', PLACE), request('src/helper.ts:5', PLACE)];
    expect(pathsToRead(requests, before, { cap: 50 })).toEqual([['src/helper.ts']]);
    const read: CitationSources = {
      ...before,
      contents: new Map([['src/helper.ts', TREE['src/helper.ts'] ?? '']]),
    };
    expect(at('src/helper.ts', read, PLACE)).toMatchObject({
      found: true,
      kind: 'file',
      path: 'src/helper.ts',
      via: 'contents',
    });
    expect(at('src/helper.ts:5', read, PLACE)).toMatchObject({
      found: true,
      path: 'src/helper.ts',
      place: { how: 'line', line: 5, lineEnd: 5 },
    });
  });

  it('D7: a backslash path is the repo path, bare or with a line', () => {
    expect(parseLocator(String.raw`src\a.ts`)).toMatchObject({ path: 'src/a.ts' });
    expect(parseLocator(String.raw`src\a.ts:3`)).toMatchObject({ path: 'src/a.ts', line: 3 });
    expect(at(String.raw`src\a.ts`, DISK, PLACE)).toMatchObject({ found: true, path: 'src/a.ts' });
    expect(at(String.raw`src\a.ts:3`, DISK, PLACE)).toMatchObject({
      found: true,
      path: 'src/a.ts',
      place: { how: 'line', line: 3, lineEnd: 3 },
    });
  });

  it('D8–D11: the intake’s forms resolve to the repo path the ledger reads', () => {
    const file = { found: true, kind: 'file', path: 'src/a.ts', via: 'listing' };
    expect(at('src//a.ts', LISTED, PATH)).toEqual(file);
    expect(at(' src/a.ts', LISTED, PATH)).toEqual(file);
    expect(at('src/', LISTED, PATH)).toEqual({
      found: true,
      kind: 'directory',
      path: 'src',
      via: 'listing',
    });
    expect(parseLocator('README.md#Install')).toMatchObject({
      path: 'README.md',
      section: 'Install',
    });
    expect(at('README.md#Install', LISTED, PATH)).toEqual({
      found: true,
      kind: 'file',
      path: 'README.md',
      via: 'listing',
    });
    expect(at('README.md#Install', DISK, PLACE)).toMatchObject({
      found: true,
      path: 'README.md',
      place: { how: 'section', section: { name: 'Install' } },
    });
  });

  it('D12: a Cyrillic heading is matched by its own slug, not any non-Latin heading', () => {
    const found = at('docs/ru.md#Риски', DISK, EXCERPT);
    expect(found).toMatchObject({
      found: true,
      place: { how: 'section', section: { name: 'Риски', startLine: 7, endLine: 9 } },
    });
    expect(excerpt(found)).toBe('## Риски\n\nНет.');
    expect(at('docs/ru.md#Бюджет', DISK, PLACE)).toEqual({
      found: false,
      why: 'no_section',
      path: 'docs/ru.md',
      section: 'Бюджет',
      sections: ['Сроки', 'Риски'],
    });
  });

  it('D13: a `###` heading is a section', () => {
    const found = at(`${DESIGN_PATH}#Install`, { written: WRITTEN }, EXCERPT);
    expect(found).toMatchObject({
      found: true,
      place: {
        how: 'section',
        section: { name: 'Install', qualified: 'Approach > Install', level: 3, startLine: 15 },
      },
    });
    expect(excerpt(found)?.startsWith('### Install\n\nRun it.')).toBe(true);
  });

  it('D14: a heading inside a `~~~` fence is not a section', () => {
    expect(at(`${DESIGN_PATH}#Not a heading`, { written: WRITTEN }, PLACE)).toMatchObject({
      found: false,
      why: 'no_section',
      section: 'Not a heading',
    });
  });

  it('D15: a symbol is found by declaration or in code, never in a comment alone', () => {
    const symbol = (path: string, name: string): LookupResult =>
      lookup(structuredLocator({ path, symbol: name }), DISK, PLACE);
    expect(symbol('src/acp.ts', 'AcpSession#close')).toMatchObject({
      found: true,
      path: 'src/acp.ts',
      place: { how: 'symbol', line: 4 },
    });
    expect(symbol('src/acp.ts', 'harness.run.error')).toMatchObject({
      found: true,
      place: { how: 'symbol', line: 8 },
    });
    expect(symbol('src/comment-only.ts', 'harness.run.error')).toEqual({
      found: false,
      why: 'name_not_found',
      path: 'src/comment-only.ts',
      symbol: 'harness.run.error',
    });
    // As text: a bare `Class#member` reads as a path and a section; after a path's dash it is
    // the judge's name — a hint that places the excerpt, never a refusal.
    expect(parseLocator('AcpSession#close')).toEqual({
      raw: 'AcpSession#close',
      path: 'AcpSession',
      section: 'close',
      bare: true,
    });
    expect(at('src/acp.ts — AcpSession#close', DISK, EXCERPT)).toMatchObject({
      found: true,
      place: { how: 'name', line: 4 },
    });
    const commentOnly = at('src/comment-only.ts — harness.run.error', DISK, EXCERPT);
    expect(commentOnly).toMatchObject({ found: true, path: 'src/comment-only.ts' });
    expect(commentOnly).not.toHaveProperty('place');
  });

  it('D16: a design citation’s line is range-checked', () => {
    expect(lookup(structuredLocator({ path: 'src/a.ts', line: 999 }), DISK, PLACE)).toEqual({
      found: false,
      why: 'line_past_end',
      path: 'src/a.ts',
      line: 999,
      lineCount: 5,
    });
    expect(lookup(structuredLocator({ path: 'src/a.ts', line: 4 }), DISK, PLACE)).toMatchObject({
      found: true,
      place: { how: 'line', line: 4, lineEnd: 4 },
    });
  });

  it('D17: a lookup with nothing to look in is not checked — never a refusal', () => {
    expect(at('src/a.ts:1', { listing: null }, PLACE)).toEqual({
      found: null,
      why: 'no_snapshot',
      path: 'src/a.ts',
    });
    expect(at('src/a.ts', { atCommit: { commit: 'abc1234', files: null } }, PATH)).toEqual({
      found: null,
      why: 'no_snapshot',
      path: 'src/a.ts',
    });
    expect(
      at('src/a.ts', { atCommit: { commit: 'abc1234', files: new Set(['src/a.ts']) } }, PATH),
    ).toEqual({ found: true, kind: 'file', path: 'src/a.ts', via: 'commit' });
  });

  it('D18: every spelling of one path is one path to the stale and the reviewer checks', () => {
    for (const locator of [String.raw`src\a.ts`, './src/a.ts', 'src/a.ts/']) {
      expect(at(locator, LISTED, PATH), locator).toEqual({
        found: true,
        kind: 'file',
        path: 'src/a.ts',
        via: 'listing',
      });
    }
  });

  it('D19: path:L12 and path#L12 are both line 12', () => {
    for (const locator of ['src/a.ts:L12', 'src/a.ts#L12']) {
      expect(parseLocator(locator), locator).toEqual({ raw: locator, path: 'src/a.ts', line: 12 });
      expect(at(locator, DISK, PLACE), locator).toEqual({
        found: false,
        why: 'line_past_end',
        path: 'src/a.ts',
        line: 12,
        lineCount: 5,
      });
    }
    for (const locator of ['src/a.ts:L2', 'src/a.ts#L2']) {
      expect(at(locator, DISK, PLACE), locator).toMatchObject({
        found: true,
        place: { how: 'line', line: 2, lineEnd: 2 },
      });
    }
  });

  it('D20: a line of the design the submit writes is a place in the work', () => {
    const locator = `${DESIGN_PATH}:40`;
    expect(parseLocator(locator)).toEqual({ raw: locator, path: DESIGN_PATH, line: 40 });
    const found = at(locator, { written: WRITTEN }, EXCERPT);
    expect(found).toMatchObject({
      found: true,
      path: DESIGN_PATH,
      via: 'written',
      place: { how: 'line', line: 40, lineEnd: 40 },
    });
    expect(excerpt(found)).toContain('- C16');
  });
});

// ── the main session's decisions (design §10) ─────────────────────────────────

describe('the §10 decisions, one input each', () => {
  it('2: a literal absolute, drive or `..` path is the doer’s no_file, naming it', () => {
    expect(at('/etc/passwd', DISK, PATH)).toEqual({
      found: false,
      why: 'no_file',
      path: null,
      outside: '/etc/passwd',
    });
    expect(parseLocator(String.raw`C:\x\a.ts:12`)).toEqual({
      raw: String.raw`C:\x\a.ts:12`,
      path: null,
      outside: String.raw`C:\x\a.ts`,
      line: 12,
    });
    expect(at(String.raw`C:\x\a.ts:12`, DISK, PLACE)).toEqual({
      found: false,
      why: 'no_file',
      path: null,
      outside: String.raw`C:\x\a.ts`,
    });
    expect(at('../x.ts', DISK, PATH)).toMatchObject({
      found: false,
      why: 'no_file',
      outside: '../x.ts',
    });
  });

  it('3: a name two sections share is refused, each candidate named with its line', () => {
    const notes = '# Doc\n\n## First\n\n### Notes\n\none\n\n## Second\n\n### Notes\n\ntwo\n';
    const sources: CitationSources = { written: [{ path: 'docs/notes.md', content: notes }] };
    expect(at('docs/notes.md#Notes', sources, PLACE)).toEqual({
      found: false,
      why: 'no_section',
      path: 'docs/notes.md',
      section: 'Notes',
      ambiguous: [
        { name: 'Notes', line: 5 },
        { name: 'Notes', line: 11 },
      ],
    });
    expect(at('docs/notes.md#Second > Notes', sources, PLACE)).toMatchObject({
      found: true,
      place: { how: 'section', section: { qualified: 'Second > Notes', startLine: 11 } },
    });
  });

  it('7: a path under a directory the walk skipped is not checked, not the doer’s', () => {
    const skipped: CitationSources = {
      listing: listingOf(['src/a.ts'], { node_modules: 'directory' }, ['node_modules']),
    };
    expect(at('node_modules/x/index.js', skipped, PATH)).toEqual({
      found: null,
      why: 'no_snapshot',
      path: 'node_modules/x/index.js',
    });
  });

  it('8: `#P2.S3` with no path names no file', () => {
    expect(parseLocator('#P2.S3')).toEqual({ raw: '#P2.S3', path: null, section: 'P2.S3' });
    expect(at('#P2.S3', { written: WRITTEN }, PLACE)).toEqual({
      found: false,
      why: 'no_file',
      path: null,
    });
  });
});
