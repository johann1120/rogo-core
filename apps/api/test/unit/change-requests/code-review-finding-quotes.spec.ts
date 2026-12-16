// model-step-tools 9.3 — a code review finding's quote is held to its line, as the conformance
// rule holds a `quote_line` locator (`checkQuotedLine`): the text, whitespace collapsed, within a
// few lines of the cited line, on the bytes the submit read. A quote that is not there is refused
// with the line as it reads; a file the gate did not read is not checked. The canned dispute
// quotes its file's opening line, so the hermetic reviewer's finding holds as a model's must.

import type { CodeReviewFinding, SubmitCodeReviewInput } from '@rogo/api-schemas';
import { submitCodeReviewSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  misquotedFindings,
  openingQuoteOf,
} from '../../../src/change-requests/core/activities/code-review/finding-quotes.js';
import type { CodeReviewGateContext } from '../../../src/change-requests/core/activities/code-review/gate.js';
import {
  codeReviewGateFindings,
  codeReviewGateReason,
} from '../../../src/change-requests/core/activities/code-review/gate.js';

const SOURCE = [
  "import { pick } from './pick.js';",
  '',
  'export function choose(maybeNull: Item | null) {',
  '  const x = maybeNull.value;',
  '  return pick(x);',
  '}',
].join('\n');

const CONTENTS = new Map<string, string | null>([
  ['src/a.ts', SOURCE],
  ['src/unread.ts', null],
]);

// The gate context; `read: false` is one whose submit read no finding's file.
function ctx(over: Partial<CodeReviewGateContext> = {}, read = true): CodeReviewGateContext {
  return {
    cycle: 1,
    assuranceLevel: 1,
    pathExists: (rel) => rel.startsWith('src/'),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: { producers: [], pathExists: null },
    ...(read && { findingContents: CONTENTS }),
    ...over,
  };
}

function finding(over: Partial<CodeReviewFinding> = {}): CodeReviewFinding {
  return {
    id: 'f1',
    file: 'src/a.ts',
    line: 4,
    quote: 'const x = maybeNull.value;',
    finding: ['maybeNull can be null here.'],
    category: 'correctness',
    severity: 'major',
    verification: 'static_confirmed',
    ...over,
  };
}

function payload(findings: CodeReviewFinding[]): SubmitCodeReviewInput {
  return submitCodeReviewSchema.parse({
    verdict: 'revise',
    findings,
    suppressedNitCount: 0,
    summary: ['One defect.'],
    documentConformance: [],
  });
}

describe("a finding's quote at its line", () => {
  it('passes a quote at its line, or within the window of it, whitespace collapsed', () => {
    expect(misquotedFindings([finding()], CONTENTS)).toEqual([]);
    expect(
      misquotedFindings([finding({ line: 2, quote: 'const   x = maybeNull.value;' })], CONTENTS),
    ).toEqual([]);
    expect(codeReviewGateReason(payload([finding()]), ctx())).toBeNull();
  });

  it('refuses a quote that is not near its line, naming the line as it reads', () => {
    const wrong = finding({ id: 'f2', line: 1, quote: 'return choose(maybeNull);' });
    expect(misquotedFindings([wrong], CONTENTS)).toEqual([
      {
        id: 'f2',
        file: 'src/a.ts',
        line: 1,
        quote: 'return choose(maybeNull);',
        actual: "import { pick } from './pick.js';",
      },
    ]);
    const findings = codeReviewGateFindings(payload([wrong]), ctx());
    expect(findings.map((f) => f.code)).toContain('finding_quote_mismatch');
    expect(codeReviewGateReason(payload([wrong]), ctx())).toMatch(
      /f2 cites src\/a\.ts:1 quoting "return choose\(maybeNull\);", but line 1 reads: "import \{ pick \}/u,
    );
  });

  it('checks nothing it did not read: an unread file, a file it holds no bytes for, no reads at all', () => {
    const elsewhere = finding({ file: 'src/unread.ts', quote: 'anything at all here' });
    const absent = finding({ file: 'src/other.ts', quote: 'anything at all here' });
    expect(misquotedFindings([elsewhere, absent], CONTENTS)).toEqual([]);
    expect(misquotedFindings([finding({ quote: 'not in the file at all' })])).toEqual([]);
    expect(
      codeReviewGateReason(payload([finding({ quote: 'not in the file at all' })]), ctx({}, false)),
    ).toBeNull();
  });
});

describe("the canned dispute's quote", () => {
  it('quotes the first opening line long enough to be a quote', () => {
    expect(openingQuoteOf('# Sample\n\nA sample repository.\n')).toBe('# Sample');
    expect(openingQuoteOf('{\n  "name": "sample-app",\n')).toBe('"name": "sample-app",');
    expect(openingQuoteOf('# A\n')).toBeNull();
    expect(openingQuoteOf(null)).toBeNull();
    const cited = openingQuoteOf('{\n  "name": "sample-app",\n') ?? '';
    expect(
      misquotedFindings(
        [finding({ file: 'package.json', line: 1, quote: cited })],
        new Map([['package.json', '{\n  "name": "sample-app",\n']]),
      ),
    ).toEqual([]);
  });
});
