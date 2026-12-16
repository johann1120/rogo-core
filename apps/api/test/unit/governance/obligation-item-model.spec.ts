// The item model (verified-review-cycle 4.5): a `judgement` item — blocking only through a finding
// whose `toHold` a later check can test — and a `non-blocking` one — answered, never blocking.
// Pinned here on the pure parts: the syntax (tags, frontmatter `level`) through the extractor and
// the item lint, what a checkable `toHold` is, the verdict the ledger rule holds a reviewer to by
// level, and the review protocol's rule on blocking findings. The contracts' gates are pinned in
// `change-requests/item-model-gates.spec.ts`.

import type { CompiledDocument, UpstreamConformance } from '@rogo/api-schemas';
import { documentFrontmatterSchema, OBLIGATION_LEVELS } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { ProtocolFinding } from '../../../src/change-requests/core/review-protocol/deliveries.js';
import { reviewProtocolRule } from '../../../src/change-requests/core/review-protocol/rule.js';
import type { DocumentProfile } from '../../../src/governance/core/document-driven-governance/profile.js';
import { renderDocumentsSection } from '../../../src/governance/core/document-driven-governance/render.js';
import {
  attestationContextFor,
  owedAttestations,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  obligationDigest,
  obligationsOf,
} from '../../../src/governance/core/obligation-ledger/extract.js';
import { lintObligationItems } from '../../../src/governance/core/obligation-ledger/item-lint.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { obligationLevelOn } from '../../../src/governance/core/obligation-ledger/level.js';
import type {
  ObligationGateContext,
  ReviewFindingRef,
  VerdictPolicy,
} from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  ledgerContextOf,
  obligationLedgerRule,
  renderObligationLedgerFinding,
} from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  checkableTargetsOf,
  checkableToHold,
  statedToHold,
} from '../../../src/governance/core/obligation-ledger/to-hold.js';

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
    body: '## Items\n\n1. **One holds.** One.',
    bodySections: [],
    statement: '',
    digest: '0123abcd',
    ...overrides,
  };
}

// A blocking checklist with one item of every answered level: a determinable `must`, a
// `judgement` stating its condition, an `explain` and a `non-blocking` one.
const MIXED = doc({
  id: 'check.mixed',
  body: [
    '## Items',
    '',
    '1. **A write says where it lands.** The design names each write.',
    '2. [judgement] **Shared code serves every harness.** A shared file serves two harnesses.',
    '   - To hold: each `files[]` path under `harnesses/acp/` names the harnesses that use it.',
    '3. [explain] **Names say what a thing is.** Files are kebab-case.',
    '4. [non-blocking] **What is worth counting.** The design names the metrics it adds.',
  ].join('\n'),
});

describe('the syntax: level tags and frontmatter `level`', () => {
  it('lists five levels, strongest first', () => {
    expect(OBLIGATION_LEVELS).toEqual([
      'must',
      'judgement',
      'explain',
      'non-blocking',
      'guideline',
    ]);
  });

  it('an item tag sets its level, and the level is in its digest', () => {
    const obligations = obligationsOf(MIXED);
    expect(obligations.map((o) => [o.id, o.level])).toEqual([
      ['check.mixed#1', 'must'],
      ['check.mixed#2', 'judgement'],
      ['check.mixed#3', 'explain'],
      ['check.mixed#4', 'non-blocking'],
    ]);
    for (const o of obligations) expect(o.digest).toBe(obligationDigest(o.id, o.level, o.text));
  });

  it('frontmatter `level` sets every untagged item, and a rule statement', () => {
    const list = doc({
      id: 'arch.nb',
      kind: 'architecture',
      level: 'non-blocking',
      body: '## Summary\n\nS.\n\n## Constraints\n\n1. **A.** a.\n2. [must] **B.** b.',
    });
    expect(obligationsOf(list).map((o) => o.level)).toEqual(['non-blocking', 'must']);
    const rule = doc({
      id: 'rule.judged',
      kind: 'rule',
      level: 'judgement',
      body: '## Statement\n\nThe state is kept.\n\nTo hold: `src/state.spec.ts` keeps it.',
    });
    expect(obligationsOf(rule).map((o) => o.level)).toEqual(['judgement']);
  });

  it('a draft binds nothing, whatever its tags or `level` say', () => {
    expect(
      obligationsOf({ ...MIXED, status: 'draft', level: 'judgement' }).map((o) => o.level),
    ).toEqual(['guideline', 'guideline', 'guideline', 'guideline']);
  });

  it('a document without the new syntax keeps its levels and digests', () => {
    const old = doc({ id: 'check.old', body: '## Items\n\n1. **A.** a.\n2. [explain] **B.** b.' });
    const obligations = obligationsOf(old);
    expect(obligations.map((o) => o.level)).toEqual(['must', 'explain']);
    expect(obligations.map((o) => o.digest)).toEqual([
      obligationDigest('check.old#1', 'must', '**A.** a.'),
      obligationDigest('check.old#2', 'explain', '**B.** b.'),
    ]);
  });

  it('frontmatter `level` parses as one of the two new levels, and refuses anything else', () => {
    const base = {
      id: 'rule.x',
      title: 'X',
      description: 'X.',
      kind: 'rule',
      concerns: ['process'],
      activities: { designer: 'x' },
    };
    expect(documentFrontmatterSchema.parse({ ...base, level: 'judgement' }).level).toBe(
      'judgement',
    );
    expect(documentFrontmatterSchema.parse({ ...base, level: 'non-blocking' }).level).toBe(
      'non-blocking',
    );
    expect(documentFrontmatterSchema.parse(base).level).toBeUndefined();
    for (const level of ['must', 'explain', 'guideline', 'judgment', 'advisory']) {
      expect(documentFrontmatterSchema.safeParse({ ...base, level }).success).toBe(false);
    }
  });
});

// A rule whose statement is a `judgement` (frontmatter `level`).
function judgedRule(statement: string): CompiledDocument {
  return doc({
    id: 'rule.r',
    kind: 'rule',
    level: 'judgement',
    body: `## Statement\n\n${statement}`,
  });
}

describe('the lint accepts the new syntax and refuses malformed', () => {
  it('accepts a judgement item that states its condition, and a non-blocking item', () => {
    expect(lintObligationItems(MIXED)).toEqual({ errors: [], warnings: [] });
  });

  it('refuses a judgement item that states no `To hold:` condition', () => {
    const bare = doc({
      body: '## Items\n\n1. [judgement] **Every crash point has a recovery.** Each one does.',
    });
    const { errors } = lintObligationItems(bare);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('`check.sample#1` is a judgement');
    expect(errors[0]).toContain('To hold:');
  });

  it('refuses a judgement rule statement without its condition, accepts one with it', () => {
    expect(lintObligationItems(judgedRule('The state is kept.')).errors).toHaveLength(1);
    expect(
      lintObligationItems(judgedRule('The state is kept.\nTo hold: `src/a.spec.ts` keeps it.'))
        .errors,
    ).toEqual([]);
  });

  it('refuses a misspelt level tag, naming the level meant', () => {
    for (const [tag, meant] of [
      ['judgment', 'judgement'],
      ['nonblocking', 'non-blocking'],
      ['Judgement', 'judgement'],
    ] as const) {
      const { errors } = lintObligationItems(doc({ body: `## Items\n\n1. [${tag}] **A.** a.` }));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(`unknown tag [${tag}]`);
      expect(errors[0]).toContain(`did you mean [${meant}]?`);
    }
  });

  it('refuses two level tags on one item', () => {
    const two = doc({
      body: '## Items\n\n1. [judgement] [non-blocking] **A.** a.\n   - To hold: `src/a.ts`.',
    });
    expect(lintObligationItems(two).errors).toEqual([
      expect.stringContaining('carries 2 level tags ([judgement] [non-blocking])'),
    ]);
  });

  it('warns on frontmatter `level` on a reference or an info document', () => {
    const reference = doc({ kind: 'reference', severity: 'info', level: 'non-blocking' });
    expect(lintObligationItems(reference).warnings).toEqual([
      expect.stringContaining('on a reference document'),
    ]);
    const info = doc({ severity: 'info', level: 'non-blocking' });
    expect(lintObligationItems(info).warnings).toEqual([
      expect.stringContaining('on an info document'),
    ]);
  });
});

describe('a toHold a later check can test', () => {
  it('names a repository file or a claim, in backticks', () => {
    expect(checkableToHold('`apps/api/test/unit/x.spec.ts` exists and passes at code review')).toBe(
      true,
    );
    expect(checkableToHold('The entry for `harnesses/acp/AcpSession.ts:12` names two')).toBe(true);
    expect(checkableToHold('`design/detailed-design.md#Side effects` lists the row')).toBe(true);
    expect(checkableToHold('`src/a.spec.ts — rejects twice` passes')).toBe(true);
    expect(checkableToHold('`claim:k3` is restated')).toBe(true);
    expect(checkableTargetsOf('`src/a.ts` and `claim:k1`, then `src/a.ts`')).toEqual([
      'src/a.ts',
      'claim:k1',
    ]);
  });

  it('prose alone, a bare word or a command is not checkable', () => {
    expect(checkableToHold('Every crash point has a recovery.')).toBe(false);
    expect(checkableToHold('src/a.ts is fixed')).toBe(false);
    expect(checkableToHold('`recovery` is added')).toBe(false);
    expect(checkableToHold('`pnpm check` passes')).toBe(false);
    expect(checkableToHold(null)).toBe(false);
  });

  it('reads the condition a judgement obligation states', () => {
    expect(statedToHold('**A.** a.\n  - To hold: `src/a.spec.ts` keeps it.')).toBe(
      '`src/a.spec.ts` keeps it.',
    );
    expect(statedToHold('The state is kept. To hold: a spec keeps it.')).toBe('a spec keeps it.');
    expect(statedToHold('**A.** a.\n  - To hold:')).toBeNull();
    expect(statedToHold('Nothing to hold: here.')).toBeNull();
  });
});

// ── the reviewer, against a producer's list with every level ───────────────

const PROFILE: DocumentProfile = {
  schemaVersion: 1,
  profileDigest: 'p',
  warnings: [],
  entries: [{ ...MIXED, matchedBy: ['solution_architect'] }],
};
const LEDGER = obligationLedgerFor(PROFILE.entries);
const pathExists = (relPath: string): boolean => relPath === 'src/a.ts';
const ANSWERS = [
  {
    documentId: 'check.mixed',
    status: 'holds',
    items: [
      { n: 1, status: 'holds', locator: 'src/a.ts' },
      { n: 2, status: 'holds', locator: 'src/a.ts' },
      { n: 3, status: 'not_followed', reason: 'the stored name is kept' },
      { n: 4, status: 'not_applicable', reason: 'no metric is added' },
    ],
  },
];

function reviewerContext(): ObligationGateContext {
  return ledgerContextOf({
    attestation: attestationContextFor(
      { solution_architect: { obligationLedger: LEDGER, documentConformance: ANSWERS } },
      null,
      pathExists,
    ),
    submittedBy: 'agent',
  });
}

const DESIGN_POLICY: VerdictPolicy = {
  approving: ['approve'],
  conditional: 'approve_with_conditions',
  sendBack: ['revise'],
};
const PLAN_POLICY: VerdictPolicy = {
  approving: ['approve'],
  sendBack: ['revise'],
  exempt: ['defer', 'hold', 'kill'],
};

function row(n: number, disputed?: string): UpstreamConformance {
  const obligationId = `check.mixed#${String(n)}`;
  return disputed === undefined
    ? {
        activityType: 'solution_architect',
        documentId: 'check.mixed',
        obligationId,
        assessment: 'confirmed',
        reason: `checked ${obligationId}`,
        ...(n <= 2 && { locator: 'src/a.ts' }),
      }
    : {
        activityType: 'solution_architect',
        documentId: 'check.mixed',
        obligationId,
        assessment: 'disputed',
        reason: disputed,
      };
}

// The owed rows (1–3), each confirmed unless `disputed` names it; `extra` appended.
function rows(disputed: Readonly<Record<number, string>> = {}, extra: UpstreamConformance[] = []) {
  const reasons = new Map(Object.entries(disputed));
  return [...[1, 2, 3].map((n) => row(n, reasons.get(String(n)))), ...extra];
}

function finding(obligationId: string, toHold: string): ReviewFindingRef {
  return { id: 'c1', blocking: true, obligationId, toHold, anchor: 'design#approach' };
}

function ledgerCodes(
  attestations: readonly UpstreamConformance[],
  verdict: string,
  findings: readonly ReviewFindingRef[] = [],
  policy: VerdictPolicy = PLAN_POLICY,
): string[] {
  return obligationLedgerRule({
    context: reviewerContext(),
    reviewer: { attestations, findings, verdict, policy },
  }).map((f) => f.rule);
}

describe('what a reviewer owes by level', () => {
  it('owes a row for every must, judgement and explain — never a non-blocking one', () => {
    expect(owedAttestations(reviewerContext().attestation).map((o) => o.id)).toEqual([
      'check.mixed#1',
      'check.mixed#2',
      'check.mixed#3',
    ]);
    expect(ledgerCodes(rows(), 'approve')).toEqual([]);
  });

  it('may file a row on a non-blocking item; a guideline is still refused', () => {
    expect(ledgerCodes(rows({}, [row(4, 'the metric is worth having')]), 'approve')).toEqual([]);
    expect(ledgerCodes(rows({}, [row(4)]), 'approve')).toEqual([]);
  });

  it('reads the level a finding names off the lists', () => {
    const { producers } = reviewerContext().attestation;
    expect(obligationLevelOn(producers, 'check.mixed#2')).toBe('judgement');
    expect(obligationLevelOn(producers, 'check.mixed#4', 'solution_architect')).toBe(
      'non-blocking',
    );
    expect(obligationLevelOn(producers, 'check.mixed#4', 'developer')).toBeNull();
    expect(obligationLevelOn(producers, 'check.other#1')).toBeNull();
  });
});

describe('a disputed non-blocking item never sends the work back', () => {
  const note = row(4, 'the metric is worth having');

  it('the review approves with it disputed', () => {
    expect(ledgerCodes(rows({}, [note]), 'approve')).toEqual([]);
    expect(ledgerCodes(rows({}, [note]), 'approve', [], DESIGN_POLICY)).toEqual([]);
  });

  it('a send-back on it alone is refused', () => {
    const findings = obligationLedgerRule({
      context: reviewerContext(),
      reviewer: {
        attestations: rows({}, [note]),
        findings: [],
        verdict: 'revise',
        policy: PLAN_POLICY,
      },
    });
    expect(findings.map((f) => f.rule)).toEqual(['verdict_non_blocking_only']);
    const [only] = findings;
    expect(only === undefined ? '' : renderObligationLedgerFinding(only)).toContain(
      'A non-blocking item never sends the work back',
    );
  });

  it('beside a disputed must, it is owed no finding on the send-back', () => {
    expect(
      ledgerCodes(rows({ 1: 'no write named' }, [note]), 'revise', [
        finding('check.mixed#1', 'Name the write.'),
      ]),
    ).toEqual([]);
  });
});

describe('a judgement item blocks as a must does — through its finding', () => {
  it('disputed on an approval: refused, as a must is', () => {
    expect(ledgerCodes(rows({ 2: 'one harness only' }), 'approve')).toEqual([
      'verdict_must_send_back',
    ]);
  });

  it('disputed on a send-back without a finding: refused', () => {
    expect(ledgerCodes(rows({ 2: 'one harness only' }), 'revise')).toEqual([
      'dispute_without_blocking_finding',
    ]);
  });

  it('disputed on a send-back with its finding: accepted by the ledger', () => {
    expect(
      ledgerCodes(rows({ 2: 'one harness only' }), 'revise', [
        finding('check.mixed#2', '`harnesses/acp/AcpSession.ts` names both harnesses'),
      ]),
    ).toEqual([]);
  });
});

describe('determinable must items behave as today', () => {
  it('a disputed must sends the work back, with its finding', () => {
    expect(ledgerCodes(rows({ 1: 'no write named' }), 'approve')).toEqual([
      'verdict_must_send_back',
    ]);
    expect(
      ledgerCodes(rows({ 1: 'no write named' }), 'revise', [
        finding('check.mixed#1', 'Name the write.'),
      ]),
    ).toEqual([]);
  });

  it('a disputed explain takes a condition at design review, a send-back at plan review', () => {
    expect(ledgerCodes(rows({ 3: 'needed' }), 'approve', [], DESIGN_POLICY)).toEqual([
      'verdict_needs_condition',
    ]);
    expect(ledgerCodes(rows({ 3: 'needed' }), 'approve')).toEqual(['verdict_needs_condition']);
  });
});

// ── the review protocol's rule on blocking findings, by level ──────────────

function protocolCodes(found: readonly Partial<ProtocolFinding>[]): string[] {
  const { producers } = reviewerContext().attestation;
  return reviewProtocolRule({
    context: {
      submittedBy: 'agent',
      run: { activityType: 'detailed_design_review_l1', memberKey: null },
      round: 1,
    },
    reviewer: {
      findings: found.map((entry, index) => ({
        id: `c${String(index + 1)}`,
        anchor: 'design#approach',
        text: 'x',
        blocking: true,
        ...entry,
      })),
      levelOf: (f) =>
        f.obligationId === undefined ? null : obligationLevelOn(producers, f.obligationId),
    },
  }).map((f) => f.rule);
}

describe('a reviewer blocks only on a failed rule or a checkable judgement', () => {
  it('a judgement disputed without a checkable toHold is refused as blocking', () => {
    expect(
      protocolCodes([{ obligationId: 'check.mixed#2', toHold: 'It should be shared.' }]),
    ).toEqual(['blocking_finding_judgement_unchecked']);
  });

  it('a judgement with a checkable toHold blocks', () => {
    expect(
      protocolCodes([
        { obligationId: 'check.mixed#2', toHold: '`apps/api/test/unit/shared.spec.ts` passes' },
      ]),
    ).toEqual([]);
    expect(
      protocolCodes([{ obligationId: 'check.mixed#2', toHold: '`claim:k3` is restated' }]),
    ).toEqual([]);
  });

  it('a judgement with no toHold at all is the toHold rule, not repeated', () => {
    expect(protocolCodes([{ obligationId: 'check.mixed#2' }])).toEqual([
      'blocking_finding_without_to_hold',
    ]);
  });

  it('a blocking finding on a non-blocking item is refused', () => {
    expect(protocolCodes([{ obligationId: 'check.mixed#4', toHold: 'Add the metric.' }])).toEqual([
      'blocking_finding_on_non_blocking',
    ]);
  });

  it('a must keeps its prose toHold, as today', () => {
    expect(protocolCodes([{ obligationId: 'check.mixed#1', toHold: 'Name the write.' }])).toEqual(
      [],
    );
  });

  it('without the levels, no level rule runs', () => {
    expect(
      reviewProtocolRule({
        context: { submittedBy: 'agent', run: { activityType: 'x', memberKey: null }, round: 1 },
        reviewer: {
          findings: [
            {
              id: 'c1',
              anchor: null,
              text: 'x',
              blocking: true,
              obligationId: 'check.mixed#4',
              toHold: 'x',
            },
          ],
        },
      }),
    ).toEqual([]);
  });
});

// A reviewer's profile: no documents of its own, the producer's list to attest.
function reviewerProfile(ledger: typeof LEDGER): DocumentProfile {
  return { ...PROFILE, entries: [], ledgersOwed: [{ activityType: 'solution_architect', ledger }] };
}

describe('the rendered list says what the new levels mean only where one appears', () => {
  it('heads and instructs a list with them', () => {
    const doer = renderDocumentsSection(
      { ...PROFILE, rowsOwed: true },
      'solution_architect',
      'designer',
    );
    expect(doer).toContain('1 must · 1 judgement · 1 explain · 1 non-blocking · 0 guideline.');
    expect(doer).toContain('- `judgement`: answered as a `must` is');
    expect(doer).toContain('- `non-blocking`: answered as an `explain` is.');
    const reviewer = renderDocumentsSection(
      reviewerProfile(LEDGER),
      'design_review_l1',
      'reviewer',
    );
    expect(reviewer).toContain('A `judgement` obligation is attested like a `must`');
    expect(reviewer).toContain('A `non-blocking` obligation is owed no row.');
  });

  it('a list without them is headed and instructed as before', () => {
    const old = obligationLedgerFor([doc({ id: 'check.old', body: '## Items\n\n1. **A.** a.' })]);
    const reviewer = renderDocumentsSection(reviewerProfile(old), 'design_review_l1', 'reviewer');
    expect(reviewer).toContain('1 must · 0 explain · 0 guideline.');
    expect(reviewer).not.toContain('judgement');
    expect(reviewer).not.toContain('non-blocking');
  });
});
