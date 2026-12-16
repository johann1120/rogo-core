// The high-level design's review gate under checkpoint progression (verified-review-cycle 11.1, the
// Phase 5 mechanisms at the `solution_architect` → `design_review_l*` gate): through the ONE
// composition every submit goes through (`judgeGate`), with the real `design_review@1` contract and
// the review protocol's view built from the gate's real records (`protocolRunState`).
//
//   round 1   a blocking finding targets exactly one part of the design: an anchor that renders
//             several parts (`design#approach`: the approach and each narrative sub-part) and no
//             `target` is refused; with a `target` it passes, and the failed list carries it
//   round 2   the reviewer owes one closed row per finding of its last verdict that reached the
//             architect: a submit without it is refused, with it the gate passes; a `not_closed`
//             row keeps the dispute, and a new finding there still needs its target
//   carry     a confirm citing the design's own document rests on the part that section renders
//             (5.6): it carries to round 2 while that part is unchanged, and lapses when it changed

import type { UpstreamConformance } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/contract.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { solutionDesignProtocol } from '../../../src/change-requests/core/activities/solution-design/review-protocol.js';
import { gatePositionOf } from '../../../src/change-requests/core/gate-history/gate.js';
import { concernKey } from '../../../src/change-requests/core/review-protocol/concern-key.js';
import { gateDeliveriesOf } from '../../../src/change-requests/core/review-protocol/deliveries.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { protocolRunState } from '../../../src/change-requests/core/review-protocol/history.js';
import {
  carriedConfirmsOf,
  carryCandidatesOf,
  carryReadsOf,
  fileDigestOf,
  recheckReadsOf,
  withRecheckStamps,
} from '../../../src/change-requests/core/review-protocol/recheck.js';
import {
  judgeGate,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { attestationContextFor } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';

import { ARCHITECT_TYPE, CR, designOutput, Gate, L2, SECTION } from '../../_helpers/review-gate.js';

beforeAll(() => {
  registerActivityContracts();
});

const ROUND_1_KEY = 'default-cr-3--design_review_l2/cycle-1';
const ROUND_2_KEY = 'default-cr-3--design_review_l2/cycle-2';
const DISPUTED = 'check.side-effects#2';
const TO_HOLD = 'Name the idempotency key the retry writes under, in `risks#risk-register`.';

// The gate context a design reviewer's submit is judged with: the architect's stamped list (the
// helper's design), the sections it may anchor to, and the protocol's view of this run.
function gateContext(gate: Gate, stepKey: string, revisionId: number) {
  const state = protocolRunState({
    changeRequestId: CR,
    stepKey,
    activityType: L2,
    activityRecordId: 'record-run',
    side: 'reviewer',
    submittedBy: 'agent',
    records: gate.records,
    lookup: protocolContractLookup,
  });
  return {
    revisionId,
    knownSections: ['design#approach', 'design#context', SECTION],
    mustAnswerQuestionIds: [],
    adoptedQuestionIds: [],
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: attestationContextFor({ [ARCHITECT_TYPE]: designOutput() }, null, null),
    submittedBy: 'agent' as const,
    reviewProtocol: state.gate,
    assuranceLevel: 2,
  };
}

// One row per owed obligation of the helper's list (`arch.layering#1` and `#2`, `DISPUTED`).
function rows(disputed: boolean): UpstreamConformance[] {
  const row = (
    obligationId: string,
    assessment: 'confirmed' | 'disputed',
  ): UpstreamConformance => ({
    activityType: ARCHITECT_TYPE,
    documentId: obligationId.split('#')[0] ?? obligationId,
    obligationId,
    assessment,
    reason: assessment === 'confirmed' ? `checked ${obligationId}` : 'The retry writes twice.',
    ...(assessment === 'confirmed' &&
      obligationId !== 'arch.layering#2' && {
        locator:
          obligationId === DISPUTED
            ? 'server/invoices/store.ts'
            : 'server/invoices/getting-paid/routes.ts',
      }),
  });
  return [
    row('arch.layering#1', 'confirmed'),
    row('arch.layering#2', 'confirmed'),
    row(DISPUTED, disputed ? 'disputed' : 'confirmed'),
  ];
}

function mustFix(id: string, sectionId: string, target?: string) {
  return {
    id,
    doc: 'design/design.md',
    sectionId,
    comment: ['The retry writes the row twice.'],
    kind: 'must_fix',
    obligationId: DISPUTED,
    toHold: TO_HOLD,
    ...(target !== undefined && { target }),
  };
}

function verdict(fields: Record<string, unknown>, revisionId: number): unknown {
  const parsed = designReviewContract.schema.safeParse({
    verdict: 'revise',
    revisionId,
    conditions: [],
    comments: [],
    mustAnswer: [],
    ...fields,
  });
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

function codesOf(payload: unknown, ctx: ReturnType<typeof gateContext>): string[] {
  return judgeGate(designReviewContract, payload as never, ctx as never)?.codes ?? [];
}

// Round 1: the opening design alone.
function roundOne(): Gate {
  return new Gate().add(
    'r1',
    ARCHITECT_TYPE,
    'default-cr-2--solution_architect/cycle-1',
    designOutput(),
  );
}

describe('the high-level design review, round 1: a blocking finding targets one part', () => {
  it('reviews the architect’s latest delivery, read through its own adapter', () => {
    const ctx = gateContext(roundOne(), ROUND_1_KEY, 1);
    expect(ctx.reviewProtocol.round).toBe(1);
    expect(ctx.reviewProtocol.reviewed?.recordId).toBe('r1');
    expect(ctx.reviewProtocol.owedRows).toBeUndefined();
  });

  it('a finding on a section rendering several parts, with no target, is refused', () => {
    const ctx = gateContext(roundOne(), ROUND_1_KEY, 1);
    const payload = verdict(
      { comments: [mustFix('c1', 'design#approach')], upstreamConformance: rows(true) },
      1,
    );
    expect(codesOf(payload, ctx)).toEqual(['blocking_finding_without_target']);
  });

  it('a target naming no part of the design is refused', () => {
    const ctx = gateContext(roundOne(), ROUND_1_KEY, 1);
    const payload = verdict(
      {
        comments: [mustFix('c1', 'design#approach', 'file src/a.ts')],
        upstreamConformance: rows(true),
      },
      1,
    );
    expect(codesOf(payload, ctx)).toEqual(['blocking_finding_target_unknown']);
  });

  it('with one target — or an anchor naming one part — it passes, and the failed list carries it', () => {
    const ctx = gateContext(roundOne(), ROUND_1_KEY, 1);
    const targeted = verdict(
      { comments: [mustFix('c1', 'design#approach', 'approach')], upstreamConformance: rows(true) },
      1,
    );
    expect(judgeGate(designReviewContract, targeted as never, ctx as never)).toBeNull();
    const anchored = verdict(
      { comments: [mustFix('c1', SECTION)], upstreamConformance: rows(true) },
      1,
    );
    expect(judgeGate(designReviewContract, anchored as never, ctx as never)).toBeNull();
    const failed = outputOf(designReviewContract, anchored as never, ctx as never, undefined, {
      activityType: L2,
    }).failedList as FailedEntry[];
    expect(failed).toEqual([
      expect.objectContaining({
        reviewer: L2,
        obligationId: DISPUTED,
        target: 'risks',
        toHold: TO_HOLD,
      }),
    ]);
  });
});

// Round 2: round 1's verdict (sent back on `DISPUTED`, targeting `risks`), the revision handed its
// failed list — the failed list the real contract wrote — and this run.
function roundTwo(): Gate {
  const gate = roundOne();
  const ctx = gateContext(gate, ROUND_1_KEY, 1);
  const sentBack = verdict(
    { comments: [mustFix('c1', SECTION)], upstreamConformance: rows(true) },
    1,
  );
  const output = outputOf(designReviewContract, sentBack as never, ctx as never, undefined, {
    activityType: L2,
  });
  gate.add('r2', L2, ROUND_1_KEY, { ...output });
  gate.withRevision();
  const revision = gate.records.at(-1);
  if (revision === undefined) throw new Error('no revision');
  revision.inputData = { ...revision.inputData, failedList: output.failedList };
  return gate;
}

const OWED = concernKey({ producer: ARCHITECT_TYPE, obligationId: DISPUTED }, 'risks');

describe('the high-level design review, round 2: closed rows are owed', () => {
  it('the run owes one row per finding of its last verdict that reached the architect', () => {
    const ctx = gateContext(roundTwo(), ROUND_2_KEY, 2);
    expect(ctx.reviewProtocol.round).toBe(2);
    expect(ctx.reviewProtocol.reviewed?.recordId).toBe('r4');
    expect(ctx.reviewProtocol.owedRows?.map((row) => row.id)).toEqual([OWED]);
  });

  it('an approval without the row is refused; with it, the gate passes', () => {
    const ctx = gateContext(roundTwo(), ROUND_2_KEY, 2);
    expect(
      codesOf(verdict({ verdict: 'approve', upstreamConformance: rows(false) }, 2), ctx),
    ).toEqual(['closed_row_missing']);
    const closed = verdict(
      {
        verdict: 'approve',
        upstreamConformance: rows(false),
        closedRows: [{ id: OWED, status: 'closed', evidence: [SECTION] }],
      },
      2,
    );
    expect(judgeGate(designReviewContract, closed as never, ctx as never)).toBeNull();
  });

  it('a row closed without evidence, or naming nothing owed, is refused', () => {
    const ctx = gateContext(roundTwo(), ROUND_2_KEY, 2);
    expect(
      codesOf(
        verdict(
          {
            verdict: 'approve',
            upstreamConformance: rows(false),
            closedRows: [{ id: OWED, status: 'closed', evidence: [] }],
          },
          2,
        ),
        ctx,
      ),
    ).toEqual(['closed_row_without_evidence']);
    expect(
      codesOf(
        verdict(
          {
            verdict: 'approve',
            upstreamConformance: rows(false),
            closedRows: [
              { id: OWED, status: 'closed', evidence: [SECTION] },
              { id: 'nope', status: 'not_closed', evidence: [] },
            ],
          },
          2,
        ),
        ctx,
      ),
    ).toEqual(['closed_row_unknown']);
  });

  it('a not_closed row keeps the dispute on the changed part; a finding there still needs its target', () => {
    const ctx = gateContext(roundTwo(), ROUND_2_KEY, 2);
    const notClosed = { id: OWED, status: 'not_closed', evidence: [SECTION] };
    expect(
      judgeGate(
        designReviewContract,
        verdict(
          {
            comments: [mustFix('c1', SECTION)],
            upstreamConformance: rows(true),
            closedRows: [notClosed],
          },
          2,
        ) as never,
        ctx as never,
      ),
    ).toBeNull();
    expect(
      codesOf(
        verdict(
          {
            comments: [mustFix('c1', SECTION), mustFix('c2', 'design#approach')],
            upstreamConformance: rows(true),
            closedRows: [notClosed],
          },
          2,
        ),
        ctx,
      ),
    ).toContain('blocking_finding_without_target');
  });
});

// ── 5.6: the carry, keyed on the part ───────────────────────────────────────

const DOCS = '_rogo/change-requests/CR-3-x/design';
const DESIGN_DOC = `${DOCS}/design.md`;
const RISKS_DOC = `${DOCS}/risks.md`;

// Round 1's confirms: `arch.layering#1` cited at the design's `#Context`, `DISPUTED` at the risk
// register — each a section of the architect's own documents, so each rests on its part.
function confirms(): UpstreamConformance[] {
  return rows(false).map((row) => ({
    ...row,
    ...(row.obligationId === 'arch.layering#1' && { locator: `${DESIGN_DOC}#Context` }),
    ...(row.obligationId === DISPUTED && { locator: `${RISKS_DOC}#Risk register` }),
  }));
}

function reviewedOf(gate: Gate, recordId: string) {
  const record = gate.records.find((candidate) => candidate.id === recordId);
  const output = record?.outputData as { payload: unknown } | undefined;
  if (output === undefined) throw new Error(`no record ${recordId}`);
  return {
    reviewed: {
      recordId,
      activityType: ARCHITECT_TYPE,
      payload: output.payload,
      adapter: solutionDesignProtocol as never,
      documents: [DESIGN_DOC, RISKS_DOC],
    },
  };
}

// Round 1 stamps the confirms off the opening design; the architect delivers `revise` (the
// helper's revision changes the risk register only); what round 2 carries.
function carried(revise: (gate: Gate) => void): { stamped: string[][]; carried: string[] } {
  const gate = roundOne();
  const attestation = attestationContextFor({ [ARCHITECT_TYPE]: designOutput() }, null, null);
  const sourcesOne = reviewedOf(gate, 'r1');
  const confirmRows = confirms();
  const digests = new Map(
    recheckReadsOf(confirmRows, attestation, sourcesOne).map((path) => [path, fileDigestOf(path)]),
  );
  const stamped = withRecheckStamps(
    {
      shape: 'structured',
      contractId: 'design_review@1',
      summary: '',
      documents: [],
      decision: 'approved',
      payload: verdict({ verdict: 'approve', upstreamConformance: confirmRows }, 1),
      upstreamConformance: confirmRows,
      attestedLedgers: {
        [ARCHITECT_TYPE]: (designOutput()['obligationLedger'] as { digest: string }).digest,
      },
    } as never,
    attestation,
    digests,
    sourcesOne,
  );
  gate.add('r2', L2, ROUND_1_KEY, { ...stamped });
  revise(gate);
  const position = gatePositionOf(ROUND_2_KEY, L2);
  if (position === null) throw new Error('no design gate in the default definition');
  const candidates = carryCandidatesOf({
    activityType: L2,
    stepKey: ROUND_2_KEY,
    deliveries: gateDeliveriesOf(gate.records, position, protocolContractLookup, null),
  });
  const latest = gate.records.at(-1)?.id ?? 'r1';
  const carry = carriedConfirmsOf(
    candidates,
    attestationContextFor({ [ARCHITECT_TYPE]: designOutput() }, null, null),
    new Map(carryReadsOf(candidates).map((path) => [path, fileDigestOf(path)])),
    reviewedOf(gate, latest),
  );
  const rowsOut = stamped['upstreamConformance'] as { citedParts?: { part: string }[] }[];
  return {
    stamped: rowsOut.map((row) => (row.citedParts ?? []).map((entry) => entry.part)),
    carried: carry.map((entry) => entry.obligationId),
  };
}

describe('the high-level design review: confirms carry on part digests (5.6)', () => {
  it('a confirm citing a section of the design rests on the part it renders', () => {
    const { stamped } = carried((gate) => {
      gate.add('r4', ARCHITECT_TYPE, 'default-cr-3--solution_architect/cycle-2', designOutput());
    });
    expect(stamped).toEqual([['context'], [], ['risks']]);
  });

  it('carries every confirm whose part is unchanged; lapses the one on the changed risk register', () => {
    const unchanged = carried((gate) => {
      gate.add('r4', ARCHITECT_TYPE, 'default-cr-3--solution_architect/cycle-2', designOutput());
    });
    expect(unchanged.carried).toEqual(['arch.layering#1', 'arch.layering#2', DISPUTED]);
    const revised = carried((gate) => {
      gate.withRevision();
    });
    expect(revised.carried).toEqual(['arch.layering#1', 'arch.layering#2']);
  });
});
