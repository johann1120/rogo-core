// CR-14's recorded high-level design rounds, read through today's Phase 5 rules
// (verified-review-cycle 11.1): the architect's cycle-1 design, the L3 review that sent it back on
// `check.functional-area-list#1`, the architect's cycle-2 revise and the L3 approval — byte for
// byte from the CR branch (`test/fixtures/review-bench-hld/`).
//
//   5.2  the recorded finding anchors `design#functional-areas`, which renders two parts: with no
//        `target` it is refused today; with `target: functionalAreas` it binds
//   5.4  the recorded revise named a `fixes` row for every work part it changed (the target and one
//        part outside it, with its reason); without them both are refused
//   5.5  round 2 owes one closed row for that finding, the checkpoint brief opens the parts the
//        revise changed (the finding's target among them), and the recorded approval — written
//        before closed rows — is refused for the missing row

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SubmitDesignInput } from '@rogo/api-schemas';
import { storedSubmitDesignSchema } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { designReviewContract } from '../../../src/change-requests/core/activities/design-review/contract.js';
import { designReviewProtocol } from '../../../src/change-requests/core/activities/design-review/review-protocol.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { renderCycleBrief } from '../../../src/change-requests/core/review-protocol/cycle-brief.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { failedEntryId } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { protocolRunState } from '../../../src/change-requests/core/review-protocol/history.js';
import { reviseScopeFindings } from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import { protocolGateFindings } from '../../../src/change-requests/core/review-protocol/rule.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

beforeAll(() => {
  registerActivityContracts();
});

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/review-bench-hld',
);
const read = (file: string): Record<string, unknown> =>
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the corpus's own files
  JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf8')) as Record<string, unknown>;

const DESIGN_1 = storedSubmitDesignSchema.parse(read('designs/cr14-hld1/result.json'));
const DESIGN_2 = storedSubmitDesignSchema.parse(read('designs/cr14-hld2/result.json'));
const REVIEW_1 = read('reviews/cr14-design_review_l3.cycle-1.json');
const REVIEW_2 = read('reviews/cr14-design_review_l3.cycle-2.json');

const CR = 'cr-14';
const ARCHITECT = 'solution_architect';
const L3 = 'design_review_l3';
const OBLIGATION = 'check.functional-area-list#1';
const KEY = {
  design1: 'default-cr-2--solution_architect/cycle-1',
  review1: 'default-cr-3--design_review_l3/cycle-1',
  design2: 'default-cr-3--solution_architect/cycle-2',
  review2: 'default-cr-3--design_review_l3/cycle-2',
};

let at = Date.parse('2026-11-01T10:00:00.000Z');
function record(
  id: string,
  activityType: string,
  inputData: Record<string, unknown>,
  outputData: Record<string, unknown>,
): ActivityRecordRow {
  at += 60_000;
  return {
    id,
    changeRequestId: CR,
    phaseId: null,
    activityType,
    agentId: 'agent-1',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: new Date(at),
    completedAt: new Date(at),
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
}

// The failed entry round 1 would have handed the architect, its finding bound to its part.
const ENTRY: Extract<FailedEntry, { source: 'reviewer' }> = {
  source: 'reviewer',
  reviewer: L3,
  producer: ARCHITECT,
  obligationId: OBLIGATION,
  ledgerDigest: null,
  deliveryRecordId: 'd1',
  reason: 'domain-kernel is missing from the functional area list.',
  toHold: 'List domain-kernel as an existing touched area.',
  anchor: 'design#functional-areas',
  findingId: 'c1',
  target: 'functionalAreas',
};

function stateAt(stepKey: string, records: ActivityRecordRow[]) {
  return protocolRunState({
    changeRequestId: CR,
    stepKey,
    activityType: L3,
    activityRecordId: 'record-run',
    side: 'reviewer',
    submittedBy: 'agent',
    records,
    lookup: protocolContractLookup,
  });
}

const design1 = () =>
  record(
    'd1',
    ARCHITECT,
    { stepKey: KEY.design1 },
    {
      contractId: 'solution_design@1',
      payload: DESIGN_1,
    },
  );

function roundTwoRecords(): ActivityRecordRow[] {
  return [
    design1(),
    record(
      'r1',
      L3,
      { stepKey: KEY.review1 },
      { contractId: 'design_review@1', payload: REVIEW_1 },
    ),
    record(
      'd2',
      ARCHITECT,
      { stepKey: KEY.design2, failedList: [ENTRY] },
      { contractId: 'solution_design@1', payload: DESIGN_2 },
    ),
  ];
}

const codes = (payload: unknown, gate: unknown): string[] =>
  protocolGateFindings(
    designReviewProtocol as never,
    payload as never,
    {
      reviewProtocol: gate,
    } as never,
  ).map((finding) => finding.code);

describe('CR-14 high-level design, round 1 (5.2)', () => {
  it('the recorded finding on a section rendering two parts, with no target, is refused', () => {
    const { gate } = stateAt(KEY.review1, [design1()]);
    expect(gate.reviewed?.recordId).toBe('d1');
    expect(codes(REVIEW_1, gate)).toEqual(['blocking_finding_without_target']);
  });

  it('with `target: functionalAreas` it binds', () => {
    const { gate } = stateAt(KEY.review1, [design1()]);
    const comments = (REVIEW_1['comments'] as Record<string, unknown>[]).map((comment) => ({
      ...comment,
      target: 'functionalAreas',
    }));
    expect(codes({ ...REVIEW_1, comments }, gate)).toEqual([]);
  });
});

// A revise of round 1's design on its one failed entry, as the revise scope rule reads it.
function ctx(payload: SubmitDesignInput) {
  return {
    revise: {
      baseRecordId: 'd1',
      baseDigest: payloadDigest(DESIGN_1),
      basePayload: DESIGN_1,
      failedList: [ENTRY],
    },
    payload,
  };
}

describe('CR-14 high-level design, the revise (5.4)', () => {
  it('names its fixes by the failed entry’s id, for every work part it changed', () => {
    const id = failedEntryId(ENTRY, 0);
    expect(DESIGN_2.fixes?.map((row) => [row.part, row.entries])).toEqual([
      ['functionalAreas', [id]],
      ['component P6', [id]],
    ]);
    expect(reviseScopeFindings(solutionDesignContract, DESIGN_2, ctx(DESIGN_2) as never)).toEqual(
      [],
    );
  });

  // `functionalAreas` is the finding's target, in bounds but unnamed; `component P6` lies outside
  // every target and gives no reason.
  it('without them, the edit in bounds and the one outside are each refused', () => {
    const bare = { ...DESIGN_2, fixes: undefined } as SubmitDesignInput;
    expect(
      reviseScopeFindings(solutionDesignContract, bare, ctx(bare) as never).map(
        (finding) => finding.code,
      ),
    ).toEqual(['revise_out_of_bounds', 'revise_edit_without_fixes']);
  });
});

describe('CR-14 high-level design, round 2 (5.5)', () => {
  it('owes one closed row, and the checkpoint brief opens the parts the revise changed', () => {
    const state = stateAt(KEY.review2, roundTwoRecords());
    expect(state.gate.round).toBe(2);
    expect(state.gate.owedRows?.map((row) => [row.obligationId, row.target])).toEqual([
      [OBLIGATION, 'functionalAreas'],
    ]);
    const brief = renderCycleBrief({
      side: 'reviewer',
      run: state.gate.run,
      round: state.gate.round,
      deliveries: state.deliveries,
    });
    expect(brief?.checkpointBrief?.open.map((part) => part.part).toSorted()).toEqual([
      'component P6',
      'functionalAreas',
    ]);
  });

  it('the recorded approval, written before closed rows, is refused for the missing row', () => {
    const { gate } = stateAt(KEY.review2, roundTwoRecords());
    expect(codes(REVIEW_2, gate)).toEqual(['closed_row_missing']);
    const [owed] = gate.owedRows ?? [];
    expect(
      codes(
        {
          ...REVIEW_2,
          closedRows: [{ id: owed?.id, status: 'closed', evidence: ['design#functional-areas'] }],
        },
        gate,
      ),
    ).toEqual([]);
  });

  it('the recorded approval stands on the contract’s own schema', () => {
    expect(designReviewContract.storedSchema?.safeParse(REVIEW_2).success).toBe(true);
  });
});
