// The one locator grammar (_plans/one-citation-reader-and-shared-helpers.md, 3.1): every D-row
// input of the design's table (§2.3) gives one locator, the precedence rules (§2.2) hold, and the
// ambiguous forms (§2.4, §10) parse as decided — a bare token is `bare`, a dash's text is a name,
// the whole `#` fragment is the section, a literal outside path is kept as `outside`, a path-less
// `#P2.S3` has no path, a whole locator in backticks is unwrapped.

import { describe, expect, it } from 'vitest';

import {
  parseLocator,
  structuredLocator,
  unwrap,
} from '../../../../src/shared/core/domain/citation/locator.js';

const DOCS = '_rogo/change-requests/CR-12-x';

// What a locator holds besides `raw`.
function parsed(text: string): Record<string, unknown> {
  const { raw, ...rest } = parseLocator(text);
  expect(raw).toBe(text);
  return rest;
}

describe('parseLocator — the D-rows (design §2.3)', () => {
  it.each([
    [
      'D1 a YAML id path',
      `${DOCS}/plan.yaml#P1.S5`,
      { path: `${DOCS}/plan.yaml`, section: 'P1.S5' },
    ],
    ['D2a a section on disk', 'docs/arch.md#Missing', { path: 'docs/arch.md', section: 'Missing' }],
    ['D2b a CRLF file section', 'docs/x.md#Install', { path: 'docs/x.md', section: 'Install' }],
    ['D2c / D9 a directory', 'src/feature/', { path: 'src/feature' }],
    ['D2d a big file', 'assets/big.bin', { path: 'assets/big.bin' }],
    [
      'D2f a bare test title',
      'stops on the third turn',
      { path: null, name: 'stops on the third turn' },
    ],
    [
      'D2g an em dash with no spaces',
      'src/a.spec.ts—stops',
      { path: 'src/a.spec.ts', name: 'stops' },
    ],
    ['D2h a quoted name', 'src/a.spec.ts — "stops"', { path: 'src/a.spec.ts', name: 'stops' }],
    [
      'D2h a suite chain',
      'src/a.spec.ts — outer > stops',
      { path: 'src/a.spec.ts', name: 'outer > stops' },
    ],
    ['D3 an H1 title', 'design.md#Design', { path: 'design.md', section: 'Design' }],
    ['D4 a line', 'src/a.ts:3', { path: 'src/a.ts', line: 3 }],
    ['D5 a name after a path', 'src/a.ts — the handler', { path: 'src/a.ts', name: 'the handler' }],
    ['D6 a created file', 'src/helper.ts', { path: 'src/helper.ts' }],
    ['D6 a created file’s line', 'src/helper.ts:5', { path: 'src/helper.ts', line: 5 }],
    ['D7 backslashes', String.raw`src\a.ts`, { path: 'src/a.ts' }],
    ['D7 backslashes and a line', String.raw`src\a.ts:3`, { path: 'src/a.ts', line: 3 }],
    ['D8 a doubled slash', 'src//a.ts', { path: 'src/a.ts' }],
    [
      'D10 a top-level file section',
      'README.md#Install',
      { path: 'README.md', section: 'Install' },
    ],
    ['D11 a leading space', ' src/a.ts', { path: 'src/a.ts' }],
    ['D12 a non-Latin section', 'docs/x.md#Риски', { path: 'docs/x.md', section: 'Риски' }],
    ['D15 as text', 'AcpSession#close', { path: 'AcpSession', section: 'close', bare: true }],
    ['D19 :L12', 'src/a.ts:L12', { path: 'src/a.ts', line: 12 }],
    ['D19 #L12', 'src/a.ts#L12', { path: 'src/a.ts', line: 12 }],
    ['D20 a design line', 'docs/design/design.md:40', { path: 'docs/design/design.md', line: 40 }],
    [
      'row 23 a quote line',
      'src/a.ts:12 — const x = 1',
      { path: 'src/a.ts', line: 12, name: 'const x = 1', quote: 'const x = 1' },
    ],
    [
      'row 24 a drive path',
      String.raw`C:\x\a.ts:12`,
      { path: null, outside: String.raw`C:\x\a.ts`, line: 12 },
    ],
    ['row 25 an absolute path', '/etc/passwd', { path: null, outside: '/etc/passwd' }],
    ['row 27 a path-less section', '#P2.S3', { path: null, section: 'P2.S3' }],
    ['row 28 an en-dash range', 'src/a.ts:12–20', { path: 'src/a.ts', line: 12, lineEnd: 20 }],
  ])('%s: %s', (_label, text, expected) => {
    expect(parsed(text)).toEqual(expected);
  });

  it('D15 structured: a symbol is set only by a structured locator', () => {
    expect(
      structuredLocator({ path: 'src/acp/AcpSession.ts', symbol: 'AcpSession#close' }),
    ).toEqual({
      raw: 'src/acp/AcpSession.ts',
      path: 'src/acp/AcpSession.ts',
      symbol: 'AcpSession#close',
    });
    expect(parseLocator('src/acp/AcpSession.ts — AcpSession#close')).not.toHaveProperty('symbol');
  });

  it('D16 structured: a line', () => {
    expect(structuredLocator({ path: './src/a.ts', line: 40 })).toEqual({
      raw: './src/a.ts:40',
      path: 'src/a.ts',
      line: 40,
    });
  });

  it('a structured path that is not a repo path is outside, with its line', () => {
    expect(structuredLocator({ path: '../x/a.ts', line: 3 })).toEqual({
      raw: '../x/a.ts:3',
      path: null,
      outside: '../x/a.ts',
      line: 3,
    });
  });
});

describe('parseLocator — the other forms', () => {
  it.each([
    ['a bare path', 'src/a.ts', { path: 'src/a.ts' }],
    ['a range', 'src/a.ts:12-20', { path: 'src/a.ts', line: 12, lineEnd: 20 }],
    ['a line and column', 'src/a.ts:12:4', { path: 'src/a.ts', line: 12 }],
    ['a #L range', 'src/a.ts#L12-L20', { path: 'src/a.ts', line: 12, lineEnd: 20 }],
    ['a reversed range keeps the line alone', 'src/a.ts:20-12', { path: 'src/a.ts', line: 20 }],
    ['a hyphen separator', 'src/a.spec.ts - stops', { path: 'src/a.spec.ts', name: 'stops' }],
    [
      'a double hyphen separator',
      'src/a.spec.ts -- stops',
      { path: 'src/a.spec.ts', name: 'stops' },
    ],
    ['an en dash with spaces', 'src/a.spec.ts – stops', { path: 'src/a.spec.ts', name: 'stops' }],
    [
      'a quote with ellipses and wrapping quotes',
      'src/a.ts:12 — "…const x = 1..."',
      { path: 'src/a.ts', line: 12, name: '…const x = 1...', quote: 'const x = 1' },
    ],
    [
      'a quote after a hyphen separator',
      'src/a.ts:12 - return sent;',
      { path: 'src/a.ts', line: 12, name: 'return sent;', quote: 'return sent;' },
    ],
    [
      'words after a line without a dash are ignored',
      'src/a.ts:12 the send',
      { path: 'src/a.ts', line: 12 },
    ],
    [
      'a #L line with a quote',
      'src/a.ts#L12 — x',
      { path: 'src/a.ts', line: 12, name: 'x', quote: 'x' },
    ],
    ['a path-less line', ':12', { path: null, line: 12 }],
    ['a dot-relative path', './src/a.ts', { path: 'src/a.ts' }],
    ['a parent-relative path is outside', '../a.ts:3', { path: null, outside: '../a.ts', line: 3 }],
    [
      'a UNC path is outside',
      String.raw`\\host\share\a.ts`,
      { path: null, outside: String.raw`\\host\share\a.ts` },
    ],
    ['an empty text names nothing', '', { path: null }],
    ['a bare top-level file', 'LICENSE', { path: 'LICENSE', bare: true }],
    ['a bare word', 'works', { path: 'works', bare: true }],
    ['a top-level file with an extension is not bare', 'README.md', { path: 'README.md' }],
    [
      'a spaced title with a hyphen stays whole',
      'handles a - b',
      { path: null, name: 'handles a - b' },
    ],
    [
      'a title with a hash stays whole',
      'keeps issue #12 closed',
      { path: null, name: 'keeps issue #12 closed' },
    ],
    [
      'a wrapped bare title is unwrapped',
      '“stops on the third turn”',
      { path: null, name: 'stops on the third turn' },
    ],
    ['a whole locator in backticks', '`src/a.ts:12`', { path: 'src/a.ts', line: 12 }],
    ['a whole bare title in backticks', '`stops`', { path: 'stops', bare: true }],
    [
      'a spaced path before a dash in its name',
      'docs/Phase 1 - Setup.md',
      { path: 'docs/Phase 1 - Setup.md' },
    ],
    [
      'a spaced path with a section',
      'docs/Phase 1 - Setup.md#Install',
      { path: 'docs/Phase 1 - Setup.md', section: 'Install' },
    ],
  ])('%s: %s', (_label, text, expected) => {
    expect(parsed(text)).toEqual(expected);
  });
});

describe('parseLocator — precedence (design §2.2)', () => {
  it('a `:` is a line only when digits run to the end, to whitespace or to a dash', () => {
    expect(parsed('a:b.ts')).toEqual({ path: 'a:b.ts' });
    expect(parsed('C:12')).toEqual({ path: 'C', line: 12, bare: true });
    expect(parsed('src/a.ts:12x')).toEqual({ path: 'src/a.ts:12x' });
    expect(parsed('src/a.ts:12—x')).toEqual({ path: 'src/a.ts', line: 12, name: 'x', quote: 'x' });
  });

  it('`#L12` beats a section named "L12"; `#L10n` is a section', () => {
    expect(parsed('docs/x.md#L12')).toEqual({ path: 'docs/x.md', line: 12 });
    expect(parsed('docs/x.md#L10n')).toEqual({ path: 'docs/x.md', section: 'L10n' });
  });

  it('everything after `#` is the section, dashes included', () => {
    expect(parsed('docs/x.md#Approach — why')).toEqual({
      path: 'docs/x.md',
      section: 'Approach — why',
    });
    expect(parsed('docs/x.md#Phase 1 - Setup')).toEqual({
      path: 'docs/x.md',
      section: 'Phase 1 - Setup',
    });
    expect(parsed('docs/x.md#Outer > Inner')).toEqual({
      path: 'docs/x.md',
      section: 'Outer > Inner',
    });
    expect(parsed('docs/x.md#')).toEqual({ path: 'docs/x.md' });
  });

  it('an em or en dash separates without spaces; a hyphen only with whitespace on both sides', () => {
    expect(parsed('src/a.spec.ts–stops')).toEqual({ path: 'src/a.spec.ts', name: 'stops' });
    expect(parsed('src/a-b.spec.ts')).toEqual({ path: 'src/a-b.spec.ts' });
    expect(parsed('src/a.spec.ts -stops')).toEqual({ path: null, name: 'src/a.spec.ts -stops' });
  });

  it('`:12–20` with no spaces is a range; `:12 – 20` is line 12 with the quote "20"', () => {
    expect(parsed('src/a.ts:12–20')).toEqual({ path: 'src/a.ts', line: 12, lineEnd: 20 });
    expect(parsed('src/a.ts:12 – 20')).toEqual({
      path: 'src/a.ts',
      line: 12,
      name: '20',
      quote: '20',
    });
  });

  it('in `path — x # y` the `#` is in the name: the separator comes first', () => {
    expect(parsed('src/a.spec.ts — keeps issue #12 closed')).toEqual({
      path: 'src/a.spec.ts',
      name: 'keeps issue #12 closed',
    });
  });
});

describe('parseLocator — the ambiguities as decided (design §2.4, §10)', () => {
  it('1. a bare token is a path marked bare; a lookup decides whether it is a test name', () => {
    expect(parsed('design')).toEqual({ path: 'design', bare: true });
    expect(parsed('P2')).toEqual({ path: 'P2', bare: true });
    expect(parsed('AcpSession#close')).toEqual({
      path: 'AcpSession',
      section: 'close',
      bare: true,
    });
  });

  it('2. the text after a dash is a name for every kind (a hint unless a test is wanted)', () => {
    expect(parsed('src/a.ts — retry')).toEqual({ path: 'src/a.ts', name: 'retry' });
  });

  it('1+2. a one-word head before a dash is a bare path; `unwrap(raw)` is the whole test name', () => {
    const locator = parseLocator('rejects — when sent twice');
    expect(locator).toEqual({
      raw: 'rejects — when sent twice',
      path: 'rejects',
      bare: true,
      name: 'when sent twice',
    });
    expect(unwrap(locator.raw)).toBe('rejects — when sent twice');
  });

  it('3. a note after a section is part of the section', () => {
    expect(parsed('docs/d.md#Approach -- note')).toEqual({
      path: 'docs/d.md',
      section: 'Approach -- note',
    });
  });

  it('4. a spaced head is a path only with a `/` and an extension', () => {
    expect(parsed('docs/My Notes.md')).toEqual({ path: 'docs/My Notes.md' });
    expect(parsed('docs/My Notes')).toEqual({ path: null, name: 'docs/My Notes' });
    expect(parsed('My Notes.md')).toEqual({ path: null, name: 'My Notes.md' });
  });

  it('5. a literal outside path keeps its text as `outside`, with its line and section', () => {
    expect(parsed('/etc/x.md#Install')).toEqual({
      path: null,
      outside: '/etc/x.md',
      section: 'Install',
    });
    expect(parsed('C:/x/a.ts:3')).toEqual({ path: null, outside: 'C:/x/a.ts', line: 3 });
    expect(parsed('src/../../a.ts')).toEqual({ path: null, outside: 'src/../../a.ts' });
    expect(parsed('/etc/passwd — the root entry')).toEqual({ path: null, outside: '/etc/passwd' });
  });

  it('6. `lineEnd` is kept as written (the excerpt clamps it), only when not before `line`', () => {
    expect(parsed('src/a.ts:12-9999')).toEqual({ path: 'src/a.ts', line: 12, lineEnd: 9999 });
    expect(parsed('src/a.ts:12-12')).toEqual({ path: 'src/a.ts', line: 12, lineEnd: 12 });
  });

  it('7. `#P2.S3` with no path has no path', () => {
    expect(parsed('#P2.S3')).toEqual({ path: null, section: 'P2.S3' });
  });

  it('8. a whole locator in backticks is unwrapped', () => {
    expect(parsed('` docs/x.md#Install `')).toEqual({ path: 'docs/x.md', section: 'Install' });
  });

  it.each([
    ['before a dash', '`src/a.ts` — x', { path: 'src/a.ts', name: 'x' }],
    ['before a hyphen separator', '`src/a.ts` - x', { path: 'src/a.ts', name: 'x' }],
    ['before a line', '`src/a.ts`:12', { path: 'src/a.ts', line: 12 }],
    [
      'before a line and a quote',
      '`src/a.ts`:12 — x',
      { path: 'src/a.ts', line: 12, name: 'x', quote: 'x' },
    ],
    ['before a section', '`docs/x.md`#Install', { path: 'docs/x.md', section: 'Install' }],
    ['before a spaced section', '`docs/x.md` #Install', { path: 'docs/x.md', section: 'Install' }],
    [
      'a spaced path in backticks',
      '`docs/Phase 1 - Setup.md`#Install',
      { path: 'docs/Phase 1 - Setup.md', section: 'Install' },
    ],
    ['a bare test file and a title', '`a.spec.ts`—stops', { path: 'a.spec.ts', name: 'stops' }],
  ])('8. a path in backticks of its own is unwrapped, %s: %s', (_label, text, expected) => {
    expect(parsed(text)).toEqual(expected);
  });

  it('8. a title that only opens with code is read as before', () => {
    expect(parsed('`send` retries twice')).toEqual({ path: null, name: '`send` retries twice' });
    expect(parsed('`a` and `b` agree')).toEqual({ path: null, name: '`a` and `b` agree' });
  });

  it('the root itself is the empty path', () => {
    expect(parsed('./')).toEqual({ path: '' });
    expect(parsed('.')).toEqual({ path: '', bare: true });
  });
});

describe('unwrap', () => {
  it.each([
    ['"works"', 'works'],
    ["'works'", 'works'],
    ['`works`', 'works'],
    ['“works”', 'works'],
    ['‘works’', 'works'],
    ['  "  stops   on  time "  ', 'stops on time'],
    ['rejects — when sent twice', 'rejects — when sent twice'],
    ['"unbalanced', '"unbalanced'],
    ['"', '"'],
    ['""', ''],
  ])('%s → %s', (text, expected) => {
    expect(unwrap(text)).toBe(expected);
  });
});
