// Unchanged parts carry their verdicts (verified-review-cycle 5.6, `review-protocol/recheck.ts`).
// Under `review-and-ship.recheckScope: failed` — the default now — a reviewer's confirm carries to
// the next round of its gate run when nothing it rested on moved. What it rests on is keyed on the
// PART of the producer's own delivery its locator names, through the doer adapter's `partsAt`, and
// on the digests of the code it cites — no longer on the whole document's digest, which is why a
// confirm citing `detailed-design.md#…` lapsed on any revise before.
//
// On CR-14's recorded cycle-1 detailed design (`behaviour-baseline/cr-14/`) and its L3 reviewer's
// own confirm rows: round 1 stamps them off the delivery it reviewed, the doer's next delivery is
// an edit of one narrative sub-part, and round 2 carries what still stands. The code files' bytes
// are stood in for by a fixed digest per path — unchanged unless a case moves one.

import type { ClaimVerdict, ObligationLedger, UpstreamConformance } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../src/change-requests/core/activities/detailed-design/schema.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { AssuranceLevel } from '../../../src/change-requests/core/domain/assurance-level.js';
import { gatePositionOf } from '../../../src/change-requests/core/gate-history/gate.js';
import type {
  DoerProtocolAdapter,
  ReviewedDelivery,
} from '../../../src/change-requests/core/review-protocol/adapter.js';
import { gateDeliveriesOf } from '../../../src/change-requests/core/review-protocol/deliveries.js';
import {
  carriedConfirmsOf,
  carryCandidatesOf,
  carryReadsOf,
  fileDigestOf,
  recheckReadsOf,
  withRecheckStamps,
} from '../../../src/change-requests/core/review-protocol/recheck.js';
import { withRecheckScope } from '../../../src/change-requests/core/structured-contract/for-run.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import type { AttestationGateContext } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { producersOf } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import { RECHECK_SCOPE } from '../../../src/platform/core/domain/settings/review-and-ship.js';
import {
  answeredLedger,
  detailOutput,
  detailPrior,
  gateRecord,
  PRODUCER,
  RECORD,
  REVIEW_CONTRACT_ID,
  REVIEWER,
  recorded,
  STEP,
  storedDetail,
} from '../../fixtures/behaviour-baseline/cr-14.js';

beforeAll(() => {
  registerActivityContracts();
});

const DOCUMENT =
  '_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md';
const CODE = 'apps/api/src/models/features/providers/providers.routes.ts';
const READ = 'apps/api/src/agents/pricing/request-pricer.ts';

const SIDE_EFFECTS = 'check.side-effects#1';
const ACTOR = 'rule.actor-from-req-actor#1';
const OBSERVABILITY = 'arch.observability-framework#1';

const adapter = detailedDesignContract.reviewProtocol as DoerProtocolAdapter<
  SubmitDetailedDesignInput,
  unknown
>;

// The L3 reviewer's own cycle-1 confirms of three obligations: one citing the detail's
// `#Side effects`, one citing code alone, and one — its locator swapped for a claim — citing
// `claim:k1` over the producer's `#Observability` answer.
function reviewRows(): UpstreamConformance[] {
  const review = recorded('detailed_design_review_l3.cycle-1');
  const rows = review['upstreamConformance'] as UpstreamConformance[];
  const pick = (id: string) => {
    const row = rows.find((candidate) => candidate.obligationId === id);
    if (row === undefined) throw new Error(`CR-14's review has no row for ${id}`);
    return row;
  };
  return [pick(SIDE_EFFECTS), pick(ACTOR), { ...pick(OBSERVABILITY), locator: 'claim:k1' }];
}

// The payload with one sentence added under a narrative heading — an edit of that sub-part only.
function edited(payload: SubmitDetailedDesignInput, heading: string): SubmitDetailedDesignInput {
  const marker = `### ${heading}\n`;
  const at = payload.narrative.indexOf(marker);
  if (at === -1) throw new Error(`no narrative heading ${heading}`);
  const end = at + marker.length;
  return {
    ...payload,
    narrative: `${payload.narrative.slice(0, end)}\nOne more sentence.\n${payload.narrative.slice(end)}`,
  };
}

// The payload stating one claim.
function withClaim(
  payload: SubmitDetailedDesignInput,
  statement = 'The request pricer logs through getLogger.',
): SubmitDetailedDesignInput {
  return {
    ...payload,
    claims: [
      {
        id: 'k1',
        kind: 'exists',
        statement,
        subject: { path: READ, symbol: 'priceRequest' },
        locators: [],
        expected: true,
      },
    ],
  };
}

// The verifier's standing verdict on k1, which read `reads`.
function verdict(reads: readonly string[] = [READ]): ClaimVerdict {
  return {
    claimId: 'k1',
    verdict: 'holds',
    evidence: [],
    method: 'deterministic',
    verifier: null,
    inputsDigest: 'inputs-k1',
    claimDigest: 'claim-k1',
    reads: reads.map((path) => ({ path, digest: 'stamped-by-the-verifier' })),
  };
}

// A file's digest, stood in for: its path, moved or not.
function digestsOf(paths: readonly string[], moved: readonly string[]): Map<string, string | null> {
  return new Map(
    paths.map((file) => [
      file,
      fileDigestOf(`${file} at CR-14's base${moved.includes(file) ? ', moved' : ''}`),
    ]),
  );
}

// The detail's delivery as the reviewer reviews it: its payload and the document it rendered.
function reviewedOf(recordId: string, payload: SubmitDetailedDesignInput): ReviewedDelivery {
  return {
    recordId,
    activityType: PRODUCER,
    payload,
    adapter,
    documents: [DOCUMENT],
  };
}

function attestationOf(
  payload: SubmitDetailedDesignInput,
  ledger: ObligationLedger,
  verdicts: readonly ClaimVerdict[],
): AttestationGateContext {
  return {
    producers: producersOf({
      [PRODUCER]: {
        ...detailPrior(payload, ledger),
        ...(verdicts.length > 0 && { claimVerdicts: verdicts }),
        outOfBounds: [],
      },
    }),
    pathExists: null,
  };
}

interface Across {
  before: SubmitDetailedDesignInput;
  after: SubmitDetailedDesignInput;
  verdictsBefore?: readonly ClaimVerdict[];
  verdictsAfter?: readonly ClaimVerdict[];
  moved?: readonly string[];
  // design-levels-adoption 2.4: the ticks bound to their obligation's own digest.
  tickLapse?: 'obligation';
  // The level round 1's reviewer was told, and the level round 2's is.
  toldBefore?: AssuranceLevel;
  toldNow?: AssuranceLevel;
}

// Round 1 stamps the rows off `before`; the doer delivers `after`; what round 2 carries.
async function carriedAcross(over: Across) {
  const before = over.before;
  const ledger = await answeredLedger(before);
  const rows = reviewRows();
  const moved = over.moved ?? [];
  const roundOne = attestationOf(before, ledger, over.verdictsBefore ?? []);
  const sourcesOne = { reviewed: reviewedOf(RECORD.detail1, before) };
  const stamped = withRecheckStamps(
    {
      contractId: REVIEW_CONTRACT_ID,
      decision: 'rejected',
      payload: recorded('detailed_design_review_l3.cycle-1'),
      upstreamConformance: rows,
      attestedLedgers: { [PRODUCER]: ledger.digest },
    } as never,
    roundOne,
    digestsOf(recheckReadsOf(rows, roundOne, sourcesOne), []),
    sourcesOne,
    { tickLapse: over.tickLapse },
  );
  const records = [
    gateRecord(
      RECORD.detail1,
      PRODUCER,
      { stepKey: STEP.detail1 },
      {
        ...detailOutput(before, ledger),
        documents: [DOCUMENT],
      },
    ),
    gateRecord(
      RECORD.review1,
      REVIEWER,
      {
        stepKey: STEP.review1,
        ...(over.toldBefore !== undefined && { parameters: { assuranceLevel: over.toldBefore } }),
      },
      stamped,
    ),
    gateRecord(
      RECORD.detail2,
      PRODUCER,
      { stepKey: STEP.detail2 },
      {
        ...detailOutput(over.after, ledger),
        documents: [DOCUMENT],
      },
    ),
  ];
  const position = gatePositionOf(STEP.review2, REVIEWER);
  if (position === null) throw new Error('no detailed-design gate in the default definition');
  const candidates = carryCandidatesOf({
    activityType: REVIEWER,
    stepKey: STEP.review2,
    deliveries: gateDeliveriesOf(records, position, protocolContractLookup, null),
  });
  const carried = carriedConfirmsOf(
    candidates,
    attestationOf(over.after, ledger, over.verdictsAfter ?? over.verdictsBefore ?? []),
    digestsOf(carryReadsOf(candidates), moved),
    { reviewed: reviewedOf(RECORD.detail2, over.after) },
    { level: over.toldNow ?? null },
  );
  return {
    stamped: stamped['upstreamConformance'] as Record<string, unknown>[],
    candidates: candidates.map((entry) => entry.obligationId),
    carried: carried.map((entry) => entry.obligationId),
  };
}

const base = () => withClaim(storedDetail(recorded('detailed_design.cycle-1')));

describe('the carry is keyed on the part (verified-review-cycle 5.6)', () => {
  it('stamps a cite into the detail’s own document by the part it names, code by its file, a claim by its part and its verdict’s reads', async () => {
    const dd = base();
    const { stamped } = await carriedAcross({
      before: dd,
      after: dd,
      verdictsBefore: [verdict()],
    });
    const restsOn = (id: string) => {
      const row = stamped.find((candidate) => candidate['obligationId'] === id);
      return {
        parts: ((row?.['citedParts'] ?? []) as { part: string }[]).map((entry) => entry.part),
        files: ((row?.['citedFiles'] ?? []) as { path: string }[]).map((entry) => entry.path),
      };
    };
    // `detailed-design.md#Side effects` — the narrative sub-part holding that heading, not the file.
    expect(restsOn(SIDE_EFFECTS)).toEqual({ parts: ['narrative side-effects'], files: [] });
    // Code: its file, as before 5.6.
    expect(restsOn(ACTOR)).toEqual({ parts: [], files: [CODE] });
    // `claim:k1` over an `#Observability` answer: the claim's part, the answer's part, and the
    // file the claim's verdict read — not the document the claim renders in.
    expect(restsOn(OBSERVABILITY)).toEqual({
      parts: ['claim k1', 'narrative observability'],
      files: [READ],
    });
  });

  it('a confirm citing detailed-design.md#Side effects carries when that part is unchanged and another part changed', async () => {
    const dd = base();
    const result = await carriedAcross({
      before: dd,
      after: edited(dd, 'Harness impact'),
      verdictsBefore: [verdict()],
    });
    expect(result.candidates).toEqual([SIDE_EFFECTS, ACTOR, OBSERVABILITY]);
    expect(result.carried).toEqual([SIDE_EFFECTS, ACTOR, OBSERVABILITY]);
  });

  it('lapses when its part changed; the others carry', async () => {
    const dd = base();
    const result = await carriedAcross({
      before: dd,
      after: edited(dd, 'Side effects'),
      verdictsBefore: [verdict()],
    });
    expect(result.carried).toEqual([ACTOR, OBSERVABILITY]);
  });

  it('the document moving whole lapses nothing cited by part', async () => {
    const dd = base();
    const result = await carriedAcross({
      before: dd,
      after: dd,
      verdictsBefore: [verdict()],
      moved: [DOCUMENT],
    });
    expect(result.carried).toEqual([SIDE_EFFECTS, ACTOR, OBSERVABILITY]);
  });

  it('a claim cite carries on the claim part and its verdict’s reads: the claim changed, or a file it read, lapses it', async () => {
    const dd = base();
    expect(
      (await carriedAcross({ before: dd, after: dd, verdictsBefore: [verdict()] })).carried,
    ).toContain(OBSERVABILITY);
    // The claim restated: its part moved.
    const restated = await carriedAcross({
      before: dd,
      after: withClaim(dd, 'The request pricer logs through an injected logger.'),
      verdictsBefore: [verdict()],
    });
    expect(restated.carried).toEqual([SIDE_EFFECTS, ACTOR]);
    // A file its verdict read moved.
    const readMoved = await carriedAcross({
      before: dd,
      after: dd,
      verdictsBefore: [verdict()],
      moved: [READ],
    });
    expect(readMoved.carried).toEqual([SIDE_EFFECTS, ACTOR]);
    // The claim gone from the delivery: no part to compare — never carried.
    const gone = await carriedAcross({
      before: dd,
      after: { ...dd, claims: [] },
      verdictsBefore: [verdict()],
    });
    expect(gone.carried).toEqual([SIDE_EFFECTS, ACTOR]);
  });

  it('a claim no producer states is never stamped, so never carried', async () => {
    const dd = storedDetail(recorded('detailed_design.cycle-1'));
    const result = await carriedAcross({ before: dd, after: dd });
    expect(result.candidates).toEqual([SIDE_EFFECTS, ACTOR]);
    expect(result.carried).toEqual([SIDE_EFFECTS, ACTOR]);
  });

  it('a code cite lapses when the code changed', async () => {
    const dd = base();
    const result = await carriedAcross({
      before: dd,
      after: dd,
      verdictsBefore: [verdict()],
      moved: [CODE],
    });
    expect(result.carried).toEqual([SIDE_EFFECTS, OBSERVABILITY]);
  });

  it('without a reviewed delivery every cite is its file, as before 5.6', async () => {
    const dd = storedDetail(recorded('detailed_design.cycle-1'));
    const ledger = await answeredLedger(dd);
    const rows = reviewRows().slice(0, 2);
    const ctx = attestationOf(dd, ledger, []);
    expect(recheckReadsOf(rows, ctx)).toEqual([DOCUMENT, CODE]);
    const stamped = withRecheckStamps(
      { upstreamConformance: rows } as never,
      ctx,
      digestsOf([DOCUMENT, CODE], []),
    )['upstreamConformance'] as Record<string, unknown>[];
    expect(stamped.map((row) => row['citedParts'])).toEqual([undefined, undefined]);
  });
});

describe('review-and-ship.recheckScope defaults to failed (5.6)', () => {
  it('a reviewer with no frozen value is built for failed; all is frozen explicitly', () => {
    const contract = getStructuredContract(REVIEW_CONTRACT_ID);
    expect(RECHECK_SCOPE.default).toBe('failed');
    expect(withRecheckScope(contract, null).recheckScope).toBe('failed');
    expect(withRecheckScope(contract, { [RECHECK_SCOPE.key]: 'all' })).toBe(contract);
  });
});

// ── design-levels-adoption 2.1–2.3: the tick bound to its obligation ────────

describe('a tick bound to its obligation (design-levels-adoption 2.4) still rests on its parts', () => {
  const bound = { tickLapse: 'obligation' as const };

  it('is stamped with its obligation’s own digest beside its answer, parts and files', async () => {
    const dd = base();
    const ledger = await answeredLedger(dd);
    const { stamped } = await carriedAcross({ ...bound, before: dd, after: dd });
    const own = new Map(ledger.obligations.map((entry) => [entry.id, entry.digest]));
    expect(stamped.map((row) => row['obligationDigest'])).toEqual(
      [SIDE_EFFECTS, ACTOR, OBSERVABILITY].map((id) => own.get(id)),
    );
    // Stamped unbound (a change request frozen before 2.4): no obligation digest, as before.
    const unbound = await carriedAcross({ before: dd, after: dd });
    expect(unbound.stamped.map((row) => row['obligationDigest'])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('survives a revise that does not touch its parts', async () => {
    const dd = base();
    const result = await carriedAcross({
      ...bound,
      before: dd,
      after: edited(dd, 'Harness impact'),
      verdictsBefore: [verdict()],
    });
    expect(result.carried).toEqual([SIDE_EFFECTS, ACTOR, OBSERVABILITY]);
  });

  it('lapses when its cited part changed; the others stay ticked', async () => {
    const dd = base();
    const result = await carriedAcross({
      ...bound,
      before: dd,
      after: edited(dd, 'Side effects'),
      verdictsBefore: [verdict()],
    });
    expect(result.carried).toEqual([ACTOR, OBSERVABILITY]);
  });

  it('an L1 tick is not carried to an L3 review: bound to the level its reviewer was told', async () => {
    const dd = base();
    const at = (toldBefore: AssuranceLevel, toldNow: AssuranceLevel) =>
      carriedAcross({
        ...bound,
        before: dd,
        after: dd,
        verdictsBefore: [verdict()],
        toldBefore,
        toldNow,
      });
    expect((await at(1, 3)).carried).toEqual([]);
    expect((await at(3, 1)).carried).toEqual([]);
    expect((await at(3, 3)).carried).toEqual([SIDE_EFFECTS, ACTOR, OBSERVABILITY]);
    // A tick bound to the list digest (frozen before 2.4) compares no level, as before.
    expect(
      (
        await carriedAcross({
          before: dd,
          after: dd,
          verdictsBefore: [verdict()],
          toldBefore: 1,
          toldNow: 3,
        })
      ).carried,
    ).toEqual([SIDE_EFFECTS, ACTOR, OBSERVABILITY]);
  });
});
