// The item model at the gates that read the documents (verified-review-cycle 4.5): a producer's
// list carrying a `must`, a `judgement`, an `explain` and a `non-blocking` item, attested by the
// real reviewer contracts through the ONE composition the submit gate uses (`judgeGate`,
// `obligationGateFindings`, `outputOf`). The plan's Phase 4 verification: a non-blocking item
// disputed at plan review does not send the plan back. Beside it: a judgement item disputed
// without a checkable `toHold` is refused as blocking, with one it blocks; a must behaves as today.

import type { CompiledDocument, UpstreamConformance } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type {
  LedgerCapable,
  StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  judgeGate,
  obligationGateFindings,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { ledgerFindingObligationIds } from '../../../src/change-requests/core/structured-contract/obligations.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/registry.js';
import { attestationContextFor } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { obligationLedgerFor } from '../../../src/governance/core/obligation-ledger/ledger.js';

registerActivityContracts();

type AnyContract = StructuredContract & LedgerCapable<unknown, unknown>;
const contract = (id: string): AnyContract => getStructuredContract(id);

const MIXED: CompiledDocument = {
  id: 'check.mixed',
  title: 'A mixed checklist',
  description: 'One item of every answered level.',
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
  evidence: 'cite_file',
  delivery: 'inline',
  replaces: [],
  supersededBy: null,
  sourceFile: '_rogo/checklists/mixed.md',
  body: [
    '## Items',
    '',
    '1. **A write says where it lands.** The design names each write.',
    '2. [judgement] **Shared code serves every harness.** A shared file serves two harnesses.',
    '   - To hold: each `files[]` path under `harnesses/acp/` names the harnesses that use it.',
    '3. [explain] **Names say what a thing is.** Files are kebab-case.',
    '4. [non-blocking] **What is worth counting.** The design names the metrics it adds.',
  ].join('\n'),
  bodySections: [],
  statement: '',
  digest: '0123abcd',
};

const LEDGER = obligationLedgerFor([MIXED]);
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

function attestation(producer: string) {
  return attestationContextFor(
    { [producer]: { obligationLedger: LEDGER, documentConformance: ANSWERS } },
    null,
    pathExists,
  );
}

const CHECKABLE = '`apps/api/test/unit/shared-harness.spec.ts` passes at code review';
const PROSE = 'The shared file should serve every harness.';
const NOTE = 'A cost metric would be worth having.';

// The owed rows (1–3), each confirmed unless `disputed` names it, and a dispute of #4 when `note`.
function rows(
  producer: string,
  disputed: Readonly<Record<number, string>>,
  note: boolean,
): UpstreamConformance[] {
  const all = [1, 2, 3, ...(note ? [4] : [])];
  return all.map((n): UpstreamConformance => {
    const obligationId = `check.mixed#${String(n)}`;
    const reason = n === 4 ? NOTE : new Map(Object.entries(disputed)).get(String(n));
    return reason === undefined
      ? {
          activityType: producer,
          documentId: 'check.mixed',
          obligationId,
          assessment: 'confirmed',
          reason: `checked ${obligationId}`,
          ...(n <= 2 && { locator: 'src/a.ts' }),
        }
      : {
          activityType: producer,
          documentId: 'check.mixed',
          obligationId,
          assessment: 'disputed',
          reason,
        };
  });
}

function protocol(activityType: string) {
  return { submittedBy: 'agent' as const, run: { activityType, memberKey: null }, round: 1 };
}

// ── plan review: the full gate ───────────────────────────────────────────────

describe('plan_review@1: a non-blocking item disputed does not send the plan back', () => {
  const subject = contract('plan_review@1');
  const ctx = {
    cycle: 1,
    uncoveredRequirementIds: [],
    requirementIds: [],
    phaseIds: ['P1'],
    documents: { profile: null, pathExists, acceptedDecisionIds: [] },
    attestation: attestation('release_planner'),
    submittedBy: 'agent',
    reviewProtocol: protocol('plan_review_l1'),
    assuranceLevel: 1,
  };
  const payload = (
    verdict: string,
    disputed: Readonly<Record<number, string>>,
    note: boolean,
    comments: { obligationId: string; toHold: string }[] = [],
  ): unknown => {
    const parsed = subject.schema.safeParse({
      verdict,
      acceptedOutOfScope: [],
      documentConformance: [],
      upstreamConformance: rows('release_planner', disputed, note),
      comments: comments.map((comment, index) => ({
        id: `c${String(index + 1)}`,
        kind: 'must_fix',
        phaseId: 'P1',
        comment: ['It fails.'],
        ...comment,
      })),
    });
    expect(parsed.success).toBe(true);
    return parsed.data;
  };
  const codesOf = (p: unknown): string[] => judgeGate(subject, p, ctx)?.codes ?? [];

  it('an approval with the non-blocking item disputed is accepted', () => {
    expect(judgeGate(subject, payload('approve', {}, true), ctx)).toBeNull();
  });

  it('a revise on the non-blocking dispute alone is refused', () => {
    expect(
      codesOf(payload('revise', {}, true, [{ obligationId: 'check.mixed#4', toHold: 'Add it.' }])),
    ).toEqual(
      expect.arrayContaining(['verdict_non_blocking_only', 'blocking_finding_on_non_blocking']),
    );
  });

  it('each refusal names the obligation it is about', () => {
    const refusal = judgeGate(
      subject,
      payload('revise', {}, true, [{ obligationId: 'check.mixed#4', toHold: 'Add it.' }]),
      ctx,
    );
    expect(refusal?.obligationIds).toEqual(['check.mixed#4']);
    const unchecked = judgeGate(
      subject,
      payload('revise', { 2: 'one harness only' }, false, [
        { obligationId: 'check.mixed#2', toHold: PROSE },
      ]),
      ctx,
    );
    expect(unchecked?.obligationIds).toEqual(['check.mixed#2']);
  });

  it('on a send-back for a must, the non-blocking dispute is left off the failed list', () => {
    const sentBack = payload('revise', { 1: 'no write named' }, true, [
      { obligationId: 'check.mixed#1', toHold: 'Name the write.' },
    ]);
    expect(judgeGate(subject, sentBack, ctx)).toBeNull();
    const failed = outputOf(subject, sentBack, ctx).failedList as { obligationId: string }[];
    expect(failed.map((entry) => entry.obligationId)).toEqual(['check.mixed#1']);
  });

  it('a judgement disputed with a prose toHold is refused as blocking', () => {
    expect(
      codesOf(
        payload('revise', { 2: 'one harness only' }, false, [
          { obligationId: 'check.mixed#2', toHold: PROSE },
        ]),
      ),
    ).toEqual(['blocking_finding_judgement_unchecked']);
  });

  it('a judgement disputed with a checkable toHold sends the plan back', () => {
    const sentBack = payload('revise', { 2: 'one harness only' }, false, [
      { obligationId: 'check.mixed#2', toHold: CHECKABLE },
    ]);
    expect(judgeGate(subject, sentBack, ctx)).toBeNull();
    const failed = outputOf(subject, sentBack, ctx).failedList as {
      obligationId: string;
      toHold: string;
    }[];
    expect(failed).toEqual([
      expect.objectContaining({ obligationId: 'check.mixed#2', toHold: CHECKABLE }),
    ]);
  });

  it('a judgement disputed on an approval is refused, as a must is', () => {
    expect(codesOf(payload('approve', { 2: 'one harness only' }, false))).toEqual([
      'verdict_must_send_back',
    ]);
  });

  it('a must disputed with a prose toHold sends the plan back, as today', () => {
    expect(
      judgeGate(
        subject,
        payload('revise', { 1: 'no write named' }, false, [
          { obligationId: 'check.mixed#1', toHold: 'Name the write.' },
        ]),
        ctx,
      ),
    ).toBeNull();
  });

  it('an explain disputed still sends the plan back (no conditional form)', () => {
    expect(codesOf(payload('approve', { 3: 'the name is needed' }, false))).toEqual([
      'verdict_needs_condition',
    ]);
  });
});

// ── detailed-design review: the full gate ────────────────────────────────────

describe('detailed_design_review@1: the same levels at the detailed-design gate', () => {
  const subject = contract('detailed_design_review@1');
  const ctx = {
    revisionId: 1,
    knownSections: ['detailed-design#files'],
    mustAnswerQuestionIds: [],
    adoptedQuestionIds: [],
    documents: { profile: null, pathExists, acceptedDecisionIds: [] },
    attestation: attestation('detailed_design'),
    submittedBy: 'agent',
    reviewProtocol: protocol('detailed_design_review_l1'),
    assuranceLevel: 1,
  };
  const payload = (
    verdict: string,
    disputed: Readonly<Record<number, string>>,
    note: boolean,
    comments: { obligationId: string; toHold: string }[] = [],
  ): unknown => {
    const parsed = subject.schema.safeParse({
      verdict,
      revisionId: 1,
      upstreamConformance: rows('detailed_design', disputed, note),
      comments: comments.map((comment, index) => ({
        id: `c${String(index + 1)}`,
        doc: 'design/detailed-design.md',
        sectionId: 'detailed-design#files',
        kind: 'must_fix',
        comment: ['It fails.'],
        ...comment,
      })),
    });
    expect(parsed.success).toBe(true);
    return parsed.data;
  };
  const codesOf = (p: unknown): string[] => judgeGate(subject, p, ctx)?.codes ?? [];

  it('an approval with the non-blocking item disputed is accepted', () => {
    expect(judgeGate(subject, payload('approve', {}, true), ctx)).toBeNull();
  });

  it('a judgement with a prose toHold is refused; with a checkable one it sends the detail back', () => {
    expect(
      codesOf(
        payload('revise', { 2: 'one harness only' }, false, [
          { obligationId: 'check.mixed#2', toHold: PROSE },
        ]),
      ),
    ).toEqual(['blocking_finding_judgement_unchecked']);
    expect(
      judgeGate(
        subject,
        payload('revise', { 2: 'one harness only' }, false, [
          { obligationId: 'check.mixed#2', toHold: '`claim:k3` is restated' },
        ]),
        ctx,
      ),
    ).toBeNull();
  });

  it('a must_fix naming the non-blocking item is refused', () => {
    expect(
      codesOf(
        payload('revise', { 1: 'no write named' }, true, [
          { obligationId: 'check.mixed#1', toHold: 'Name the write.' },
          { obligationId: 'check.mixed#4', toHold: 'Add the metric.' },
        ]),
      ),
    ).toEqual(['blocking_finding_on_non_blocking']);
  });
});

// ── the developer's gates: code review and the final review ─────────────────

describe.each([
  {
    id: 'code_review@1',
    approve: 'approve',
    sendBack: 'revise',
    build: (verdict: string, attestations: UpstreamConformance[]) => ({
      verdict,
      upstreamConformance: attestations,
      findings: [],
    }),
  },
  {
    id: 'cr_review@1',
    approve: 'approved',
    sendBack: 'rejected',
    build: (verdict: string, attestations: UpstreamConformance[]) => ({
      decision: verdict,
      upstreamConformance: attestations,
      issues: [],
    }),
  },
])('$id: a disputed non-blocking item never sends the work back', (reviewer) => {
  const subject = contract(reviewer.id);
  const ctx = { attestation: attestation('developer'), submittedBy: 'agent' };
  const codes = (verdict: string, disputed: Readonly<Record<number, string>>, note: boolean) =>
    obligationGateFindings(
      subject,
      reviewer.build(verdict, rows('developer', disputed, note)),
      ctx,
    ).map((finding) => finding.code);

  it('approves with it disputed', () => {
    expect(codes(reviewer.approve, {}, true)).toEqual([]);
  });

  it('refuses a send-back on it alone, naming it', () => {
    expect(codes(reviewer.sendBack, {}, true)).toEqual(['verdict_non_blocking_only']);
    const [finding] = obligationGateFindings(
      subject,
      reviewer.build(reviewer.sendBack, rows('developer', {}, true)),
      ctx,
    );
    expect(finding?.obligationIds).toEqual(['check.mixed#4']);
    expect(
      ledgerFindingObligationIds({
        rule: 'verdict_non_blocking_only',
        verdict: reviewer.sendBack,
        ids: ['check.mixed#4'],
        allowed: [reviewer.approve],
      }),
    ).toEqual(['check.mixed#4']);
  });

  it('a disputed judgement or must still sends the work back', () => {
    expect(codes(reviewer.approve, { 2: 'one harness only' }, false)).toEqual([
      'verdict_must_send_back',
    ]);
    expect(codes(reviewer.approve, { 1: 'no write named' }, false)).toEqual([
      'verdict_must_send_back',
    ]);
  });
});
