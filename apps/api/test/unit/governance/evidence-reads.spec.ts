// Which files a submission's evidence is read from (in-session-doer-validation 1.1), on its own:
// one citation-reader lookup per citation (one-citation-reader-and-shared-helpers 4.1), `must`
// answers first and then in row order, which the gate turns into paths with the reader's
// `pathsToRead` — each path once, a file the submission's own render supplies never read from
// disk, a bare path the listing has never read — for a doer's answers and for the producer
// answers a reviewer confirmed. Pure; the reading itself is in
// `change-requests/evidence-prepare.spec.ts`.

import type { CompiledDocument, DocumentConformance, UpstreamConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import type { AttestationGateContext } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import type { EvidenceReads } from '../../../src/governance/core/obligation-ledger/evidence-reads.js';
import {
  answerEvidenceReads,
  attestationEvidenceReads,
  mergeEvidenceReads,
} from '../../../src/governance/core/obligation-ledger/evidence-reads.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import type {
  CitationSources,
  Listing,
  LookupRequest,
} from '../../../src/shared/core/domain/citation/index.js';
import { parseLocator, pathsToRead } from '../../../src/shared/core/domain/citation/index.js';

// The paths the gate reads for `reads` over `sources` (`pathsToRead`): the `must` lookups' first,
// then the rest's that are not read already — and whether a test is named.
function pathsOf(
  reads: EvidenceReads,
  sources: CitationSources = {},
): { must: string[]; rest: string[]; namesTests?: true } {
  const withWritten = {
    ...sources,
    ...(reads.written !== undefined && { written: reads.written }),
  };
  const must = pathsToRead(reads.must, withWritten, { cap: 50 }).flat();
  const held = new Map(must.map((relPath) => [relPath, 'read'] as const));
  const rest = pathsToRead(reads.rest, { ...withWritten, contents: held }, { cap: 50 }).flat();
  return { must, rest, ...(reads.namesTests === true && { namesTests: true as const }) };
}

// A listing of these files alone.
function listingOf(...files: string[]): Listing {
  return { entries: new Map(files.map((file) => [file, 'file' as const])), unwalked: new Set() };
}

function doc(overrides: Partial<CompiledDocument>): CompiledDocument {
  return {
    id: 'check.sample',
    title: 'A sample document',
    description: 'A test document.',
    kind: 'checklist',
    status: 'active',
    concerns: ['process'],
    activities: {},
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'quote_line',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/checklists/sample.md',
    body: '## Items\n\n1. One.\n2. Two.',
    bodySections: [],
    statement: '',
    digest: '0123abcd',
    ...overrides,
  };
}

// A blocking checklist (`must` unless tagged), an advisory one (`explain`), one whose evidence is
// `none`, and a one-obligation rule answered by its row alone.
const MUSTS = doc({
  id: 'check.musts',
  body: '## Items\n\n1. Launch profile.\n2. [explain] Id set.\n3. [guideline] Nice to have.',
});
const ADVISORY = doc({ id: 'check.advisory', severity: 'advisory' });
const NO_EVIDENCE = doc({ id: 'std.none', evidence: 'none' });
// A named test (plan 1.5): `path — name` reads the file; a bare name is searched in the test
// files under the document's paths — none here, so it only marks that a test is named.
const NAMED_TEST = doc({ id: 'check.tested', evidence: 'name_test' });
// A bare name with somewhere to search: the test files under `src/feature/`.
const SCOPED_TEST = doc({
  id: 'check.scoped-test',
  evidence: 'name_test',
  paths: ['src/feature/'],
  excludePaths: ['src/feature/vendor'],
});
const RULE = doc({ id: 'rule.whole', kind: 'rule', body: '## Statement\n\nNever log a secret.' });

function profile(...docs: CompiledDocument[]): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'p',
    warnings: [],
    rowsOwed: true,
    entries: docs.map((entry) => ({ ...entry, matchedBy: ['developer'] })),
  };
}

const PROFILE = profile(MUSTS, ADVISORY, NO_EVIDENCE, RULE);
const answers = { profile: PROFILE };

describe('answerEvidenceReads — a doer’s holds answers, must first', () => {
  const rows: DocumentConformance[] = [
    // An advisory row first: its evidence is read after every `must`'s.
    {
      documentId: 'check.advisory',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: 'src/advisory.ts:4' },
        { n: 2, status: 'holds', locator: 'src/shared.ts:9 — shared' },
      ],
    },
    {
      documentId: 'check.musts',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: 'src/must.ts:1 — first' },
        { n: 2, status: 'holds', locator: 'src/explain.ts:2' },
        { n: 3, status: 'holds', locator: 'src/guideline.ts:3' },
      ],
    },
    {
      documentId: 'std.none',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: 'src/none.ts:1' },
        { n: 2, status: 'holds' },
      ],
    },
    // Answered whole: the row's locator is the one obligation's.
    { documentId: 'rule.whole', status: 'holds', locator: 'src/shared.ts:20' },
  ];

  it('reads the `must` answers first, then the rest in row order, each path once', () => {
    expect(pathsOf(answerEvidenceReads(rows, answers))).toEqual({
      must: ['src/must.ts', 'src/shared.ts'],
      rest: ['src/advisory.ts', 'src/explain.ts'],
    });
  });

  it('skips a guideline, an evidence-free document, an answer that is not holds, a listed bare path', () => {
    const reads = answerEvidenceReads(
      [
        {
          documentId: 'check.musts',
          status: 'holds',
          items: [
            { n: 1, status: 'holds', locator: 'src/bare.ts' },
            { n: 2, status: 'not_followed', reason: 'kept', locator: 'src/x.ts:1' },
            { n: 3, status: 'holds', locator: 'src/guideline.ts:3' },
          ],
        },
        { documentId: 'check.advisory', status: 'not_applicable', reason: 'n/a' },
        { documentId: 'rule.unknown', status: 'holds', locator: 'src/unknown.ts:1' },
      ],
      answers,
    );
    expect(pathsOf(reads, { listing: listingOf('src/bare.ts') })).toEqual({ must: [], rest: [] });
    // A bare path the listing does not have is read to tell — a file the run created (D6).
    expect(pathsOf(reads, { listing: listingOf() })).toEqual({ must: ['src/bare.ts'], rest: [] });
  });

  it('never reads a file the submission’s own render supplies; one it only names, it reads', () => {
    const reads = answerEvidenceReads(rows, answers, [
      { path: 'src/must.ts', content: 'first\n' },
      { path: 'src/advisory.ts' },
    ]);
    expect(pathsOf(reads)).toEqual({
      must: ['src/shared.ts'],
      rest: ['src/advisory.ts', 'src/explain.ts'],
    });
  });

  it('reads a `path — name` locator’s file and marks that a test is named (plan 1.5)', () => {
    const reads = answerEvidenceReads(
      [
        {
          documentId: 'check.tested',
          status: 'holds',
          items: [
            { n: 1, status: 'holds', locator: 'src/a.spec.ts — rejects an empty payload' },
            // A test file with no name: still its file (the reader names no test in it).
            { n: 2, status: 'holds', locator: 'src/b.spec.ts:12' },
            // No path: a bare name — and the document has no paths to search under.
            { n: 3, status: 'holds', locator: 'rejects twice' },
          ],
        },
      ],
      { profile: profile(doc({ ...NAMED_TEST, body: '## Items\n\n1. One.\n2. Two.\n3. Three.' })) },
    );
    expect(pathsOf(reads)).toEqual({
      must: ['src/a.spec.ts', 'src/b.spec.ts'],
      rest: [],
      namesTests: true,
    });
  });

  it('a bare test name is a search of its document’s paths, read once the listing is known', () => {
    const reads = answerEvidenceReads(
      [
        {
          documentId: 'check.scoped-test',
          status: 'holds',
          items: [
            { n: 1, status: 'holds', locator: 'rejects an empty payload' },
            { n: 2, status: 'holds', locator: '"keeps the order"' },
          ],
        },
      ],
      { profile: profile(SCOPED_TEST) },
    );
    expect(reads.must.map((request) => request.scope)).toEqual([
      { paths: ['src/feature/'], excludePaths: ['src/feature/vendor'] },
      { paths: ['src/feature/'], excludePaths: ['src/feature/vendor'] },
    ]);
    // Nothing to search before the work's files are known.
    expect(pathsOf(reads)).toEqual({ must: [], rest: [], namesTests: true });
    expect(
      pathsOf(reads, {
        workFiles: new Set([
          'src/feature/b.spec.ts',
          'src/feature/a.ts',
          'src/feature/test/c.ts',
          'src/feature/vendor/d.spec.ts',
          'src/other/e.spec.ts',
          'src/feature/a.test.tsx',
        ]),
      }),
    ).toEqual({
      must: ['src/feature/a.test.tsx', 'src/feature/b.spec.ts', 'src/feature/test/c.ts'],
      rest: [],
      namesTests: true,
    });
  });

  it('reads nothing for a run delivered no documents', () => {
    expect(answerEvidenceReads(rows, { profile: null })).toEqual({ must: [], rest: [] });
  });

  it('reads the list it is handed, when the context carries one', () => {
    const ledger = obligationLedgerFor(profile(ADVISORY).entries);
    expect(pathsOf(answerEvidenceReads(rows, { profile: PROFILE, ledger }))).toEqual({
      must: [],
      rest: ['src/advisory.ts', 'src/shared.ts'],
    });
  });
});

describe('attestationEvidenceReads — what the producer answers a reviewer confirmed cite', () => {
  const ledger = obligationLedgerFor(profile(MUSTS, ADVISORY).entries);
  const ctx: Pick<AttestationGateContext, 'producers'> = {
    producers: [
      {
        activityType: 'developer',
        ledger,
        rows: [
          {
            documentId: 'check.advisory',
            status: 'holds',
            items: [{ n: 1, status: 'holds', locator: 'src/advisory.ts:4' }],
          },
          {
            documentId: 'check.musts',
            status: 'holds',
            items: [
              { n: 1, status: 'holds', locator: 'src/must.ts:1' },
              { n: 2, status: 'holds', locator: 'src/disputed.ts:2' },
            ],
          },
        ],
      },
      // A record from before the ledger: its rows, a blocking one read with the `must`s.
      {
        activityType: 'release_planner',
        ledger: null,
        rows: [
          {
            documentId: 'check.legacy',
            status: 'holds',
            locator: 'src/legacy.ts:7',
            severity: 'blocking',
            evidence: 'quote_line',
          },
        ],
      },
    ],
  };

  it('reads a confirmed row’s producer evidence, `must` first; a disputed one it leaves', () => {
    const rows: UpstreamConformance[] = [
      {
        activityType: 'developer',
        documentId: 'check.advisory',
        obligationId: 'check.advisory#1',
        assessment: 'confirmed',
      },
      {
        activityType: 'developer',
        documentId: 'check.musts',
        obligationId: 'check.musts#1',
        assessment: 'confirmed',
      },
      {
        activityType: 'developer',
        documentId: 'check.musts',
        obligationId: 'check.musts#2',
        assessment: 'disputed',
        reason: 'not there',
      },
      { activityType: 'release_planner', documentId: 'check.legacy', assessment: 'confirmed' },
      // Names nothing a producer filed.
      {
        activityType: 'developer',
        documentId: 'check.musts',
        obligationId: 'check.musts#9',
        assessment: 'confirmed',
      },
    ];
    expect(pathsOf(attestationEvidenceReads(rows, ctx))).toEqual({
      must: ['src/must.ts', 'src/legacy.ts'],
      rest: ['src/advisory.ts'],
    });
  });
});

// A line lookup of each file.
const at = (...files: string[]): LookupRequest[] =>
  files.map((file) => ({ locator: parseLocator(`${file}:1`), need: 'place' }));

describe('mergeEvidenceReads — both sides as one list', () => {
  it('puts every `must` first and reads each path once', () => {
    const merged = mergeEvidenceReads(
      { must: at('a.ts'), rest: at('b.ts', 'c.ts') },
      { must: at('c.ts', 'd.ts'), rest: at('a.ts', 'e.ts'), written: [{ path: 'w.md' }] },
    );
    expect(pathsOf(merged)).toEqual({ must: ['a.ts', 'c.ts', 'd.ts'], rest: ['b.ts', 'e.ts'] });
    expect(merged.written).toEqual([{ path: 'w.md' }]);
  });
});

// in-session-doer-validation 6.2 — the reviewer's own locators are read too.
function confirmed(obligationId: string, locator?: string): UpstreamConformance {
  return {
    activityType: 'developer',
    documentId: obligationId.slice(0, obligationId.indexOf('#')),
    obligationId,
    assessment: 'confirmed',
    reason: 'checked',
    ...(locator !== undefined && { locator }),
  };
}

describe("attestationEvidenceReads — the reviewer's own locators", () => {
  const ledger = obligationLedgerFor(profile(MUSTS, ADVISORY).entries);
  const ctx: Pick<AttestationGateContext, 'producers'> = {
    producers: [
      {
        activityType: 'developer',
        ledger,
        rows: [
          {
            documentId: 'check.advisory',
            status: 'holds',
            items: [
              { n: 1, status: 'holds', locator: 'src/advisory.ts:4' },
              { n: 2, status: 'not_applicable', reason: 'n/a' },
            ],
          },
          {
            documentId: 'check.musts',
            status: 'holds',
            items: [
              { n: 1, status: 'holds', locator: 'src/must.ts:1 — first' },
              { n: 2, status: 'holds', locator: 'src/explain.ts:2 — second' },
            ],
          },
        ],
      },
    ],
  };

  it('reads each confirmed holds row’s own locator beside its producer’s, `must` rows first', () => {
    const rows: UpstreamConformance[] = [
      // An advisory row first: read after every `must`.
      confirmed('check.advisory#1', 'src/looked-advisory.ts:9 — seen'),
      confirmed('check.musts#2', 'src/explain.ts:2 — second'),
      confirmed('check.musts#1', 'src/looked-must.ts:3'),
    ];
    expect(pathsOf(attestationEvidenceReads(rows, ctx))).toEqual({
      must: ['src/looked-must.ts', 'src/must.ts'],
      rest: ['src/looked-advisory.ts', 'src/advisory.ts', 'src/explain.ts'],
    });
  });

  it('reads both locators’ files of a confirmed name_test answer (plan 1.5)', () => {
    const tested: Pick<AttestationGateContext, 'producers'> = {
      producers: [
        {
          activityType: 'developer',
          ledger: obligationLedgerFor(profile(NAMED_TEST).entries),
          rows: [
            {
              documentId: 'check.tested',
              status: 'holds',
              items: [
                { n: 1, status: 'holds', locator: 'src/a.spec.ts — rejects an empty payload' },
                { n: 2, status: 'not_applicable', reason: 'n/a' },
              ],
            },
          ],
        },
      ],
    };
    expect(
      pathsOf(
        attestationEvidenceReads(
          [confirmed('check.tested#1', 'src/looked.spec.ts — rejects an empty payload')],
          tested,
        ),
      ),
    ).toEqual({ must: ['src/looked.spec.ts', 'src/a.spec.ts'], rest: [], namesTests: true });
  });

  it('reads no locator on an answer that is not holds, a disputed row, or one the listing answers', () => {
    const rows: UpstreamConformance[] = [
      confirmed('check.advisory#2', 'src/na.ts:1'),
      { ...confirmed('check.musts#1', 'src/disputed.ts:1'), assessment: 'disputed' },
      confirmed('check.musts#2', 'src/bare.ts'),
    ];
    expect(
      pathsOf(attestationEvidenceReads(rows, ctx), { listing: listingOf('src/bare.ts') }),
    ).toEqual({ must: [], rest: ['src/explain.ts'] });
  });
});
