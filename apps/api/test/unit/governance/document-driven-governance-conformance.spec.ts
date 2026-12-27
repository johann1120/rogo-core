// The document-conformance gate rule — one test per rejection reason, plus
// the tri-state not-checked path and the re-emitted statements.

import type { DocumentConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { documentDigest } from '../../../src/governance/core/document-driven-governance/compile.js';
import type {
  DocumentProfile,
  DocumentProfileEntry,
} from '../../../src/governance/core/document-driven-governance/profile.js';
import type {
  DocumentConformanceFinding,
  DocumentConformanceGateContext,
  VerifiedDocumentConformance,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';
import {
  documentConformanceFindings,
  documentConformanceReason,
  stampDocumentVerification,
} from '../../../src/governance/core/obligation-ledger/conformance-rule.js';

function entry(overrides: Partial<DocumentProfileEntry>): DocumentProfileEntry {
  const id = overrides.id ?? 'rule.logger-only';
  return {
    id,
    title: 'Runtime output goes through the logger',
    description: 'A test document.',
    kind: 'rule',
    status: 'active',
    concerns: ['logging'],
    activities: { coder: 'Use the logger.' },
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
    sourceFile: `_rogo/${id}.md`,
    body: '## Statement\n\nAll output goes through the logger.\n\n## Why\n\nBecause.',
    bodySections: [],
    statement: 'All output goes through the logger.',
    digest: documentDigest(id, 'All output goes through the logger.', 'blocking', 'must'),
    matchedBy: ['developer'],
    ...overrides,
  };
}

function profile(entries: DocumentProfileEntry[]): DocumentProfile {
  return {
    schemaVersion: 1,
    profileDigest: 'abcd1234abcd1234',
    warnings: [],
    entries,
  };
}

function ctx(
  overrides: Partial<DocumentConformanceGateContext> = {},
): DocumentConformanceGateContext {
  return {
    profile: profile([entry({})]),
    pathExists: (p) => p === 'src/logger.ts',
    acceptedDecisionIds: ['dm-9-queue-over-cron'],
    ...overrides,
  };
}

const HOLDS: DocumentConformance = {
  documentId: 'rule.logger-only',
  status: 'holds',
  locator: 'src/logger.ts',
};

describe('documentConformanceReason', () => {
  it('passes with no profile at all — the activity received no documents', () => {
    expect(documentConformanceReason([], ctx({ profile: null }))).toBeNull();
  });

  it('passes when every blocking document has a satisfying row', () => {
    expect(documentConformanceReason([HOLDS], ctx())).toBeNull();
  });

  it('rejects a missing row for a blocking document and RE-EMITS its statement', () => {
    const reason = documentConformanceReason([], ctx());
    expect(reason).toContain('rule.logger-only');
    expect(reason).toContain('All output goes through the logger.');
    expect(reason).toContain('re-submit');
  });

  // design-review-convergence 7.3 — what is owed is an answer per `must` / `explain`
  // obligation: an advisory document's obligations are `explain`, a draft's are `guideline`.
  it('an advisory document owes answers to its explain obligations; a draft (info) owes none', () => {
    const advisory = entry({ id: 'std.naming', severity: 'advisory' });
    const draft = entry({ id: 'rule.draft', status: 'draft' }); // draft → info
    expect(documentConformanceReason([], ctx({ profile: profile([draft]) }))).toBeNull();
    const reason = documentConformanceReason([], ctx({ profile: profile([advisory, draft]) }));
    expect(reason).toContain('std.naming#1 [explain]');
    expect(reason).not.toContain('rule.draft');
  });

  it('accepts extra answers from a reviewer with a wider document list', () => {
    const reason = documentConformanceReason(
      [
        HOLDS,
        { documentId: 'rule.extra', status: 'holds', locator: 'x' },
        { documentId: 'rule.check', status: 'not_applicable', reason: 'Implementation only.' },
      ],
      ctx(),
    );
    expect(reason).toBeNull();
  });

  it('rejects holds without a locator when the document demands evidence', () => {
    const reason = documentConformanceReason(
      [{ documentId: 'rule.logger-only', status: 'holds' }],
      ctx(),
    );
    expect(reason).toContain('no locator');
    expect(reason).toContain('cite_file');
  });

  it('evidence none needs no locator', () => {
    const doc = entry({ evidence: 'none' });
    expect(
      documentConformanceReason(
        [{ documentId: 'rule.logger-only', status: 'holds' }],
        ctx({ profile: profile([doc]) }),
      ),
    ).toBeNull();
  });

  it('rejects a cite_file locator naming a path that does not exist', () => {
    const reason = documentConformanceReason(
      [{ documentId: 'rule.logger-only', status: 'holds', locator: 'src/gone.ts' }],
      ctx(),
    );
    expect(reason).toContain('src/gone.ts');
    expect(reason).toContain('does not exist');
  });

  // With the file's bytes read at submit the line is checked too ('evidence read at submit'
  // below); here nothing was read, so only the path half can be.
  it('with no contents read, a cite_file path:line is checked by its path alone', () => {
    // Any line passes — even one no file of that size has — but the path must exist.
    for (const locator of ['src/logger.ts:42', 'src/logger.ts:999999']) {
      expect(
        documentConformanceReason(
          [{ documentId: 'rule.logger-only', status: 'holds', locator }],
          ctx(),
        ),
      ).toBeNull();
    }
    expect(
      documentConformanceReason(
        [{ documentId: 'rule.logger-only', status: 'holds', locator: 'src/gone.ts:42' }],
        ctx(),
      ),
    ).toContain('does not exist');
  });

  it('a null pathExists means NOT CHECKED: the row is accepted and the warning says so', () => {
    const warnings: string[] = [];
    const reason = documentConformanceReason(
      [{ documentId: 'rule.logger-only', status: 'holds', locator: 'src/anything.ts' }],
      ctx({ pathExists: null, warn: (message) => warnings.push(message) }),
    );
    expect(reason).toBeNull();
    expect(warnings.join('\n')).toContain('not checked');
  });

  it('rejects not_applicable on a document with nothing to be inapplicable to', () => {
    const reason = documentConformanceReason(
      [{ documentId: 'rule.logger-only', status: 'not_applicable', reason: 'because' }],
      ctx(),
    );
    expect(reason).toContain('not scoped to any paths');
  });

  it('not_applicable on a scoped document needs a reason; with one it passes', () => {
    const scoped = entry({ paths: ['apps/web'] });
    const scopedCtx = ctx({ profile: profile([scoped]) });
    expect(
      documentConformanceReason(
        [{ documentId: 'rule.logger-only', status: 'not_applicable' }],
        scopedCtx,
      ),
    ).toContain('no reason');
    expect(
      documentConformanceReason(
        [
          {
            documentId: 'rule.logger-only',
            status: 'not_applicable',
            reason: 'this change touches no web code',
          },
        ],
        scopedCtx,
      ),
    ).toBeNull();
  });

  it('rejects waived citing no decision, or one that is not accepted', () => {
    expect(
      documentConformanceReason([{ documentId: 'rule.logger-only', status: 'waived' }], ctx()),
    ).toContain('no decision');
    expect(
      documentConformanceReason(
        [{ documentId: 'rule.logger-only', status: 'waived', decisionId: 'dm-404-nope' }],
        ctx(),
      ),
    ).toContain('dm-404-nope');
  });

  it('waived citing an accepted decision passes', () => {
    expect(
      documentConformanceReason(
        [{ documentId: 'rule.logger-only', status: 'waived', decisionId: 'dm-9-queue-over-cron' }],
        ctx(),
      ),
    ).toBeNull();
  });
});

// audit-pipeline Phase 2 — `verified`: what the rule actually checked, per
// row, stamped onto the accepted rows so the record can tell a checked
// citation from one nobody could look at. Never "passed" by default.
describe('stampDocumentVerification', () => {
  const NA_DOC = entry({ id: 'rule.scoped', paths: ['src/api/'] });
  const WAIVABLE = entry({ id: 'rule.waivable' });
  const NAMED_TEST = entry({ id: 'rule.tested', evidence: 'name_test' });

  it('a cite_file holds against a real snapshot is checked', () => {
    expect(stampDocumentVerification([HOLDS], ctx())).toEqual([
      {
        ...HOLDS,
        verified: 'checked',
        severity: 'blocking',
        evidence: 'cite_file',
        concerns: ['logging'],
        scoped: false,
      },
    ]);
  });

  it('with no snapshot (pathExists null) every row is not_checked', () => {
    const rows = stampDocumentVerification([HOLDS], ctx({ pathExists: null }));
    expect(rows).toEqual([
      {
        ...HOLDS,
        verified: 'not_checked',
        severity: 'blocking',
        evidence: 'cite_file',
        concerns: ['logging'],
        scoped: false,
      },
    ]);
  });

  // design-review-convergence 3.3 — the design gate reads these off the stored output to run
  // the ops lens on a held, scoped ops-concern document, without the profile.
  it("carries the delivered document's concerns and whether it is scoped", () => {
    const sideEffects = entry({
      id: 'check.side-effects',
      concerns: ['reliability', 'persistence'],
      paths: ['apps/api/src/'],
    });
    const rows = stampDocumentVerification(
      [{ documentId: 'check.side-effects', status: 'holds', locator: 'src/logger.ts' }, HOLDS],
      ctx({ profile: profile([sideEffects, entry({})]) }),
    );
    expect(rows.map((row) => [row.documentId, row.concerns, row.scoped])).toEqual([
      ['check.side-effects', ['reliability', 'persistence'], true],
      ['rule.logger-only', ['logging'], false],
    ]);
  });

  it('a named test the gate could not look for is not_checked; one it found is checked (1.5)', () => {
    // A bare name, no listing of the work to search: not checked.
    const unlooked = stampDocumentVerification(
      [{ documentId: 'rule.tested', status: 'holds', locator: 'logger.spec.ts' }],
      ctx({ profile: profile([NAMED_TEST]) }),
    );
    expect(unlooked[0]?.verified).toBe('not_checked');
    const found = stampDocumentVerification(
      [{ documentId: 'rule.tested', status: 'holds', locator: 'src/logger.spec.ts — logs once' }],
      ctx({
        profile: profile([NAMED_TEST]),
        contents: new Map([['src/logger.spec.ts', "it('logs once', () => {});\n"]]),
      }),
    );
    expect(found[0]?.verified).toBe('checked');
  });

  it('a waiver citing an accepted decision is checked; not_applicable is only read', () => {
    const rows = stampDocumentVerification(
      [
        { documentId: 'rule.waivable', status: 'waived', decisionId: 'dm-9-queue-over-cron' },
        { documentId: 'rule.scoped', status: 'not_applicable', reason: 'not an api path' },
      ],
      ctx({ profile: profile([WAIVABLE, NA_DOC]) }),
    );
    expect(rows.map((row) => row.verified)).toEqual(['checked', 'not_checked']);
  });

  it('a row for an undelivered document is not_checked rather than dropped', () => {
    const rows = stampDocumentVerification(
      [{ documentId: 'rule.ghost', status: 'holds', locator: 'x' }],
      ctx(),
    );
    expect(rows).toEqual([
      { documentId: 'rule.ghost', status: 'holds', locator: 'x', verified: 'not_checked' },
    ]);
  });

  it('no profile: every row is not_checked', () => {
    expect(stampDocumentVerification([HOLDS], ctx({ profile: null }))[0]?.verified).toBe(
      'not_checked',
    );
  });
});

// The logger file's bytes as read at submit (null: the read failed).
function read(content: string | null): Partial<DocumentConformanceGateContext> {
  return { contents: new Map([['src/logger.ts', content]]) };
}

// The logger rule answered whole, citing `locator`.
function quoting(locator: string): DocumentConformance[] {
  return [{ documentId: 'rule.logger-only', status: 'holds', locator }];
}

function findings(
  rows: DocumentConformance[],
  overrides: Partial<DocumentConformanceGateContext>,
): DocumentConformanceFinding[] {
  return documentConformanceFindings(rows, ctx(overrides));
}

function stamped(
  row: DocumentConformance,
  overrides: Partial<DocumentConformanceGateContext>,
): VerifiedDocumentConformance | undefined {
  return stampDocumentVerification([row], ctx(overrides))[0];
}

// in-session-doer-validation 1.3, 1.4 — the cited evidence, read at submit, is checked: a
// `path:line` is a line the file has, a `quote_line`'s text is at or near its line. Bytes the
// gate does not hold are not checked, never a denial.
describe('evidence read at submit', () => {
  const FILE = ['line one', "const id = '#main';", 'log.info(x);', ''].join('\n');
  const QUOTED = entry({ evidence: 'quote_line' });
  const CHECKLIST = entry({
    id: 'check.retry',
    kind: 'checklist',
    body: '## Items\n\n1. Retries are bounded.\n2. Failures are logged.',
  });

  it('a cite_file path:line the file has passes; one past its end is refused, by obligation id', () => {
    expect(documentConformanceReason(quoting('src/logger.ts:3'), ctx(read(FILE)))).toBeNull();
    expect(findings(quoting('src/logger.ts:4'), read(FILE))).toEqual([
      {
        rule: 'citation_line_out_of_range',
        items: [{ id: 'rule.logger-only#1', locator: 'src/logger.ts:4', line: 4, lineCount: 3 }],
      },
    ]);
    const reason = documentConformanceReason(quoting('src/logger.ts:4'), ctx(read(FILE)));
    expect(reason).toContain(
      'rule.logger-only#1 cites "src/logger.ts:4", but that file has 3 lines',
    );
    expect(reason).toContain('re-submit');
  });

  it('a failed read is NOT CHECKED: accepted, and the warning says so', () => {
    const warnings: string[] = [];
    const reason = documentConformanceReason(
      quoting('src/logger.ts:400'),
      ctx({ ...read(null), warn: (message) => warnings.push(message) }),
    );
    expect(reason).toBeNull();
    expect(warnings.join('\n')).toContain('rule.logger-only#1');
    expect(warnings.join('\n')).toContain('not checked');
  });

  it('content nobody read is not checked', () => {
    expect(documentConformanceReason(quoting('src/logger.ts:400'), ctx())).toBeNull();
    expect(
      documentConformanceReason(
        quoting('src/logger.ts:400'),
        ctx({ contents: new Map([['src/other.ts', 'x']]) }),
      ),
    ).toBeNull();
  });

  it('a quote_line whose text is at its line, or moved within the window, passes', () => {
    const quoted = ctx({ profile: profile([QUOTED]), ...read(FILE) });
    expect(documentConformanceReason(quoting('src/logger.ts:3 — log.info(x);'), quoted)).toBeNull();
    expect(documentConformanceReason(quoting('src/logger.ts:1 — log.info(x);'), quoted)).toBeNull();
  });

  it('a quote containing # is text, not a section', () => {
    const quoted = ctx({ profile: profile([QUOTED]), ...read(FILE) });
    expect(
      documentConformanceReason(quoting("src/logger.ts:2 — const id = '#main';"), quoted),
    ).toBeNull();
  });

  it('a quote that is not near its line is refused, re-emitting what the line reads', () => {
    const quoted = ctx({ profile: profile([QUOTED]), ...read(FILE) });
    const rows = quoting('src/logger.ts:1 — console.log(x);');
    expect(documentConformanceFindings(rows, quoted)).toEqual([
      {
        rule: 'quote_line_mismatch',
        items: [
          {
            id: 'rule.logger-only#1',
            locator: 'src/logger.ts:1 — console.log(x);',
            line: 1,
            actual: 'line one',
          },
        ],
      },
    ]);
    expect(documentConformanceReason(rows, quoted)).toContain(
      'not within 3 lines of line 1, which reads: "line one"',
    );
  });

  it('a quote_line locator not of the form path:line — text is refused, saying the form', () => {
    const quoted = ctx({ profile: profile([QUOTED]), ...read(FILE) });
    const reason = documentConformanceReason(quoting('src/logger.ts'), quoted);
    expect(reason).toContain('rule.logger-only#1 gives "src/logger.ts", which is not a quote_line');
    expect(reason).toContain('`path:line — quoted text`');
  });

  it("a quote of a file that is not in the repository is refused as the path's citation", () => {
    const quoted = ctx({ profile: profile([QUOTED]) });
    expect(
      documentConformanceFindings(quoting('src/gone.ts:1 — x'), quoted).map((f) => f.rule),
    ).toEqual(['doc_citation_missing']);
  });

  it('a file read at submit resolves even when the snapshot taken before the run lacks it', () => {
    expect(
      documentConformanceReason(
        quoting('src/new.ts:1'),
        ctx({ contents: new Map([['src/new.ts', 'x\n']]) }),
      ),
    ).toBeNull();
  });

  it('items are checked one by one; each finding names its obligation', () => {
    const rows: DocumentConformance[] = [
      {
        documentId: 'check.retry',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'src/logger.ts:3' },
          { n: 2, status: 'holds', locator: 'src/logger.ts:9' },
        ],
      },
    ];
    expect(findings(rows, { profile: profile([CHECKLIST]), ...read(FILE) })).toEqual([
      {
        rule: 'citation_line_out_of_range',
        items: [{ id: 'check.retry#2', locator: 'src/logger.ts:9', line: 9, lineCount: 3 }],
      },
    ]);
  });

  it('a path:line into a document the submission renders is read off its written content', () => {
    const written = [
      { path: 'd/design.md', sections: ['Approach'], content: '# D\n\n## Approach\n' },
    ];
    expect(documentConformanceReason(quoting('d/design.md:3'), ctx({ written }))).toBeNull();
    expect(
      documentConformanceFindings(quoting('d/design.md:9'), ctx({ written })).map((f) => f.rule),
    ).toEqual(['citation_line_out_of_range']);
  });
});

// in-session-doer-validation 1.6 — each item is stamped with what the rule checked of it.
describe('stampDocumentVerification per item', () => {
  const FILE = 'one\ntwo\nthree\n';
  const CHECKLIST = entry({
    id: 'check.retry',
    kind: 'checklist',
    body: '## Items\n\n1. Retries are bounded.\n2. Failures are logged.\n3. Timeouts are set.',
  });
  const QUOTED = entry({
    id: 'check.quoted',
    kind: 'checklist',
    evidence: 'quote_line',
    body: '## Items\n\n1. One.\n2. Two.\n3. Three.',
  });

  it('cite_file: a path the snapshot has is checked; one nobody could look up is not', () => {
    const row = stamped(
      {
        documentId: 'check.retry',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'src/logger.ts' },
          { n: 2, status: 'not_applicable', reason: 'no failures' },
          { n: 3, status: 'holds', locator: 'src/logger.ts:2' },
        ],
      },
      { profile: profile([CHECKLIST]) },
    );
    expect(row?.items?.map((item) => item.verified)).toEqual(['checked', 'not_checked', 'checked']);
    expect(row?.verified).toBe('checked');
    const unlooked = stamped(
      {
        documentId: 'check.retry',
        status: 'holds',
        items: [{ n: 1, status: 'holds', locator: 'src/logger.ts' }],
      },
      { profile: profile([CHECKLIST]), pathExists: null },
    );
    expect(unlooked?.items?.[0]?.verified).toBe('not_checked');
    expect(unlooked?.verified).toBe('not_checked');
  });

  it('cite_file: a file the submission writes, or one read at submit, is checked with no snapshot', () => {
    const row = stamped(
      {
        documentId: 'check.retry',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'd/design.md#Approach' },
          { n: 2, status: 'holds', locator: 'src/read.ts:1' },
          { n: 3, status: 'holds', locator: 'src/unread.ts:1' },
        ],
      },
      {
        profile: profile([CHECKLIST]),
        pathExists: null,
        written: [{ path: 'd/design.md', sections: ['Approach'] }],
        contents: new Map([['src/read.ts', FILE]]),
      },
    );
    expect(row?.items?.map((item) => item.verified)).toEqual(['checked', 'checked', 'not_checked']);
  });

  it('quote_line: checked only where the quote was read and matched', () => {
    const row = stamped(
      {
        documentId: 'check.quoted',
        status: 'holds',
        items: [
          { n: 1, status: 'holds', locator: 'src/logger.ts:2 — two' },
          { n: 2, status: 'holds', locator: 'src/unread.ts:2 — two' },
          { n: 3, status: 'holds', locator: 'src/failed.ts:2 — two' },
        ],
      },
      {
        profile: profile([QUOTED]),
        contents: new Map([
          ['src/logger.ts', FILE],
          ['src/failed.ts', null],
        ]),
      },
    );
    expect(row?.items?.map((item) => item.verified)).toEqual([
      'checked',
      'not_checked',
      'not_checked',
    ]);
    // A quote_line row was never checked by its path alone; an item that was makes it checked.
    expect(row?.verified).toBe('checked');
  });

  it('a quote_line row answered whole is checked when its own quote matched', () => {
    const quotedRule = entry({ evidence: 'quote_line' });
    const row = (locator: string) =>
      stamped(
        { documentId: 'rule.logger-only', status: 'holds', locator },
        { profile: profile([quotedRule]), contents: new Map([['src/logger.ts', FILE]]) },
      );
    expect(row('src/logger.ts:3 — three')?.verified).toBe('checked');
    expect(row('src/logger.ts:3 — four')?.verified).toBe('not_checked');
    expect(row('src/logger.ts:3 — three')).not.toHaveProperty('items');
  });
});
