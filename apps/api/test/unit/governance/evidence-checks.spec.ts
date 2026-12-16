// The pure evidence checks (in-session-doer-validation 1.3, 1.4): a `path:line` is a line the
// file has, and a `quote_line`'s text is at, or near, its line — read off the bytes the gate
// holds. Bytes it does not hold are not checked, never passed and never a denial. What a locator
// names and whether it is there is the citation reader's (`lookupAtGate`,
// one-citation-reader-and-shared-helpers 4.1).

import { describe, expect, it } from 'vitest';

import type { EvidenceContents } from '../../../src/governance/core/obligation-ledger/evidence-checks.js';
import {
  ACTUAL_LINE_MAX_CHARS,
  checkCitedLine,
  checkEvidence,
  checkQuotedLine,
  lookupAtGate,
  QUOTE_LINE_WINDOW,
  quotedLocatorOf,
} from '../../../src/governance/core/obligation-ledger/evidence-checks.js';
import { parseLocator } from '../../../src/shared/core/domain/citation/index.js';

const SOURCE = [
  "import { getLogger } from './logger.js';", // 1
  '', // 2
  'export function run(): void {', // 3
  "  const log = getLogger('run');", // 4
  "  log.info({ id: '#main' }, 'started');", // 5
  '  doWork();', // 6
  '}', // 7
  '', // 8
  'function doWork(): void {', // 9
  '  return;', // 10
  '}', // 11
].join('\n');

function reads(entries: [string, string | null][]): EvidenceContents {
  return { contents: new Map(entries) };
}

const READ = reads([['src/run.ts', `${SOURCE}\n`]]);

// What the gate holds of a path: the lookup's answer with its bytes.
function heldAt(relPath: string, ctx: EvidenceContents) {
  return lookupAtGate(parseLocator(relPath), ctx, { need: 'excerpt' });
}

describe('lookupAtGate — what the gate holds, through the citation reader', () => {
  it("a written file's content wins over the reads; a path is looked up normalised", () => {
    const ctx: EvidenceContents = {
      contents: new Map([['d/design.md', 'on disk']]),
      written: [{ path: 'd/design.md', content: 'rendered' }],
    };
    expect(heldAt('./d/design.md', ctx)).toMatchObject({ found: true, content: 'rendered' });
    expect(heldAt('src/run.ts', READ)).toMatchObject({ found: true, content: `${SOURCE}\n` });
  });

  it('a failed read is not checked; a file nobody read, with no listing, is not checked either', () => {
    expect(heldAt('src/x.ts', reads([['src/x.ts', null]]))).toMatchObject({
      found: null,
      why: 'unreadable',
    });
    expect(heldAt('src/y.ts', READ)).toMatchObject({ found: null, why: 'no_snapshot' });
    expect(heldAt('src/run.ts', {})).toMatchObject({ found: null, why: 'no_snapshot' });
    // A written file without content takes its bytes from the reads.
    expect(heldAt('src/run.ts', { ...READ, written: [{ path: 'src/run.ts' }] })).toMatchObject({
      found: true,
      content: `${SOURCE}\n`,
    });
  });

  it('a path not read is looked up in the listing taken at submit, else the snapshot predicate', () => {
    const at = (relPath: string, ctx: EvidenceContents) =>
      lookupAtGate(parseLocator(relPath), ctx, { need: 'path' }).found;
    const predicate: EvidenceContents = { pathExists: (relPath) => relPath === 'src/z.ts' };
    expect(at('src/z.ts', predicate)).toBe(true);
    expect(at('./src/z.ts', predicate)).toBe(true);
    expect(at('src/w.ts', predicate)).toBe(false);
    expect(at('src/z.ts', { pathExists: null })).toBeNull();
    const listing: EvidenceContents = {
      ...predicate,
      listing: { entries: new Map([['src/w.ts', 'file']]), unwalked: new Set() },
    };
    expect(at('src/w.ts', listing)).toBe(true);
    expect(at('src/z.ts', listing)).toBe(false);
    // A listing that could not be taken leaves the predicate to answer.
    expect(at('src/z.ts', { ...predicate, listing: null })).toBe(true);
  });
});

describe('checkCitedLine (cite_file path:line)', () => {
  it('a line the file has passes, the last line included', () => {
    expect(checkCitedLine('src/run.ts:4', READ)).toEqual({ outcome: 'passed' });
    expect(checkCitedLine('src/run.ts:11', READ)).toEqual({ outcome: 'passed' });
  });

  it('a line past the end of the file fails, naming how many lines it has', () => {
    // The trailing newline ends line 11; it does not start a line 12.
    expect(checkCitedLine('src/run.ts:12', READ)).toEqual({
      outcome: 'failed',
      failure: { kind: 'line_out_of_range', line: 12, lineCount: 11 },
    });
    expect(checkCitedLine('src/run.ts:0', READ)).toMatchObject({
      outcome: 'failed',
      failure: { kind: 'line_out_of_range', line: 0 },
    });
  });

  it('a range is checked by its first line', () => {
    expect(checkCitedLine('src/run.ts:9-40', READ)).toEqual({ outcome: 'passed' });
  });

  it('no line, a failed read, or a file nobody read is not checked', () => {
    expect(checkCitedLine('src/run.ts', READ)).toEqual({
      outcome: 'not_checked',
      reason: 'no_line',
    });
    expect(checkCitedLine('src/run.ts#Approach', READ)).toEqual({
      outcome: 'not_checked',
      reason: 'no_line',
    });
    expect(checkCitedLine('src/x.ts:1', reads([['src/x.ts', null]]))).toEqual({
      outcome: 'not_checked',
      reason: 'read_failed',
    });
    expect(checkCitedLine('src/y.ts:1', READ)).toEqual({
      outcome: 'not_checked',
      reason: 'not_read',
    });
    expect(checkCitedLine('src/run.ts:1', {})).toEqual({
      outcome: 'not_checked',
      reason: 'not_read',
    });
  });

  it('a line of a rendered document is read off its written content', () => {
    const ctx: EvidenceContents = {
      written: [{ path: 'd/design.md', sections: ['Approach'], content: '# D\n\n## Approach\n' }],
    };
    expect(checkCitedLine('d/design.md:3', ctx)).toEqual({ outcome: 'passed' });
    expect(checkCitedLine('d/design.md:4', ctx)).toMatchObject({ outcome: 'failed' });
  });

  it('an empty file has no lines', () => {
    expect(checkCitedLine('e.ts:1', reads([['e.ts', '']]))).toEqual({
      outcome: 'failed',
      failure: { kind: 'line_out_of_range', line: 1, lineCount: 0 },
    });
  });
});

// The quote a `quote_line` answer cites, as the gate reads it: the reader's `parseLocator`, kept
// only with a repo path, a line and a quote (one-citation-reader-and-shared-helpers 4.8 — the old
// `parseQuoteLine` is gone). A range's end is the reader's own (`lineEnd`), not read here.
describe('quotedLocatorOf', () => {
  interface Quoted {
    path: string | null;
    line: number | undefined;
    quote: string | undefined;
  }
  const quoteOf = (locator: string): Quoted | null => {
    const cited = quotedLocatorOf(locator);
    return cited === null ? null : { path: cited.path, line: cited.line, quote: cited.quote };
  };

  it('reads path, line and quote across the dash separators the grammar accepts', () => {
    const expected = { path: 'src/run.ts', line: 6, quote: 'doWork();' };
    expect(quoteOf('src/run.ts:6 — doWork();')).toEqual(expected);
    expect(quoteOf('src/run.ts:6—doWork();')).toEqual(expected);
    expect(quoteOf('src/run.ts:6 – doWork();')).toEqual(expected);
    expect(quoteOf('src/run.ts:6 - doWork();')).toEqual(expected);
    expect(quoteOf('src/run.ts:6 -- doWork();')).toEqual(expected);
    expect(quoteOf('src/run.ts:6-9 — doWork();')).toEqual(expected);
  });

  it('a # in the quoted text is text, not a section', () => {
    expect(quoteOf("src/run.ts:5 — log.info({ id: '#main' }, 'started');")).toEqual({
      path: 'src/run.ts',
      line: 5,
      quote: "log.info({ id: '#main' }, 'started');",
    });
  });

  it('wrapping quotes and ellipses come off; whitespace collapses', () => {
    expect(quoteOf('src/run.ts:4 — `const log =   getLogger(...`')?.quote).toBe(
      'const log = getLogger(',
    );
    expect(quoteOf('src/run.ts:4 — "const log"')?.quote).toBe('const log');
    expect(quoteOf('src/run.ts:4 — …getLogger…')?.quote).toBe('getLogger');
  });

  it('is null when the locator is not path:line — quote', () => {
    expect(quotedLocatorOf('src/run.ts')).toBeNull();
    expect(quotedLocatorOf('src/run.ts:6')).toBeNull();
    expect(quotedLocatorOf('src/run.ts:6 —   ')).toBeNull();
    expect(quotedLocatorOf('src/run.ts — doWork();')).toBeNull();
    expect(quotedLocatorOf('src/run.ts:6 doWork();')).toBeNull();
  });
});

describe('checkQuotedLine (quote_line)', () => {
  it('the quoted text at the cited line passes, whitespace normalised', () => {
    expect(checkQuotedLine("src/run.ts:4 — const log   = getLogger('run');", READ)).toEqual({
      outcome: 'passed',
    });
  });

  it(`a line that moved within ${String(QUOTE_LINE_WINDOW)} lines passes; further away fails`, () => {
    // `doWork();` is on line 6.
    expect(checkQuotedLine('src/run.ts:3 — doWork();', READ)).toEqual({ outcome: 'passed' });
    expect(checkQuotedLine('src/run.ts:9 — doWork();', READ)).toEqual({ outcome: 'passed' });
    expect(checkQuotedLine('src/run.ts:1 — return;', READ)).toMatchObject({ outcome: 'failed' });
  });

  it('a mismatch re-emits what the cited line reads now', () => {
    expect(checkQuotedLine('src/run.ts:1 — console.log(x)', READ)).toEqual({
      outcome: 'failed',
      failure: {
        kind: 'quote_mismatch',
        line: 1,
        actual: "import { getLogger } from './logger.js';",
      },
    });
  });

  it('the re-emitted line is bounded', () => {
    const long = `const x = '${'a'.repeat(400)}';`;
    const check = checkQuotedLine('l.ts:1 — nothing like it', reads([['l.ts', long]]));
    expect(check.outcome === 'failed' && check.failure.kind === 'quote_mismatch').toBe(true);
    const actual =
      check.outcome === 'failed' && 'actual' in check.failure ? check.failure.actual : '';
    // `oneLine`'s cut: the `…` counts inside the bound.
    expect(actual).toHaveLength(ACTUAL_LINE_MAX_CHARS);
    expect(actual.endsWith('…')).toBe(true);
  });

  it('a quote containing # is matched as text', () => {
    expect(checkQuotedLine("src/run.ts:5 — { id: '#main' }", READ)).toEqual({ outcome: 'passed' });
  });

  it('a quoted line past the end of the file is out of range, not a mismatch', () => {
    expect(checkQuotedLine('src/run.ts:30 — }', READ)).toEqual({
      outcome: 'failed',
      failure: { kind: 'line_out_of_range', line: 30, lineCount: 11 },
    });
  });

  it('a locator that is not path:line — text fails as malformed, whatever was read', () => {
    expect(checkQuotedLine('src/run.ts', READ)).toEqual({
      outcome: 'failed',
      failure: { kind: 'quote_malformed' },
    });
    expect(checkQuotedLine('src/run.ts:6', {})).toEqual({
      outcome: 'failed',
      failure: { kind: 'quote_malformed' },
    });
  });

  it('a failed read or a file nobody read is not checked', () => {
    expect(checkQuotedLine('src/x.ts:1 — a', reads([['src/x.ts', null]]))).toEqual({
      outcome: 'not_checked',
      reason: 'read_failed',
    });
    expect(checkQuotedLine('src/y.ts:1 — a', READ)).toEqual({
      outcome: 'not_checked',
      reason: 'not_read',
    });
  });

  it("a quote into a rendered document reads the written file's content", () => {
    const ctx: EvidenceContents = {
      written: [{ path: 'd/design.md', content: '# D\n\n## Approach\n\nRetries are bounded.\n' }],
    };
    expect(checkQuotedLine('d/design.md:5 — Retries are bounded.', ctx)).toEqual({
      outcome: 'passed',
    });
  });
});

describe('checkEvidence', () => {
  it('routes by evidence kind; none is not checked by code', () => {
    expect(checkEvidence('cite_file', 'src/run.ts:99', READ)).toMatchObject({ outcome: 'failed' });
    expect(checkEvidence('quote_line', 'src/run.ts:6 — doWork();', READ)).toEqual({
      outcome: 'passed',
    });
    // A named test (1.5): src/run.ts declares none — before the code exists, not written yet.
    expect(checkEvidence('name_test', 'src/run.ts — runs', READ)).toEqual({
      outcome: 'not_checked',
      reason: 'test_not_written',
    });
    expect(checkEvidence('none', 'x', READ)).toEqual({
      outcome: 'not_checked',
      reason: 'kind_unchecked',
    });
  });
});
