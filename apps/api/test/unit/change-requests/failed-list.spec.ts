import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// The failed list (_plans/obligation-list-review-and-scoped-revision.md, 2.1, 2.2, 2.5): a failed
// round names every rejection — a reviewer's disputed obligations, a failed verification, a
// person's comments — and the producer's revise turn is handed that list and shown it.

import { describe, expect, it, vi } from 'vitest';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { crReviewContract } from '../../../src/change-requests/core/activities/cr-reviewer/contract.js';
import {
  type CrReviewGateContext,
  functionalAreaReasons,
} from '../../../src/change-requests/core/activities/cr-reviewer/gate.js';
import { submitReviewSchema } from '../../../src/change-requests/core/activities/cr-reviewer/schema.js';
import type { StructuredOutput } from '../../../src/change-requests/core/domain/activity-output.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import {
  type FailedEntry,
  failedEntryIds,
  failedListOfRound,
  filesNamedIn,
  personFailedEntries,
  type ReviewerFailedInput,
  renderFailedList,
  reviewerFailedEntries,
  SENT_BACK_WITHOUT_COMMENTS,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  findingOrigin,
  validFindingOrigin,
} from '../../../src/change-requests/core/review-protocol/finding-projection.js';
import { failedBoundsOf } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import {
  type AttestsObligations,
  findingHandoffRefusal,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/obligations.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { formatFailures } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import type { HumanStepResolver } from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import type { ObligationGateContext } from '../../../src/governance/core/obligation-ledger/obligation-ledger-rule.js';

// ── a reviewer's disputes ───────────────────────────────────────────────────

const DESIGN_LIST = {
  producer: 'solution_architect',
  digest: 'd-design',
  obligationIds: ['std.api#1', 'std.api#2', 'std.api#3'],
};

function findingInput(): ReviewerFailedInput {
  const shared = {
    blocking: true,
    obligationId: 'std.api#2',
    target: 'src/a.ts',
    anchor: 'src/a.ts:4',
    files: ['src/a.ts'],
  };
  return {
    findingReviewId: 'review:1',
    reviewer: 'code_review_l1',
    producers: [DESIGN_LIST],
    deliveryRecordIds: { solution_architect: 'delivery-1' },
    attestations: [
      {
        activityType: 'solution_architect',
        obligationId: 'std.api#2',
        assessment: 'disputed',
        reason: 'Two defects',
      },
    ],
    findings: [
      { ...shared, id: 'a', text: 'Alias ignored', toHold: 'Check aliases' },
      {
        ...shared,
        id: 'b',
        text: 'Host not tested',
        toHold: 'Test host list',
        files: ['src/a.ts', 'test/a.ts', 'src/a.ts'],
      },
      { ...shared, id: 'note', blocking: false, text: 'Follow up later' },
    ],
  };
}

describe('origin-bound handoff', () => {
  it('admits exactly the answerable set and refuses excess before output', () => {
    const input = findingInput();
    const seed = input.findings.at(0);
    if (seed === undefined) throw new Error('missing blocker');
    const findings = Array.from({ length: 101 }, (_, i) => ({ ...seed, id: `f${String(i)}` }));
    const entries = reviewerFailedEntries({ ...input, findings: findings.slice(0, 100) });
    expect(new Set(failedEntryIds(entries))).toEqual(
      new Set(findings.slice(0, 100).map((finding) => findingOrigin('review:1', finding.id).id)),
    );
    expect(() => reviewerFailedEntries({ ...input, findings })).toThrow('At most 100 blockers');
  });

  it('keeps both remedies, one per finding in either order, and the union of their file bounds', () => {
    const input = findingInput();
    const entries = reviewerFailedEntries(input);
    expect(entries).toMatchObject([
      {
        findingId: 'a',
        problem: 'Alias ignored',
        toHold: 'Check aliases',
        deliveryRecordId: 'delivery-1',
      },
      {
        findingId: 'b',
        problem: 'Host not tested',
        toHold: 'Test host list',
        files: ['src/a.ts', 'test/a.ts'],
      },
    ]);
    expect(failedEntryIds(entries)).toEqual(['finding:review%3A1:a', 'finding:review%3A1:b']);
    const reverse = reviewerFailedEntries({ ...input, findings: input.findings.toReversed() });
    expect(entries).toEqual(reverse.toReversed());
    expect(
      failedBoundsOf({ partsAt: (anchor) => [anchor.split(':')[0] ?? ''] }, entries, {}, []).work,
    ).toEqual(['src/a.ts', 'test/a.ts']);
    expect(renderFailedList(entries)).toContain('Host not tested');
    const repeated = reviewerFailedEntries({
      ...input,
      findingReviewId: 'review:2',
      reviewer: 'code_review_l2',
    });
    expect(failedEntryIds(repeated)).not.toContain(failedEntryIds(entries).at(0));
    const first = entries.at(0);
    if (first?.source !== 'reviewer') throw new Error('missing reviewer');
    expect(validFindingOrigin(first)).toBe(true);
    expect(validFindingOrigin({ ...first, findingId: 'foreign' })).toBe(false);
  });

  it('joins two producers only by their declared bindings and rejects ambiguous, missing and duplicate ids', () => {
    const input = findingInput();
    const [a, b] = input.findings;
    if (!a || !b) throw new Error('missing fixtures');
    const mixed: ReviewerFailedInput = {
      ...input,
      producers: [...input.producers, { ...DESIGN_LIST, producer: 'developer' }],
      attestations: [
        ...input.attestations,
        { activityType: 'developer', assessment: 'disputed', obligationId: 'std.api#2' },
      ],
    };
    expect(() => reviewerFailedEntries(mixed)).toThrow('exactly one producer');
    const entries = reviewerFailedEntries({
      ...mixed,
      findings: [
        { ...a, activityType: 'solution_architect' },
        { ...b, activityType: 'developer' },
      ],
    });
    expect(entries).toMatchObject([
      { producer: 'solution_architect', findingId: 'a' },
      { producer: 'developer', findingId: 'b' },
    ]);
    expect(() => reviewerFailedEntries({ ...input, findings: [] })).toThrow('Missing blocking');
    expect(() => reviewerFailedEntries({ ...input, findings: [a, a] })).toThrow('unique');
    expect(() =>
      reviewerFailedEntries({ ...input, findings: [{ ...a, activityType: 'foreign' }] }),
    ).toThrow('exactly one producer');
    expect(() => reviewerFailedEntries({ ...input, findings: [{ ...b, toHold: '' }] })).toThrow(
      'acceptance condition',
    );
  });

  it('links a recurrence only to an owed origin under the same producer and obligation', () => {
    const input = findingInput();
    const previous = findingOrigin('review:0', 'b').id;
    const findings = input.findings.map((finding) => ({ ...finding, predecessor: previous }));
    expect(() => reviewerFailedEntries({ ...input, findings })).toThrow('foreign predecessor');
    const entries = reviewerFailedEntries({
      ...input,
      findings,
      owedRows: [{ id: previous, producer: 'solution_architect', obligationId: 'std.api#2' }],
    });
    expect(entries.at(0)).toMatchObject({
      origin: { predecessor: previous, recordId: 'review:1' },
    });
  });
});

describe('reviewerFailedEntries', () => {
  it('pins the legacy loss of one of two remedies for the same file and obligation', () => {
    const entries = reviewerFailedEntries({
      reviewer: 'design_review_l2',
      producers: [DESIGN_LIST],
      deliveryRecordIds: { solution_architect: 'rec-design-1' },
      attestations: [
        {
          activityType: 'solution_architect',
          obligationId: 'std.api#2',
          assessment: 'disputed',
          reason: 'Two failures',
        },
      ],
      findings: ['Check aliases', 'Test host list'].map((toHold, index) => ({
        id: String(index),
        blocking: true,
        obligationId: 'std.api#2',
        files: ['src/a.ts'],
        target: 'file src/a.ts',
        toHold,
      })),
    });
    expect(entries.map((entry) => entry.source === 'reviewer' && entry.toHold)).toEqual([
      'Check aliases',
    ]);
  });
  it('a review disputing two obligations yields exactly those two, with reason and toHold', () => {
    const entries = reviewerFailedEntries({
      reviewer: 'design_review_l2',
      attestations: [
        { activityType: 'solution_architect', obligationId: 'std.api#1', assessment: 'confirmed' },
        {
          activityType: 'solution_architect',
          obligationId: 'std.api#2',
          assessment: 'disputed',
          reason: 'The retry bound is not stated.',
        },
        {
          activityType: 'solution_architect',
          obligationId: 'std.api#3',
          assessment: 'disputed',
          reason: 'No rollback order.',
        },
      ],
      findings: [
        {
          id: 'c1',
          blocking: true,
          obligationId: 'std.api#2',
          toHold: 'State the bound: three attempts.',
          anchor: 'design/design.md#retries',
        },
        {
          id: 'c2',
          blocking: true,
          obligationId: 'std.api#3',
          toHold: 'List drain, flip, verify in order.',
          anchor: 'design/design.md#rollback',
        },
        // Not blocking: never the finding a dispute is handed with.
        { id: 'c3', blocking: false, obligationId: 'std.api#3', toHold: 'ignored', anchor: 'x' },
      ],
      producers: [DESIGN_LIST],
      deliveryRecordIds: { solution_architect: 'rec-design-1' },
    });
    expect(entries).toEqual([
      {
        source: 'reviewer',
        reviewer: 'design_review_l2',
        producer: 'solution_architect',
        obligationId: 'std.api#2',
        ledgerDigest: 'd-design',
        deliveryRecordId: 'rec-design-1',
        reason: 'The retry bound is not stated.',
        toHold: 'State the bound: three attempts.',
        anchor: 'design/design.md#retries',
        findingId: 'c1',
      },
      {
        source: 'reviewer',
        reviewer: 'design_review_l2',
        producer: 'solution_architect',
        obligationId: 'std.api#3',
        ledgerDigest: 'd-design',
        deliveryRecordId: 'rec-design-1',
        reason: 'No rollback order.',
        toHold: 'List drain, flip, verify in order.',
        anchor: 'design/design.md#rollback',
        findingId: 'c2',
      },
    ]);
  });

  it('the same obligation id on two producers stays two entries, each with its own finding', () => {
    const entries = reviewerFailedEntries({
      reviewer: 'code_review_l2',
      attestations: [
        {
          activityType: 'solution_architect',
          obligationId: 'std.api#1',
          assessment: 'disputed',
          reason: 'The design no longer holds: the diff drops the bound.',
        },
        {
          activityType: 'developer@phase-1',
          obligationId: 'std.api#1',
          assessment: 'disputed',
          reason: 'The code retries without a bound.',
        },
      ],
      findings: [
        {
          id: 'f1',
          blocking: true,
          obligationId: 'std.api#1',
          activityType: 'developer@phase-1',
          toHold: 'Stop after three attempts.',
          anchor: 'src/retry.ts:14',
        },
        {
          id: 'f2',
          blocking: true,
          obligationId: 'std.api#1',
          activityType: 'solution_architect',
          toHold: 'Keep the bound the design states.',
          anchor: 'src/retry.ts:3',
        },
      ],
      producers: [
        DESIGN_LIST,
        { producer: 'developer@phase-1', digest: 'd-dev', obligationIds: ['std.api#1'] },
      ],
      deliveryRecordIds: { developer: 'rec-dev-2', 'developer@phase-1': 'rec-dev-2' },
    });
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.source === 'reviewer' && entry.producer)).toEqual([
      'solution_architect',
      'developer@phase-1',
    ]);
    expect(entries.at(0)).toMatchObject({
      obligationId: 'std.api#1',
      ledgerDigest: 'd-design',
      // The upstream producer's delivery is not in this gate.
      deliveryRecordId: null,
      findingId: 'f2',
      toHold: 'Keep the bound the design states.',
    });
    expect(entries.at(1)).toMatchObject({
      obligationId: 'std.api#1',
      ledgerDigest: 'd-dev',
      deliveryRecordId: 'rec-dev-2',
      findingId: 'f1',
      toHold: 'Stop after three attempts.',
      anchor: 'src/retry.ts:14',
    });
  });

  it('a finding naming no producer joins only where one list carries the id', () => {
    const shared = reviewerFailedEntries({
      reviewer: 'code_review_l2',
      attestations: [
        { activityType: 'solution_architect', obligationId: 'std.api#1', assessment: 'disputed' },
      ],
      findings: [{ id: 'f1', blocking: true, obligationId: 'std.api#1', toHold: 'hold it' }],
      producers: [
        DESIGN_LIST,
        { producer: 'developer@phase-1', digest: 'd-dev', obligationIds: ['std.api#1'] },
      ],
    });
    expect(shared.at(0)).toMatchObject({
      findingId: null,
      toHold: null,
      anchor: null,
      reason: 'disputed without a reason',
    });
  });
});

// ── the stamp on a reviewer's output ────────────────────────────────────────

interface StubReview {
  verdict: string;
  rows: { activityType: string; obligationId: string; assessment: 'confirmed' | 'disputed' }[];
}

function stubReviewer(submittedBy: 'agent' | 'person') {
  const context = {
    submittedBy,
    answers: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: {
      pathExists: null,
      producers: [
        {
          activityType: 'solution_architect',
          rows: [],
          ledger: {
            digest: 'd-design',
            obligations: [{ id: 'std.api#1' }, { id: 'std.api#2' }],
          },
        },
      ],
    },
  } as unknown as ObligationGateContext;
  const attestsObligations: AttestsObligations<StubReview, null> = {
    attestationsOf: (payload) =>
      payload.rows.map((row) => ({ ...row, documentId: row.obligationId.split('#')[0] ?? '' })),
    findingsOf: (payload) =>
      payload.rows
        .filter((row) => row.assessment === 'disputed')
        .map((row, index) => ({
          id: `c${String(index + 1)}`,
          blocking: true,
          obligationId: row.obligationId,
          toHold: `make ${row.obligationId} hold`,
          anchor: 'design/design.md#a',
        })),
    verdictOf: (payload) => payload.verdict,
    verdictPolicy: { approving: ['approve'], sendBack: ['revise'] },
    contextOf: () => context,
  };
  return {
    activityType: 'design_review_l1',
    attestsObligations,
    toOutput: (): StructuredOutput => ({ shape: 'structured', summary: 's' }) as StructuredOutput,
  };
}

const DISPUTES_ONE: StubReview = {
  verdict: 'revise',
  rows: [
    { activityType: 'solution_architect', obligationId: 'std.api#1', assessment: 'disputed' },
    { activityType: 'solution_architect', obligationId: 'std.api#2', assessment: 'confirmed' },
  ],
};

describe('outputOf — the reviewer stamp', () => {
  it('refuses a broken origin handoff before accepting or writing the reviewer verdict', () => {
    const reviewer = stubReviewer('agent');
    const run = { findingReviewId: 'r1', activityType: reviewer.activityType };
    expect(findingHandoffRefusal(reviewer, DISPUTES_ONE, null, run)).toBeNull();
    reviewer.attestsObligations.findingsOf = () => [];
    expect(findingHandoffRefusal(reviewer, DISPUTES_ONE, null, run)).toContain('Missing blocking');
    expect(() => outputOf(reviewer, DISPUTES_ONE, null, undefined, run)).toThrow(
      'Missing blocking',
    );
  });
  it("an agent reviewer's send-back carries its disputes, named for the run, on the delivery", () => {
    const output = outputOf(stubReviewer('agent'), DISPUTES_ONE, null, undefined, {
      activityType: 'design_review_l2',
      deliveryRecordIds: { solution_architect: 'rec-design-1' },
    });
    expect(output.failedList).toEqual([
      {
        source: 'reviewer',
        reviewer: 'design_review_l2',
        producer: 'solution_architect',
        obligationId: 'std.api#1',
        ledgerDigest: 'd-design',
        deliveryRecordId: 'rec-design-1',
        reason: 'disputed without a reason',
        toHold: 'make std.api#1 hold',
        anchor: 'design/design.md#a',
        findingId: 'c1',
      },
    ]);
    expect(output['attestedLedgers']).toEqual({ solution_architect: 'd-design' });
  });

  it('an approval stamps an empty list', () => {
    const output = outputOf(stubReviewer('agent'), { verdict: 'approve', rows: [] }, null);
    expect(output.failedList).toEqual([]);
  });

  it("a person's committed verdict is not stamped: the gate reads a person's comments", () => {
    const output = outputOf(stubReviewer('person'), DISPUTES_ONE, null);
    expect(output).not.toHaveProperty('failedList');
  });
});

// ── a failed verification ───────────────────────────────────────────────────

describe('a verification that fails', () => {
  it('yields one verifier entry with its failing output and the files it names', () => {
    const checks = [
      {
        name: 'typecheck',
        command: 'pnpm typecheck',
        ok: false,
        exitCode: 2,
        outputTail: "src/retry.ts(14,3): error TS2322: Type 'string' is not assignable",
        durationMs: 1,
      },
      {
        name: 'test',
        command: 'pnpm test',
        ok: false,
        exitCode: 1,
        outputTail:
          ' FAIL  test/retry.spec.ts > stops after three\n' +
          '/Users/x/wt/src/abs.ts:3:1 error\n' +
          'at node_modules/vitest/dist/index.js:10',
        durationMs: 1,
      },
    ];
    const comments = formatFailures(checks);
    const list = failedListOfRound([
      {
        validator: 'local_verification',
        recordId: 'rec-verify-1',
        outputData: { shape: 'system_result', decision: 'rejected', comments, checks },
      },
    ]);
    expect(list).toEqual([
      {
        source: 'verifier',
        reviewer: 'local_verification',
        recordId: 'rec-verify-1',
        output: comments,
        files: ['src/retry.ts', 'test/retry.spec.ts'],
      },
    ]);
  });

  it('names no file it cannot place in the repository', () => {
    expect(
      filesNamedIn(
        'see https://example.com/a/b.js and /abs/x/y.ts and ../up/z.ts and ./rel/ok.ts:4 and README.md',
      ),
    ).toEqual(['rel/ok.ts']);
  });
});

// ── a person's send-back ────────────────────────────────────────────────────

describe("a person's send-back", () => {
  it('yields one entry per comment of a structured verdict', () => {
    const entries = personFailedEntries({
      validator: 'plan_review_l2',
      recordId: 'rec-plan-review-1',
      outputData: {
        decision: 'rejected',
        comments: 'two comments',
        structuredVerdict: {
          verdict: 'revise',
          comments: [
            {
              id: 'c1',
              phaseId: 'P2',
              stepId: 'S1',
              comment: ['Split this step.'],
              toHold: 'One file per step.',
            },
            { id: 'c2', phaseId: 'P3', comment: 'Name the test.' },
          ],
        },
      },
      byPerson: true,
    });
    expect(entries).toEqual([
      {
        source: 'person',
        reviewer: 'plan_review_l2',
        recordId: 'rec-plan-review-1',
        comment: 'Split this step.',
        anchor: 'P2.S1',
        toHold: 'One file per step.',
      },
      {
        source: 'person',
        reviewer: 'plan_review_l2',
        recordId: 'rec-plan-review-1',
        comment: 'Name the test.',
        anchor: 'P3',
        toHold: null,
      },
    ]);
  });

  it("yields one entry for a plain verdict's text, and says so when it had none", () => {
    expect(
      failedListOfRound([
        {
          validator: 'design_review_l2',
          recordId: 'r1',
          outputData: { decision: 'rejected', comments: 'State the rollback order.' },
          byPerson: true,
        },
        {
          validator: 'design_review_l3',
          recordId: 'r2',
          outputData: { decision: 'rejected', comments: '' },
          byPerson: true,
        },
      ]),
    ).toEqual([
      {
        source: 'person',
        reviewer: 'design_review_l2',
        recordId: 'r1',
        comment: 'State the rollback order.',
        anchor: null,
        toHold: null,
      },
      {
        source: 'person',
        reviewer: 'design_review_l3',
        recordId: 'r2',
        comment: SENT_BACK_WITHOUT_COMMENTS,
        anchor: null,
        toHold: null,
      },
    ]);
  });
});

describe('failedListOfRound', () => {
  it("reads a reviewer's stamp under the validator that ran, and adds nothing for an unstamped agent", () => {
    const stamped: FailedEntry = {
      source: 'reviewer',
      reviewer: 'code_review_l1',
      producer: 'developer@phase-1',
      obligationId: 'std.api#1',
      ledgerDigest: 'd',
      deliveryRecordId: 'rec-dev',
      reason: 'r',
      toHold: 't',
      anchor: 'src/a.ts:1',
      findingId: 'f1',
    };
    expect(
      failedListOfRound([
        {
          validator: 'code_review_l2',
          recordId: 'rec-review',
          outputData: { decision: 'rejected', failedList: [stamped, { junk: true }] },
        },
        {
          validator: 'legacy',
          recordId: null,
          outputData: { decision: 'rejected', comments: 'x' },
        },
      ]),
    ).toEqual([{ ...stamped, reviewer: 'code_review_l2' }]);
  });

  it("adds the gate's send-back reasons a person's rejection carried, after the person's entry", () => {
    const gateReason: FailedEntry = {
      source: 'reviewer',
      reviewer: 'cr_reviewer',
      producer: 'developer',
      obligationId: 'functional-area:functional_area_listed_unused',
      ledgerDigest: 'd',
      deliveryRecordId: 'rec-dev',
      reason: 'reliability is listed but no changed file lands in it',
      toHold: 'Settle the entry.',
      anchor: null,
      findingId: null,
    };
    expect(
      failedListOfRound([
        {
          validator: 'cr_reviewer',
          recordId: 'rec-person',
          outputData: {
            decision: 'rejected',
            comments: 'The list keeps reliability.',
            gateFailedList: [gateReason, { junk: true }],
          },
          byPerson: true,
        },
      ]),
    ).toEqual([
      {
        source: 'person',
        reviewer: 'cr_reviewer',
        recordId: 'rec-person',
        comment: 'The list keeps reliability.',
        anchor: null,
        toHold: null,
      },
      gateReason,
    ]);
  });
});

// functional-area-unused-entry-fixable (formerly final-review-listed-unused.e2e): the phase
// commit's check found an entry no changed file lands in; the person's final review rejects. The
// gate's send-back reason `functional-area:functional_area_listed_unused` is stamped on the
// person's delivery, read back into the round's list, and is what the developer's fix is shown —
// with what settles it.
describe('an unused functional area entry, sent back with a person’s rejection', () => {
  const check = {
    phase: [],
    beforePr: [
      {
        rule: 'functional_area_listed_unused' as const,
        message: 'reliability is listed, but no changed code file lands in it.',
        items: ['reliability'],
      },
    ],
    lintWarnings: [],
  };
  const ctx: CrReviewGateContext = {
    attestation: { producers: [], pathExists: null },
    adoptedAssumptions: [],
    functionalAreaCheck: check,
    sendBackReasons: functionalAreaReasons(check),
    submittedBy: 'person',
  };

  it('reaches the fix’s failed list as `functional-area:functional_area_listed_unused`', () => {
    const payload = submitReviewSchema.parse({
      decision: 'rejected',
      comments: ['The list keeps reliability, which no code of this change lands in.'],
    });
    const output = outputOf(crReviewContract, payload, ctx);
    // A person attests nothing: no reviewer list of theirs, only the gate's own reason.
    expect(output.failedList).toBeUndefined();
    const gateFailedList = output.gateFailedList as FailedEntry[];
    expect(gateFailedList).toEqual([
      expect.objectContaining({
        source: 'reviewer',
        producer: 'developer',
        obligationId: 'functional-area:functional_area_listed_unused',
      }),
    ]);

    const round = failedListOfRound([
      {
        validator: 'cr_reviewer',
        recordId: 'rec-person',
        outputData: { decision: 'rejected', comments: payload.comments.join('\n'), gateFailedList },
        byPerson: true,
      },
    ]);
    expect(round.map((entry) => entry.source)).toEqual(['person', 'reviewer']);
    expect(round[1]).toMatchObject({
      obligationId: 'functional-area:functional_area_listed_unused',
      reviewer: 'cr_reviewer',
    });
    const shown = renderFailedList(round);
    expect(shown).toContain('`functional-area:functional_area_listed_unused`');
    expect(shown).toContain('settle_functional_area');
  });

  it('an approval carries no send-back reason', () => {
    const payload = submitReviewSchema.parse({ decision: 'approved', comments: ['ok'] });
    expect(outputOf(crReviewContract, payload, ctx).gateFailedList).toBeUndefined();
  });
});

// ── the round's list reaches the revise call ────────────────────────────────

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // no person waits in this run
  },
};

const STAMP: FailedEntry = {
  source: 'reviewer',
  reviewer: 'design_review_l1',
  producer: 'solution_architect',
  obligationId: 'std.api#2',
  ledgerDigest: 'd-design',
  deliveryRecordId: 'rec-design-1',
  reason: 'The retry bound is not stated.',
  toHold: 'State the bound.',
  anchor: 'design/design.md#retries',
  findingId: 'c1',
};

function designGate(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: 'gate-fl',
    stepIndex: 3,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'solution_architect',
      validatorActivityTypes: ['design_review_l1'],
      maxCycles: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

describe('runGateCycle — the failed list', () => {
  it("the round's list reaches the revise call and the cycle event; the next round's is its own", async () => {
    const reviews = [
      {
        decision: 'rejected',
        comments: 'the bound',
        payload: { verdict: 'revise' },
        failedList: [STAMP],
      },
      { decision: 'approved', payload: { verdict: 'approve' }, failedList: [] },
    ];
    const calls: { activityType: string; failedList?: FailedEntry[]; priorComments?: string[] }[] =
      [];
    let n = 0;
    const exec = vi.fn().mockImplementation((input: (typeof calls)[number]) => {
      calls.push(input);
      const outputData =
        input.activityType === 'design_review_l1' ? (reviews[n++] ?? null) : { shape: 'doc' };
      return Promise.resolve({
        activityRecordId: `${input.activityType}-${String(calls.length)}`,
        result: { status: 'success', outputData, artifacts: [] },
      });
    });
    const publish = vi.fn().mockResolvedValue(null);

    const out = await runGateCycle(
      {
        correlationId: 'corr-fl',
        changeRequestId: 'cr-fl',
        currentPhaseId: null,
        cyclesUsedByStep: new Map<number, number>(),
      },
      designGate(),
      exec,
      publish,
      NO_HUMAN,
      () => true,
    );

    expect(out.status).toBe('success');
    const revise = calls.filter((call) => call.activityType === 'solution_architect');
    expect(revise).toHaveLength(1);
    expect(revise.at(0)?.failedList).toEqual([{ ...STAMP, reviewer: 'design_review_l1' }]);
    expect(revise.at(0)?.priorComments).toEqual(['[cycle 1][design_review_l1] the bound']);
    // No validator call carries one.
    expect(
      calls.filter((call) => call.activityType !== 'solution_architect' && 'failedList' in call),
    ).toEqual([]);
    const iterated = publish.mock.calls
      .map((call) => call[0] as { type: string; data: Record<string, unknown> })
      .find((event) => event.type === 'cr.gate.cycle.iterated');
    expect(iterated?.data['failedList']).toEqual([{ ...STAMP, reviewer: 'design_review_l1' }]);
  });
});

// ── the prompt section ──────────────────────────────────────────────────────

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'solution_architect',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-1-title',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-title',
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-cr-2--solution_architect/cycle-2',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: agentConfigFromProfile('headless-dsh-qwen3-8', {
      id: 'a',
      name: 'a',
      type: 'model',
    }),
    ...over,
  };
}

describe('the failed_list prompt section', () => {
  it('renders every entry with its id, target and toHold, just before the review comments', () => {
    const failedList: FailedEntry[] = [
      { ...STAMP, target: 'narrative retries' },
      { ...STAMP, obligationId: 'std.api#3', toHold: null, anchor: null },
      {
        source: 'person',
        reviewer: 'design_review_l2',
        recordId: 'r',
        comment: 'Name who is paged.',
        anchor: null,
        toHold: null,
      },
    ];
    const sections = userMessageSections(
      ctx({ failedList, reviewComments: ['[cycle 1][design_review_l1] the bound'] }),
    );
    const names = sections.map((section) => section.name);
    expect(names.indexOf('failed_list')).toBe(names.indexOf('review_comments') - 1);
    const text = sections.find((section) => section.name === 'failed_list')?.text;
    expect(text).toBe(renderFailedList(failedList));
    // Each finding with its id (what a `fixes` row names), its target and `toHold`
    // (verified-review-cycle 5.3).
    expect(text).toContain(
      '1. `reviewer:solution_architect:std.api#2` — `std.api#2` (solution_architect), disputed by design_review_l1: The retry bound is not stated.\n   Target: `narrative retries`\n   To hold: State the bound.\n   Where: design/design.md#retries',
    );
    expect(text).toContain(
      '2. `reviewer:solution_architect:std.api#3` — `std.api#3` (solution_architect), disputed by design_review_l1: The retry bound is not stated.\n   Target: none named — the finding was bound to no one part\n   To hold: not stated by the reviewer\n',
    );
    expect(text).toContain('3. A person (design_review_l2): Name who is paged.');
  });

  it('is absent when there is no failed list', () => {
    expect(userMessageSections(ctx()).map((section) => section.name)).not.toContain('failed_list');
  });
});
