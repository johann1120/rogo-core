// The obligation ledger's rule (design-review-convergence 7.3–7.6), on its own: what a doer owes
// per obligation, what a reviewer owes per obligation on its producer's stamped list, the verdict
// that follows from its disputes, and who is exempt. Pure throughout; the per-contract adapters
// are pinned in `change-requests/obligation-ledger-contracts.spec.ts`.

import type { CompiledDocument, DocumentConformance, UpstreamConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import {
  attestationContextFor,
  producersOf,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  cannedAttestations,
  cannedObligationAnswers,
} from '../../../src/governance/core/obligation-ledger/canned.js';
import type { CitablePath } from '../../../src/governance/core/obligation-ledger/citable.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import type {
  ObligationGateContext,
  ReviewerSubmission,
  ReviewFindingRef,
  SubmittedBy,
  VerdictPolicy,
} from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  ledgerContextOf,
  obligationLedgerRule,
  renderObligationLedgerFinding,
} from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import { sectionsOf } from '../../../src/shared/core/domain/citation/index.js';

function doc(overrides: Partial<CompiledDocument>): CompiledDocument {
  return {
    id: 'check.sample',
    title: 'A sample document',
    description: 'A test document.',
    kind: 'checklist',
    status: 'active',
    concerns: ['process'],
    activities: { designer: 'Walk every item.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: [],
    excludePaths: [],
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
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

// A blocking checklist (two musts, unscoped), an advisory standard (two explains, scoped to
// `src`, no evidence asked), a blocking rule (one must, `#1`) and an info reference.
const CHECK = doc({ id: 'check.harness', body: '## Items\n\n1. Launch profile.\n2. Id set.' });
const STD = doc({
  id: 'std.naming',
  kind: 'standard',
  severity: 'advisory',
  evidence: 'none',
  paths: ['src'],
  body: '## Summary\n\nNames.\n\n## Conventions\n\n1. Kebab files.\n2. Verb functions.\n3. [guideline] Short names.',
});
const RULE = doc({
  id: 'rule.logger',
  kind: 'rule',
  modality: 'must',
  body: '## Statement\n\nRuntime output goes through the logger.',
});
const REF = doc({ id: 'ref.notes', kind: 'reference', severity: 'info', body: '## Notes\n\nx' });

const ENTRIES = [CHECK, STD, RULE, REF];
const PROFILE: DocumentProfile = {
  schemaVersion: 1,
  profileDigest: 'p',
  warnings: [],
  entries: ENTRIES.map((entry) => ({ ...entry, matchedBy: ['solution_architect'] })),
};
const LEDGER = obligationLedgerFor(PROFILE.entries);
const EXISTS = new Set(['src/a.ts', 'src/b.ts']);
const pathExists = (relPath: string): boolean => EXISTS.has(relPath);

function doerContext(submittedBy: SubmittedBy = 'agent'): ObligationGateContext {
  return ledgerContextOf({
    documents: { profile: PROFILE, pathExists, acceptedDecisionIds: ['dec-1'] },
    submittedBy,
  });
}

const ANSWERED: DocumentConformance[] = [
  {
    documentId: 'check.harness',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: 'src/a.ts' },
      { n: 2, status: 'not_applicable', reason: 'no id change' },
    ],
  },
  {
    documentId: 'std.naming',
    status: 'holds',
    items: [
      { n: 1, status: 'holds' },
      { n: 2, status: 'not_followed', reason: 'the stored name is kept' },
    ],
  },
  { documentId: 'rule.logger', status: 'holds', locator: 'src/b.ts' },
];

function waived(decisionId: string): DocumentConformance {
  return { documentId: 'check.harness', status: 'waived', decisionId };
}

function notApplicable(documentId: string): DocumentConformance {
  return { documentId, status: 'not_applicable', reason: 'outside src' };
}

// The answers with one document's row replaced.
function withRow(
  replacement: DocumentConformance,
  rows: readonly DocumentConformance[] = ANSWERED,
): DocumentConformance[] {
  return rows.map((row) => (row.documentId === replacement.documentId ? replacement : row));
}

const RENDERED_DESIGN = '_rogo/change-requests/CR-7-x/design/design.md';

// The answers with check.harness#1 citing `locator`.
function citingHarness(locator: string): DocumentConformance[] {
  return withRow({
    documentId: 'check.harness',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator },
      { n: 2, status: 'not_applicable', reason: 'no id change' },
    ],
  });
}

function doerCodes(rows: DocumentConformance[], citablePaths?: CitablePath[]): string[] {
  return obligationLedgerRule({
    context: doerContext(),
    doer: { rows, ...(citablePaths !== undefined && { citablePaths }) },
  }).map((finding) => finding.rule);
}

describe('the doer answers every must and explain obligation (7.3)', () => {
  it('a complete answer passes', () => {
    expect(doerCodes(ANSWERED)).toEqual([]);
  });

  it('a document that owes something without a row is refused, its obligations re-emitted', () => {
    const findings = obligationLedgerRule({
      context: doerContext(),
      doer: { rows: ANSWERED.filter((row) => row.documentId !== 'std.naming') },
    });
    expect(findings).toEqual([
      {
        rule: 'doc_rows_missing',
        entries: [
          {
            id: 'std.naming',
            owed: [
              { id: 'std.naming#1', level: 'explain', text: 'Kebab files.' },
              { id: 'std.naming#2', level: 'explain', text: 'Verb functions.' },
            ],
          },
        ],
      },
    ]);
    // An info reference owes nothing and is never asked for.
    const [missing] = findings;
    expect(missing === undefined ? '' : renderObligationLedgerFinding(missing)).toContain(
      'std.naming#2 [explain]',
    );
  });

  it('a missing item answer is refused (holds owes every owed item)', () => {
    const rows = ANSWERED.map((row) =>
      row.documentId === 'check.harness' ? { ...row, items: row.items?.slice(0, 1) } : row,
    );
    const findings = obligationLedgerRule({ context: doerContext(), doer: { rows } });
    expect(findings).toEqual([
      {
        rule: 'obligation_answer_missing',
        owed: [{ id: 'check.harness#2', level: 'must', text: 'Id set.' }],
      },
    ]);
  });

  it('a guideline is listed and owed nothing', () => {
    // std.naming#3 is a guideline: no item for it is demanded.
    expect(LEDGER.obligations.find((o) => o.id === 'std.naming#3')?.level).toBe('guideline');
    expect(doerCodes(ANSWERED)).toEqual([]);
  });

  it('a waiver citing an accepted decision covers its items; an uncited one is refused', () => {
    expect(doerCodes(withRow(waived('dec-1')))).toEqual([]);
    expect(doerCodes(withRow(waived('dec-9')))).toEqual(['doc_waiver_uncited']);
  });

  it('a scoped document not_applicable with a reason covers its items; an unscoped one cannot', () => {
    expect(doerCodes(withRow(notApplicable('std.naming')))).toEqual([]);
    expect(doerCodes(withRow(notApplicable('check.harness')))).toEqual([
      'doc_not_applicable_unscoped',
    ]);
  });

  it('an item may be not_applicable with a reason; without a reason it is refused', () => {
    const rows = ANSWERED.map((row) =>
      row.documentId === 'check.harness'
        ? {
            ...row,
            items: [
              { n: 1, status: 'not_applicable' as const },
              { n: 2, status: 'not_applicable' as const, reason: 'no id change' },
            ],
          }
        : row,
    );
    expect(doerCodes(rows)).toEqual(['obligation_reason_missing']);
  });

  it('a must is never not_followed', () => {
    const rows = ANSWERED.map((row) =>
      row.documentId === 'check.harness'
        ? {
            ...row,
            items: [
              { n: 1, status: 'holds' as const, locator: 'src/a.ts' },
              { n: 2, status: 'not_followed' as const, reason: 'later' },
            ],
          }
        : row,
    );
    expect(doerCodes(rows)).toEqual(['obligation_must_not_followed']);
  });

  it('missing evidence and a citation that does not resolve are refused, every finding at once', () => {
    const rows = withRow(
      {
        documentId: 'check.harness',
        status: 'holds',
        items: [
          { n: 1, status: 'holds' },
          { n: 2, status: 'holds', locator: 'src/gone.ts:3' },
        ],
      },
      withRow({ documentId: 'rule.logger', status: 'holds' }),
    );
    expect(doerCodes(rows)).toEqual([
      'doc_locator_missing',
      'obligation_evidence_missing',
      'obligation_citation_missing',
    ]);
  });

  it('a file the submission itself creates is citable', () => {
    const rows = ANSWERED.map((row) =>
      row.documentId === 'rule.logger' ? { ...row, locator: 'src/new.ts' } : row,
    );
    expect(doerCodes(rows)).toEqual(['doc_citation_missing']);
    expect(doerCodes(rows, ['./src/new.ts'])).toEqual([]);
  });

  describe('a document the submission renders is citable, by its sections (7.7)', () => {
    const DESIGN = RENDERED_DESIGN;
    const RENDERED: CitablePath[] = [{ path: DESIGN, sections: ['Approach', 'Side effects'] }];
    const citing = citingHarness;

    it('the file and a section it renders resolve — by its heading or its slug', () => {
      expect(doerCodes(citing(DESIGN), RENDERED)).toEqual([]);
      expect(doerCodes(citing(`${DESIGN}#Side effects`), RENDERED)).toEqual([]);
      expect(doerCodes(citing(`./${DESIGN}#side-effects`), RENDERED)).toEqual([]);
      // Not rendered by this submit, not on disk: refused, with the files it may cite.
      const findings = obligationLedgerRule({
        context: doerContext(),
        doer: { rows: citing(`${DESIGN}#Side effects`) },
      });
      expect(findings.map((finding) => finding.rule)).toEqual(['obligation_citation_missing']);
    });

    it('a section the file does not render is refused, naming the sections it does', () => {
      const findings = obligationLedgerRule({
        context: doerContext(),
        doer: { rows: citing(`${DESIGN}#Harness impact`), citablePaths: RENDERED },
      });
      expect(findings).toEqual([
        {
          rule: 'citation_section_missing',
          items: [
            {
              id: 'check.harness#1',
              locator: `${DESIGN}#Harness impact`,
              sections: ['Approach', 'Side effects'],
            },
          ],
        },
      ]);
      const [finding] = findings;
      expect(finding === undefined ? '' : renderObligationLedgerFinding(finding)).toContain(
        'its sections: Approach, Side effects',
      );
    });

    it('a section of a file whose bytes the gate does not hold is not checked', () => {
      expect(doerCodes(citing('src/a.ts#anything'))).toEqual([]);
      expect(doerCodes(citing('src/new.ts#anything'), ['src/new.ts'])).toEqual([]);
    });

    // one-citation-reader-and-shared-helpers 4.1 (D2a, D2b): a section of a file on disk is read
    // off the bytes the gate read at submit, CRLF included, as the judge reads it.
    it('a section of a file on disk, read at submit, is checked', () => {
      const context = ledgerContextOf({
        documents: {
          profile: PROFILE,
          pathExists,
          contents: new Map([['docs/arch.md', '# Arch\r\n\r\n## Layers\r\n\r\nThree.\r\n']]),
          acceptedDecisionIds: ['dec-1'],
        },
      });
      const codes = (locator: string): string[] =>
        obligationLedgerRule({ context, doer: { rows: citing(locator) } }).map(
          (finding) => finding.rule,
        );
      expect(codes('docs/arch.md#Layers')).toEqual([]);
      expect(codes('docs/arch.md#Missing')).toEqual(['citation_section_missing']);
      // The `#` title names the document, not a section of it (D3).
      expect(codes('docs/arch.md#Arch')).toEqual(['citation_section_missing']);
    });

    it('resolves with no worktree snapshot, and its sections are still checked', () => {
      const context = ledgerContextOf({
        documents: { profile: PROFILE, pathExists: null, acceptedDecisionIds: [] },
      });
      const codes = (locator: string): string[] =>
        obligationLedgerRule({
          context,
          doer: { rows: citing(locator), citablePaths: RENDERED },
        }).map((finding) => finding.rule);
      expect(codes(`${DESIGN}#Approach`)).toEqual([]);
      expect(codes(`${DESIGN}#Nowhere`)).toEqual(['citation_section_missing']);
    });

    // in-session-doer-validation 1.3 — a line of the rendered document is read off its content.
    it('a path:line into the rendered document is checked against the content it renders', () => {
      const rendered: CitablePath[] = [
        {
          path: DESIGN,
          sections: ['Approach', 'Side effects'],
          content: '# Design\n\n## Approach\n\nOne.\n',
        },
      ];
      const codes = (locator: string): string[] =>
        obligationLedgerRule({
          context: doerContext(),
          doer: { rows: citing(locator), citablePaths: rendered },
        }).map((finding) => finding.rule);
      expect(codes(`${DESIGN}:5`)).toEqual([]);
      expect(codes(`${DESIGN}:6`)).toEqual(['citation_line_out_of_range']);
    });

    it('a citation-missing denial offers the files the submit writes', () => {
      const findings = obligationLedgerRule({
        context: doerContext(),
        doer: { rows: citing('design.md#Side effects'), citablePaths: RENDERED },
      });
      const [finding] = findings;
      expect(finding?.rule).toBe('obligation_citation_missing');
      expect(finding === undefined ? '' : renderObligationLedgerFinding(finding)).toContain(
        `or one this submit writes: ${DESIGN} (a section as \`path#Heading\`)`,
      );
    });
  });

  describe('citable.ts', () => {
    // 4.4: a rendered document's sections are read off its content by the citation reader.
    it('reads ## and deeper headings outside fences, closing hashes dropped', () => {
      const markdown = [
        '# Design — CR-1',
        '## Approach',
        'text',
        '```',
        '## not a heading',
        '```',
        '### Side effects ##',
        '####### too deep',
        '##no space',
      ].join('\n');
      expect(sectionsOf('d/design.md', markdown).map((section) => section.name)).toEqual([
        'Approach',
        'Side effects',
      ]);
    });
  });

  it('an item for an obligation the document does not have is refused', () => {
    const rows = ANSWERED.map((row) =>
      row.documentId === 'std.naming'
        ? { ...row, items: [...(row.items ?? []), { n: 9, status: 'holds' as const }] }
        : row,
    );
    expect(doerCodes(rows)).toEqual(['obligation_unknown_item']);
  });

  it('no documents delivered: nothing owed', () => {
    const context = ledgerContextOf({});
    expect(obligationLedgerRule({ context, doer: { rows: [] } })).toEqual([]);
  });

  it('the canned answer meets the rule', () => {
    expect(doerCodes(cannedObligationAnswers(doerContext()))).toEqual([]);
  });
});

// ── the reviewer ────────────────────────────────────────────────────────────

const PRODUCER = 'solution_architect';
const PRIOR = {
  [PRODUCER]: { obligationLedger: LEDGER, documentConformance: ANSWERED },
} as const;

function reviewerContext(submittedBy: SubmittedBy = 'agent'): ObligationGateContext {
  return ledgerContextOf({
    attestation: attestationContextFor(PRIOR, null, pathExists),
    submittedBy,
  });
}

const OWED_IDS = LEDGER.obligations.filter((o) => o.level !== 'guideline').map((o) => o.id);

// Where a reviewer looked, per producer `holds` answer that cites (in-session-doer-validation
// 6.1): the producer's own locator, echoed. `std.naming#1` holds with no evidence kind — nothing
// to cite on either side.
const LOOKED_AT: ReadonlyMap<string, string> = new Map([
  ['check.harness#1', 'src/a.ts'],
  ['rule.logger#1', 'src/b.ts'],
]);

// Every owed obligation confirmed with a reason (and, on a `holds`, a locator) — or disputed
// with the reason given.
function attest(disputed: Readonly<Record<string, string>> = {}): UpstreamConformance[] {
  const reasons = new Map(Object.entries(disputed));
  return OWED_IDS.map((id) => {
    const reason = reasons.get(id);
    const locator = LOOKED_AT.get(id);
    return {
      documentId: id.slice(0, id.indexOf('#')),
      obligationId: id,
      activityType: PRODUCER,
      ...(reason === undefined
        ? {
            assessment: 'confirmed' as const,
            reason: `checked the producer's answer to ${id}`,
            ...(locator !== undefined && { locator }),
          }
        : { assessment: 'disputed' as const, reason }),
    };
  });
}

// A row with neither a reason nor a locator — as every confirm was before 6.1.
function withoutEvidence(row: UpstreamConformance): UpstreamConformance {
  return {
    documentId: row.documentId,
    activityType: row.activityType,
    assessment: row.assessment,
    ...(row.obligationId !== undefined && { obligationId: row.obligationId }),
  };
}

const WITH_CONDITIONAL: VerdictPolicy = {
  approving: ['approve'],
  conditional: 'approve_with_conditions',
  sendBack: ['revise'],
};
const NO_CONDITIONAL: VerdictPolicy = {
  approving: ['approve'],
  sendBack: ['revise'],
  exempt: ['defer'],
};

// The blocking finding a send-back gives each obligation it disputes (obligation-list-review 1.2):
// naming it, with toHold and an anchor.
function blockingFor(...ids: string[]): ReviewFindingRef[] {
  return ids.map((obligationId, index) => ({
    id: `c${String(index + 1)}`,
    blocking: true,
    obligationId,
    toHold: `Answer ${obligationId} in the work.`,
    anchor: 'design#approach',
  }));
}

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}

function reviewerCodes(
  submission: Partial<ReviewerSubmission>,
  submittedBy: SubmittedBy = 'agent',
): string[] {
  return obligationLedgerRule({
    context: reviewerContext(submittedBy),
    reviewer: {
      attestations: attest(),
      findings: [],
      verdict: 'approve',
      policy: WITH_CONDITIONAL,
      ...submission,
    },
  }).map((finding) => finding.rule);
}

describe('the reviewer attests the producer list, per obligation (7.4)', () => {
  it('every owed obligation confirmed and an approval passes', () => {
    expect(reviewerCodes({})).toEqual([]);
  });

  it('a missing attestation is refused, a guideline attested is refused, a per-document row is refused', () => {
    const rows = attest().slice(1);
    expect(reviewerCodes({ attestations: rows })).toEqual(['attestation_missing']);
    const guideline: UpstreamConformance = {
      documentId: 'std.naming',
      obligationId: 'std.naming#3',
      activityType: PRODUCER,
      assessment: 'confirmed',
    };
    expect(reviewerCodes({ attestations: [...attest(), guideline] })).toEqual([
      'attestation_not_owed',
    ]);
    const perDocument: UpstreamConformance = {
      documentId: 'check.harness',
      activityType: PRODUCER,
      assessment: 'confirmed',
    };
    expect(reviewerCodes({ attestations: [...attest(), perDocument] })).toEqual([
      'attestation_per_obligation',
    ]);
  });

  it('an obligation the list does not have is unknown; a duplicate is refused', () => {
    const unknown: UpstreamConformance = {
      documentId: 'check.harness',
      obligationId: 'check.harness#7',
      activityType: PRODUCER,
      assessment: 'confirmed',
    };
    expect(reviewerCodes({ attestations: [...attest(), unknown] })).toEqual([
      'attestation_unknown',
    ]);
    expect(reviewerCodes({ attestations: [...attest(), ...attest().slice(0, 1)] })).toEqual([
      'attestation_duplicate',
    ]);
  });

  it('a dispute needs a reason', () => {
    const rows = attest().map((row) =>
      row.obligationId === 'check.harness#1'
        ? { ...withoutEvidence(row), assessment: 'disputed' as const }
        : row,
    );
    expect(
      reviewerCodes({
        attestations: rows,
        verdict: 'revise',
        findings: blockingFor('check.harness#1'),
      }),
    ).toEqual(['attestation_reason_missing']);
  });

  // in-session-doer-validation 6.1: a confirm carries its own evidence.
  it('a confirm needs a reason, and a confirmed holds a locator of its own', () => {
    const bare = attest().map((row) => withoutEvidence(row));
    expect(reviewerCodes({ attestations: bare })).toEqual([
      'attestation_confirm_reason_missing',
      'attestation_confirm_locator_missing',
    ]);
    const unlocated = attest().map((row) =>
      row.obligationId === 'rule.logger#1' ? { ...withoutEvidence(row), reason: 'looked' } : row,
    );
    expect(reviewerCodes({ attestations: unlocated })).toEqual([
      'attestation_confirm_locator_missing',
    ]);
  });

  it('a confirmed whose citation names a section is checked by its path', () => {
    const prior = withRow({
      documentId: 'check.harness',
      status: 'holds',
      items: [
        { n: 1, status: 'holds', locator: 'src/a.ts#Side effects' },
        { n: 2, status: 'not_applicable', reason: 'no id change' },
      ],
    });
    const priors = { [PRODUCER]: { obligationLedger: LEDGER, documentConformance: prior } };
    const context = ledgerContextOf({
      attestation: attestationContextFor(priors, null, pathExists),
    });
    const findings = obligationLedgerRule({
      context,
      reviewer: {
        attestations: attest(),
        findings: [],
        verdict: 'approve',
        policy: WITH_CONDITIONAL,
      },
    });
    expect(findings).toEqual([]);
  });

  it('confirming an answer whose citation no longer resolves is refused (stale locator)', () => {
    const context = ledgerContextOf({
      attestation: attestationContextFor(PRIOR, null, (relPath) => relPath === 'src/b.ts'),
    });
    const findings = obligationLedgerRule({
      context,
      reviewer: {
        attestations: attest(),
        findings: [],
        verdict: 'approve',
        policy: WITH_CONDITIONAL,
      },
    });
    expect(findings).toEqual([
      {
        rule: 'attestation_stale_locator',
        rows: [
          {
            activityType: PRODUCER,
            documentId: 'check.harness',
            obligationId: 'check.harness#1',
            locator: 'src/a.ts',
          },
        ],
      },
    ]);
  });

  it('a list whose digest is not the one the prompt rendered is refused', () => {
    const context = ledgerContextOf({
      attestation: {
        ...attestationContextFor(PRIOR, null, pathExists),
        shown: { [PRODUCER]: 'ffffffffffffffff' },
      },
    });
    const codes = obligationLedgerRule({
      context,
      reviewer: {
        attestations: attest(),
        findings: [],
        verdict: 'approve',
        policy: WITH_CONDITIONAL,
      },
    }).map((finding) => finding.rule);
    expect(codes).toEqual(['attestation_ledger_mismatch']);
  });

  it('the canned attestation meets the rule', () => {
    expect(reviewerCodes({ attestations: cannedAttestations(reviewerContext()) })).toEqual([]);
  });
});

describe('the verdict follows the disputes (7.5)', () => {
  const MUST = { 'check.harness#1': 'the launch profile is not named' };
  const EXPLAIN = { 'std.naming#2': 'the old name is not needed' };

  it('a disputed must on an approving verdict is refused; on a send-back it passes', () => {
    expect(reviewerCodes({ attestations: attest(MUST), verdict: 'approve' })).toEqual([
      'verdict_must_send_back',
    ]);
    expect(
      reviewerCodes({ attestations: attest(MUST), verdict: 'approve_with_conditions' }),
    ).toEqual(['verdict_must_send_back']);
    expect(
      reviewerCodes({
        attestations: attest(MUST),
        verdict: 'revise',
        findings: blockingFor('check.harness#1'),
      }),
    ).toEqual([]);
  });

  it('a disputed explain takes the conditional verdict, a condition naming it', () => {
    expect(
      reviewerCodes({
        attestations: attest(EXPLAIN),
        verdict: 'revise',
        findings: blockingFor('std.naming#2'),
      }),
    ).toEqual(['verdict_needs_condition']);
    expect(
      reviewerCodes({
        attestations: attest(EXPLAIN),
        verdict: 'approve_with_conditions',
        conditions: [{ id: 'cond-1' }],
      }),
    ).toEqual(['condition_names_no_obligation']);
    expect(
      reviewerCodes({
        attestations: attest(EXPLAIN),
        verdict: 'approve_with_conditions',
        conditions: [{ id: 'cond-1', obligationId: 'std.naming#2' }],
      }),
    ).toEqual([]);
  });

  it('a disputed explain sends the work back where the contract has no conditional', () => {
    const policy = NO_CONDITIONAL;
    expect(reviewerCodes({ attestations: attest(EXPLAIN), verdict: 'approve', policy })).toEqual([
      'verdict_needs_condition',
    ]);
    expect(
      reviewerCodes({
        attestations: attest(EXPLAIN),
        verdict: 'revise',
        policy,
        findings: blockingFor('std.naming#2'),
      }),
    ).toEqual([]);
  });

  it('nothing disputed: only an approving verdict', () => {
    expect(reviewerCodes({ verdict: 'revise' })).toEqual(['verdict_without_dispute']);
    expect(reviewerCodes({ verdict: 'approve_with_conditions' })).toEqual([
      'verdict_without_dispute',
    ]);
  });

  // final-review-sends-fixes-to-developer 1.3: a reason the gate itself recorded (a functional area
  // finding) sends the work back with nothing disputed, and a blocking finding may name it.
  it('nothing disputed but a send-back reason: a send-back passes, naming the reason', () => {
    const reasons = [
      {
        obligationId: 'functional-area:functional_area_off_list',
        producer: 'developer',
        reason: 'off the list',
        files: ['src/a.ts'],
      },
    ];
    const codes = (submission: Partial<ReviewerSubmission>): string[] =>
      obligationLedgerRule({
        context: { ...reviewerContext(), sendBackReasons: reasons },
        reviewer: {
          attestations: attest(),
          findings: [],
          verdict: 'approve',
          policy: WITH_CONDITIONAL,
          ...submission,
        },
      }).map((finding) => finding.rule);
    expect(
      codes({
        verdict: 'revise',
        findings: blockingFor('functional-area:functional_area_off_list'),
      }),
    ).toEqual([]);
    expect(codes({ verdict: 'approve' })).toEqual([]);
    // Another blocking id is still not disputed.
    expect(codes({ verdict: 'revise', findings: blockingFor('check.harness#1') })).toEqual([
      'blocking_finding_not_disputed',
    ]);
    // Without the reason the same send-back is refused.
    expect(reviewerCodes({ verdict: 'revise' })).toEqual(['verdict_without_dispute']);
  });

  it('ledgerContextOf carries send-back reasons only when there are some', () => {
    const attestation = attestationContextFor(PRIOR, null, pathExists);
    expect(ledgerContextOf({ attestation, sendBackReasons: [] }).sendBackReasons).toBeUndefined();
    const reason = { obligationId: 'x:y', producer: 'developer', reason: 'r', files: [] };
    expect(ledgerContextOf({ attestation, sendBackReasons: [reason] }).sendBackReasons).toEqual([
      reason,
    ]);
  });

  it('an exempt verdict is unconstrained', () => {
    expect(
      reviewerCodes({ attestations: attest(MUST), verdict: 'defer', policy: NO_CONDITIONAL }),
    ).toEqual([]);
    expect(reviewerCodes({ verdict: 'defer', policy: NO_CONDITIONAL })).toEqual([]);
  });
});

function defect(basis: 'obligation' | 'requirement' | 'regression', id = 'd1'): ReviewFindingRef {
  return {
    id,
    blocking: true,
    toHold: 'An empty id is refused before normalize runs.',
    anchor: 'src/a.ts:5',
    relevance: { basis },
  };
}

describe('a defect no obligation describes blocks on its own evidence', () => {
  it('sends the work back with every obligation confirmed and nothing disputed', () => {
    for (const basis of ['requirement', 'regression'] as const) {
      expect(
        reviewerCodes({ defectsBlock: true, verdict: 'revise', findings: [defect(basis)] }),
      ).toEqual([]);
    }
  });

  it('cannot be approved over, though every obligation holds', () => {
    const findings = obligationLedgerRule({
      context: reviewerContext(),
      reviewer: {
        attestations: attest(),
        findings: [defect('regression')],
        verdict: 'approve',
        policy: WITH_CONDITIONAL,
        defectsBlock: true,
      },
    });
    expect(findings).toEqual([
      {
        rule: 'verdict_with_open_defect',
        verdict: 'approve',
        findingIds: ['d1'],
        allowed: [...WITH_CONDITIONAL.sendBack],
      },
    ]);
    expect(renderObligationLedgerFinding(must(findings[0]))).toContain('the work goes back');
  });

  it('stands beside a real dispute without a second dispute of its own', () => {
    expect(
      reviewerCodes({
        defectsBlock: true,
        verdict: 'revise',
        attestations: attest({ 'check.harness#1': 'missing' }),
        findings: [...blockingFor('check.harness#1'), defect('requirement', 'd2')],
      }),
    ).toEqual([]);
  });

  it('refuses a blocking finding with neither an obligation nor its own basis', () => {
    for (const unsupported of [{ id: 'd1', blocking: true }, defect('obligation')]) {
      const findings = obligationLedgerRule({
        context: reviewerContext(),
        reviewer: {
          attestations: attest(),
          findings: [unsupported],
          verdict: 'revise',
          policy: WITH_CONDITIONAL,
          defectsBlock: true,
        },
      });
      expect(findings.map((finding) => finding.rule)).toEqual([
        'verdict_without_dispute',
        'blocking_finding_off_list',
      ]);
      const texts = findings.map((finding) => renderObligationLedgerFinding(finding));
      expect(texts[0]).toContain('file a blocking finding for a defect in this change');
      expect(texts[1]).toContain('basis `requirement` or `regression`');
    }
  });

  it('is refused as before for a reviewer whose contract takes no defects', () => {
    const findings = obligationLedgerRule({
      context: reviewerContext(),
      reviewer: {
        attestations: attest(),
        findings: [defect('regression')],
        verdict: 'revise',
        policy: WITH_CONDITIONAL,
      },
    });
    expect(findings).toEqual([
      { rule: 'verdict_without_dispute', verdict: 'revise', allowed: ['approve'] },
      { rule: 'blocking_finding_off_list', findingIds: ['d1'] },
    ]);
    expect(renderObligationLedgerFinding(must(findings[1]))).toContain('or drop the finding');
  });
});

describe('a blocking finding names a disputed obligation (7.6)', () => {
  it('without an obligation it is refused — not on the list: name the obligation it fails, or drop it', () => {
    const findings = obligationLedgerRule({
      context: reviewerContext(),
      reviewer: {
        attestations: attest({ 'check.harness#1': 'missing' }),
        findings: [
          { id: 'c0', blocking: true },
          { id: 'c9', blocking: false },
          ...blockingFor('check.harness#1'),
        ],
        verdict: 'revise',
        policy: WITH_CONDITIONAL,
      },
    });
    expect(findings).toEqual([{ rule: 'blocking_finding_off_list', findingIds: ['c0'] }]);
    const [offList] = findings;
    const text = offList === undefined ? '' : renderObligationLedgerFinding(offList);
    expect(text).toContain('or drop the finding');
    expect(text).not.toMatch(/question|suggestion/);
  });

  it('naming an obligation it did not dispute is refused; naming a disputed one passes', () => {
    const base = {
      attestations: attest({ 'check.harness#1': 'missing' }),
      verdict: 'revise',
      policy: WITH_CONDITIONAL,
    };
    expect(
      reviewerCodes({
        ...base,
        findings: [
          ...blockingFor('check.harness#1'),
          { id: 'c9', blocking: true, obligationId: 'rule.logger#1' },
        ],
      }),
    ).toEqual(['blocking_finding_not_disputed']);
    expect(reviewerCodes({ ...base, findings: blockingFor('check.harness#1') })).toEqual([]);
  });

  it('the refusals say to dispute the obligation a concern fails, or drop it — never a question or a suggestion', () => {
    const texts = [
      { rule: 'verdict_without_dispute' as const, verdict: 'revise', allowed: ['approve'] },
      { rule: 'blocking_finding_off_list' as const, findingIds: ['c1'] },
      {
        rule: 'blocking_finding_not_disputed' as const,
        findings: [{ id: 'c1', obligationId: 'rule.logger#1' }],
      },
    ].map((finding) => renderObligationLedgerFinding(finding));
    for (const text of texts) {
      expect(text).not.toMatch(/question|suggestion/);
      expect(text).toMatch(/drop/);
    }
  });
});

describe('every dispute on a send-back has its blocking finding (obligation-list-review 1.2)', () => {
  const base = {
    attestations: attest({ 'check.harness#1': 'missing', 'rule.logger#1': 'printed' }),
    verdict: 'revise',
    policy: WITH_CONDITIONAL,
  };
  const rule = (findings: ReviewFindingRef[], submittedBy: SubmittedBy = 'agent') =>
    obligationLedgerRule({
      context: reviewerContext(submittedBy),
      reviewer: { ...base, findings },
    });

  it('a disputed obligation with no blocking finding is refused, naming it', () => {
    const found = rule(blockingFor('check.harness#1'));
    expect(found).toEqual([
      {
        rule: 'dispute_without_blocking_finding',
        disputes: [
          {
            activityType: PRODUCER,
            obligationId: 'rule.logger#1',
            needs: 'finding',
            ambiguous: false,
          },
        ],
      },
    ]);
    const [only] = found;
    const text = only === undefined ? '' : renderObligationLedgerFinding(only);
    expect(text).toContain('`rule.logger#1` (solution_architect) has no blocking finding');
    expect(text).toContain('or withdraw the dispute');
  });

  it('a non-blocking comment does not carry a dispute', () => {
    const [nonBlocking] = blockingFor('rule.logger#1');
    expect(
      rule([...blockingFor('check.harness#1'), { ...must(nonBlocking), blocking: false }]).map(
        (finding) => finding.rule,
      ),
    ).toEqual(['dispute_without_blocking_finding']);
  });

  it('its finding says what would make it hold, and where', () => {
    const [harness, logger] = blockingFor('check.harness#1', 'rule.logger#1');
    const noHold = { ...must(harness), toHold: '  ' };
    const nowhere = { ...must(logger), anchor: null };
    expect(rule([noHold, nowhere])).toEqual([
      {
        rule: 'dispute_without_blocking_finding',
        disputes: [
          {
            activityType: PRODUCER,
            obligationId: 'check.harness#1',
            needs: 'to_hold',
            ambiguous: false,
          },
          {
            activityType: PRODUCER,
            obligationId: 'rule.logger#1',
            needs: 'anchor',
            ambiguous: false,
          },
        ],
      },
    ]);
    // A contract whose findings carry no anchor (a final review's issue) is asked for none.
    const unanchored: ReviewFindingRef = {
      id: must(logger).id,
      blocking: true,
      obligationId: 'rule.logger#1',
      toHold: 'Answer rule.logger#1 in the work.',
    };
    expect(rule([must(harness), unanchored])).toEqual([]);
  });

  it('every dispute with its finding passes; a person is exempt', () => {
    expect(rule(blockingFor('check.harness#1', 'rule.logger#1'))).toEqual([]);
    expect(rule([], 'person')).toEqual([]);
  });

  it('only a send-back owes them: an exempt verdict owes none', () => {
    expect(
      obligationLedgerRule({
        context: reviewerContext(),
        reviewer: { ...base, verdict: 'defer', policy: NO_CONDITIONAL, findings: [] },
      }),
    ).toEqual([]);
  });

  // A code review attests the design's, the plan's and the developer's lists: the same id on two
  // of them joins by (activityType, obligationId).
  describe('an id on more than one list attested', () => {
    const DEVELOPER = 'developer@phase-1';
    const twoLists = (): ObligationGateContext =>
      ledgerContextOf({
        attestation: attestationContextFor(
          {
            [PRODUCER]: { obligationLedger: LEDGER, documentConformance: ANSWERED },
            [DEVELOPER]: { obligationLedger: LEDGER, documentConformance: ANSWERED },
          },
          null,
          pathExists,
        ),
      });
    const attestBoth = (): UpstreamConformance[] => [
      ...attest(),
      ...attest({ 'rule.logger#1': 'printed' }).map((row) => ({
        ...row,
        activityType: DEVELOPER,
      })),
    ];
    const judge = (findings: ReviewFindingRef[]) =>
      obligationLedgerRule({
        context: twoLists(),
        reviewer: {
          attestations: attestBoth(),
          findings,
          verdict: 'revise',
          policy: NO_CONDITIONAL,
        },
      });
    const [logger] = blockingFor('rule.logger#1');

    it('a finding that names no producer joins no dispute', () => {
      const found = judge([must(logger)]);
      expect(found).toEqual([
        {
          rule: 'dispute_without_blocking_finding',
          disputes: [
            {
              activityType: DEVELOPER,
              obligationId: 'rule.logger#1',
              needs: 'finding',
              ambiguous: true,
            },
          ],
        },
      ]);
      const [only] = found;
      expect(only === undefined ? '' : renderObligationLedgerFinding(only)).toContain(
        `names activityType \`${DEVELOPER}\``,
      );
    });

    it("naming the disputing producer joins; naming the other one is the other list's, not disputed", () => {
      expect(judge([{ ...must(logger), activityType: DEVELOPER }])).toEqual([]);
      expect(judge([{ ...must(logger), activityType: PRODUCER }]).map((f) => f.rule)).toEqual([
        'blocking_finding_not_disputed',
        'dispute_without_blocking_finding',
      ]);
    });
  });
});

describe("a person's verdict is exempt from 7.5 and 7.6", () => {
  it('no verdict rule, no blocking-finding rule, no attestation owed', () => {
    expect(
      reviewerCodes(
        { attestations: [], verdict: 'revise', findings: [{ id: 'c1', blocking: true }] },
        'person',
      ),
    ).toEqual([]);
  });

  // Plan Q9 (undecided): a person's confirm is held to what it was before 6.1.
  it("a person's confirm needs no reason and no locator", () => {
    const bare = attest().map((row) => withoutEvidence(row));
    expect(reviewerCodes({ attestations: bare }, 'person')).toEqual([]);
  });

  it('what a person does attest is still checked', () => {
    const row: UpstreamConformance = {
      documentId: 'check.harness',
      obligationId: 'check.harness#1',
      activityType: PRODUCER,
      assessment: 'disputed',
    };
    expect(reviewerCodes({ attestations: [row], verdict: 'revise' }, 'person')).toEqual([
      'attestation_reason_missing',
    ]);
  });
});

describe('a producer from before the ledger is attested per blocking row, as before', () => {
  const LEGACY = {
    release_planner: {
      documentConformance: [
        {
          documentId: 'rule.logger',
          status: 'holds',
          locator: 'src/b.ts',
          severity: 'blocking',
          evidence: 'cite_file',
        },
      ],
    },
  };
  const context = ledgerContextOf({
    attestation: attestationContextFor(LEGACY, null, pathExists),
  });
  const run = (attestations: UpstreamConformance[], verdict: string): string[] =>
    obligationLedgerRule({
      context,
      reviewer: { attestations, findings: [], verdict, policy: NO_CONDITIONAL },
    }).map((finding) => finding.rule);

  it('owes the blocking row, refuses a dispute on an approval, holds no verdict rule', () => {
    expect(producersOf(LEGACY)[0]?.ledger).toBeNull();
    expect(run([], 'approve')).toEqual(['attestation_missing']);
    const disputed: UpstreamConformance = {
      documentId: 'rule.logger',
      activityType: 'release_planner',
      assessment: 'disputed',
      reason: 'console.log at src/b.ts:3',
    };
    expect(run([disputed], 'approve')).toEqual(['attestation_disputed_on_approve']);
    // No list to dispute: the verdict is not held to one.
    const confirmed: UpstreamConformance = {
      documentId: 'rule.logger',
      activityType: 'release_planner',
      assessment: 'confirmed',
      reason: 'src/b.ts routes every write through the logger',
      locator: 'src/b.ts',
    };
    expect(run([confirmed], 'revise')).toEqual([]);
  });
});
