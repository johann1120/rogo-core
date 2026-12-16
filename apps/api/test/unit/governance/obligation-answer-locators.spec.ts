// developer-loop-speed-and-judge-convergence 3.3 — an answer's optional `locators` beside its
// `locator`. Every reader takes each of them: the conformance rule checks each as it checks
// `locator`, the evidence reads read each one's file, the work digest hashes them all. An answer
// with `locator` alone reads — and hashes — exactly as before.

import { createHash } from 'node:crypto';

import type { DocumentConformance, Obligation, ObligationAnswer } from '@rogo/api-schemas';
import { answerLocatorsOf, documentConformanceSchema, furtherLocatorsOf } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { answerDigest } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import {
  type DocumentConformanceGateContext,
  documentConformanceFindings,
  stampDocumentVerification,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import type { EvidenceReads } from '../../../src/governance/core/obligation-ledger/evidence-reads.js';
import { answerEvidenceReads } from '../../../src/governance/core/obligation-ledger/evidence-reads.js';
import { pathsToRead } from '../../../src/shared/core/domain/citation/index.js';

const DOC = 'rule.retries';

function entry(): DocumentProfileEntry {
  return {
    id: DOC,
    title: 'Retries are bounded',
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: [],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    modality: 'must',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: `_rogo/${DOC}.md`,
    body: '## Statement\n\nRetries are bounded.',
    bodySections: [],
    statement: 'Retries are bounded.',
    digest: documentDigest(DOC, 'Retries are bounded.', 'blocking', 'must'),
    matchedBy: ['developer'],
  };
}

const OBLIGATIONS: Obligation[] = [1, 2].map((n) => ({
  id: `${DOC}#${String(n)}`,
  documentId: DOC,
  n,
  text: n === 1 ? 'Every retry is bounded.' : 'The bound is configurable.',
  level: 'must',
  evidence: 'cite_file',
  digest: '00000000',
}));

const PROFILE: DocumentProfile = {
  schemaVersion: 1,
  profileDigest: 'abcd1234abcd1234',
  warnings: [],
  entries: [entry()],
};

// Three files on disk: a.ts of 10 lines, b.ts of 5, c.ts of 3.
const CONTENTS = new Map<string, string | null>([
  ['src/a.ts', Array.from({ length: 10 }, (_, i) => `a${String(i)}`).join('\n')],
  ['src/b.ts', Array.from({ length: 5 }, (_, i) => `b${String(i)}`).join('\n')],
  ['src/c.ts', 'c0\nc1\nc2'],
]);

function ctx(): DocumentConformanceGateContext {
  return {
    profile: PROFILE,
    ledger: { digest: '0000000000000000', obligations: OBLIGATIONS },
    pathExists: (path) => CONTENTS.has(path),
    contents: CONTENTS,
    acceptedDecisionIds: [],
  };
}

function rowOf(first: Partial<ObligationAnswer>): DocumentConformance {
  return {
    documentId: DOC,
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: 'src/a.ts:3', ...first },
      { n: 2, status: 'holds', locator: 'src/c.ts:1' },
    ],
  };
}

function parses(locators?: unknown): boolean {
  return documentConformanceSchema.safeParse({
    documentId: DOC,
    status: 'holds',
    items: [{ n: 1, status: 'holds', locator: 'src/a.ts', locators }],
  }).success;
}

function verifiedOf(first: Partial<ObligationAnswer>) {
  return stampDocumentVerification([rowOf(first)], ctx())[0]?.items?.[0]?.verified;
}

describe('the wire: `locators` beside `locator`', () => {
  it('optional, at most four, each a locator', () => {
    expect(parses()).toBe(true);
    expect(parses(['src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'])).toBe(true);
    expect(parses(['1', '2', '3', '4', '5'])).toBe(false);
    expect(parses(['x'.repeat(501)])).toBe(false);
  });

  it('every citation in order — the locator first, blanks and repeats left out', () => {
    expect(answerLocatorsOf({ locator: 'src/a.ts' })).toStrictEqual(['src/a.ts']);
    expect(
      answerLocatorsOf({
        locator: ' src/a.ts ',
        locators: ['src/b.ts', ' ', 'src/a.ts', 'src/b.ts'],
      }),
    ).toStrictEqual(['src/a.ts', 'src/b.ts']);
    expect(furtherLocatorsOf({ locator: 'src/a.ts', locators: ['src/a.ts'] })).toStrictEqual([]);
    expect(answerLocatorsOf({})).toStrictEqual([]);
  });
});

describe('the work digest', () => {
  const ID = `${DOC}#1`;

  it('a `locator` alone hashes as it always has: obligation, status, locator', () => {
    const before = createHash('sha256')
      .update(JSON.stringify([ID, 'holds', 'src/a.ts:3']))
      .digest('hex')
      .slice(0, 16);
    expect(answerDigest(ID, { n: 1, status: 'holds', locator: 'src/a.ts:3' })).toBe(before);
    // An empty list, or one repeating the locator, adds nothing.
    expect(answerDigest(ID, { n: 1, status: 'holds', locator: 'src/a.ts:3', locators: [] })).toBe(
      before,
    );
    expect(
      answerDigest(ID, { n: 1, status: 'holds', locator: 'src/a.ts:3', locators: ['src/a.ts:3'] }),
    ).toBe(before);
  });

  it('each member of `locators` is hashed: adding, changing or reordering one moves it', () => {
    const digest = (locators: string[]) =>
      answerDigest(ID, { n: 1, status: 'holds', locator: 'src/a.ts:3', locators });
    const alone = answerDigest(ID, { n: 1, status: 'holds', locator: 'src/a.ts:3' });
    const two = digest(['src/b.ts:1', 'src/c.ts:2']);
    expect(
      new Set([alone, two, digest(['src/b.ts:1']), digest(['src/b.ts:1', 'src/c.ts:3'])]).size,
    ).toBe(4);
    expect(digest(['src/c.ts:2', 'src/b.ts:1'])).not.toBe(two);
    expect(digest(['src/b.ts:1', 'src/c.ts:2'])).toBe(two);
  });
});

describe('the conformance rule', () => {
  it('a `locator` alone reads exactly as before: the same findings, the same stamp', () => {
    const alone = rowOf({ locator: 'src/a.ts:30' });
    const empty = rowOf({ locator: 'src/a.ts:30', locators: [] });
    expect(documentConformanceFindings([alone], ctx())).toStrictEqual([
      {
        rule: 'citation_line_out_of_range',
        items: [{ id: `${DOC}#1`, locator: 'src/a.ts:30', line: 30, lineCount: 10 }],
      },
    ]);
    expect(documentConformanceFindings([empty], ctx())).toStrictEqual(
      documentConformanceFindings([alone], ctx()),
    );
    expect(documentConformanceFindings([rowOf({})], ctx())).toStrictEqual([]);
  });

  it('checks each member of `locators` as it checks `locator`: a missing path, a line out of range', () => {
    const findings = documentConformanceFindings(
      [rowOf({ locators: ['src/b.ts:2', 'src/gone.ts', 'src/b.ts:9'] })],
      { ...ctx(), contents: new Map(CONTENTS) },
    );
    expect(findings).toStrictEqual([
      {
        rule: 'obligation_citation_missing',
        items: [{ id: `${DOC}#1`, locator: 'src/gone.ts' }],
      },
      {
        rule: 'citation_line_out_of_range',
        items: [{ id: `${DOC}#1`, locator: 'src/b.ts:9', line: 9, lineCount: 5 }],
      },
    ]);
    // A `#section` of a file on disk is read off its bytes too (one-citation-reader-and-shared-
    // helpers 4.1, D2a): a TypeScript file has no sections, so `src/c.ts#x` names none.
    expect(
      documentConformanceFindings([rowOf({ locators: ['src/b.ts:2', 'src/c.ts#x'] })], ctx()),
    ).toStrictEqual([
      {
        rule: 'citation_section_missing',
        items: [{ id: `${DOC}#1`, locator: 'src/c.ts#x', sections: [] }],
      },
    ]);
  });

  it('stamps an item checked only when every citation was', () => {
    expect(verifiedOf({})).toBe('checked');
    expect(verifiedOf({ locators: ['src/b.ts:2'] })).toBe('checked');
    expect(verifiedOf({ locators: ['src/b.ts:2', 'src/unknown.ts:1'] })).toBe('not_checked');
  });
});

// The paths the reads' lookups need read, with nothing held yet (`pathsToRead`).
function pathsOf(reads: EvidenceReads): { must: string[]; rest: string[] } {
  return {
    must: pathsToRead(reads.must, {}, { cap: 50 }).flat(),
    rest: pathsToRead(reads.rest, {}, { cap: 50 }).flat(),
  };
}

describe('the evidence reads', () => {
  it('a `locator` alone reads its file, as before; each member of `locators` adds its own', () => {
    const answers = { profile: PROFILE, ledger: { digest: '0', obligations: OBLIGATIONS } };
    expect(pathsOf(answerEvidenceReads([rowOf({})], answers))).toStrictEqual({
      must: ['src/a.ts', 'src/c.ts'],
      rest: [],
    });
    expect(
      pathsOf(answerEvidenceReads([rowOf({ locators: ['src/b.ts:2', 'src/d.ts:1'] })], answers)),
    ).toStrictEqual({ must: ['src/a.ts', 'src/b.ts', 'src/d.ts', 'src/c.ts'], rest: [] });
  });
});
