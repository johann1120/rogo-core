// Consistency across gates (verified-review-cycle 7.1, `review-protocol/settled-upstream.ts`). The
// plan review reads the detailed-design gate's verdict record and the checkpoint the detailed
// design was approved at: a `must` every reviewer of the approving round confirmed, answered on
// files and on claims the one verifier found to hold, is settled — not owed a row at the plan
// gate, and a dispute of it is refused — unless what it rests on changed since (the part digest at
// the approved checkpoint, the cited code's digests, a claim verdict's reads). Then it is judged
// again.
//
// On CR-14's recorded cycle-1 detailed design and its L3 reviewer's own confirm rows
// (`behaviour-baseline/cr-14/`), the round approving.

import type { ClaimVerdict, ObligationLedger, UpstreamConformance } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { detailedDesignContract } from '../../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../../src/change-requests/core/activities/detailed-design/schema.js';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import type { AssuranceLevel } from '../../../../src/change-requests/core/domain/assurance-level.js';
import type {
  DoerProtocolAdapter,
  ReviewedDelivery,
} from '../../../../src/change-requests/core/review-protocol/adapter.js';
import {
  fileDigestOf,
  recheckReadsOf,
  withRecheckStamps,
} from '../../../../src/change-requests/core/review-protocol/recheck.js';
import {
  renderSettledUpstream,
  settledAsCarried,
  settledCandidatesOf,
  settledDisputeFindings,
  settledReadsOf,
  settledUpstreamOf,
} from '../../../../src/change-requests/core/review-protocol/settled-upstream.js';
import { protocolContractLookup } from '../../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import type { AttestationGateContext } from '../../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  owedNow,
  producersOf,
} from '../../../../src/governance/core/obligation-ledger/attestation-rule.js';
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
} from '../../../fixtures/behaviour-baseline/cr-14.js';

beforeAll(() => {
  registerActivityContracts();
});

const DOCUMENT =
  '_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md';
const CODE = 'apps/api/src/models/features/providers/providers.routes.ts';
const READ = 'apps/api/src/agents/pricing/request-pricer.ts';
const PLAN_REVIEW = 'default-cr-7--plan_review_l1/cycle-1';

// `check.side-effects#1` answered on the detail's claim k1 (a claim-backed must), `#2` on the
// detail's own `#Side effects` part (structural), the actor rule on code (structural), the
// observability item an `explain` — never settled: only a `must` is.
const CLAIMED = 'check.side-effects#1';
const SIDE_EFFECTS = 'check.side-effects#2';
const ACTOR = 'rule.actor-from-req-actor#1';
const OBSERVABILITY = 'arch.observability-framework#1';

const adapter = detailedDesignContract.reviewProtocol as DoerProtocolAdapter<
  SubmitDetailedDesignInput,
  unknown
>;

function reviewRows(): UpstreamConformance[] {
  const rows = recorded('detailed_design_review_l3.cycle-1')[
    'upstreamConformance'
  ] as UpstreamConformance[];
  const pick = (id: string) => {
    const row = rows.find((candidate) => candidate.obligationId === id);
    if (row === undefined) throw new Error(`CR-14's review has no row for ${id}`);
    return row;
  };
  return [pick(CLAIMED), pick(SIDE_EFFECTS), pick(ACTOR), pick(OBSERVABILITY)];
}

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

function withClaim(payload: SubmitDetailedDesignInput): SubmitDetailedDesignInput {
  return {
    ...payload,
    // The producer answers the first side-effects item on its claim.
    documentConformance: payload.documentConformance.map((row) =>
      row.documentId === 'check.side-effects' && row.items !== undefined
        ? {
            ...row,
            items: row.items.map((item) =>
              item.n === 1 ? { n: 1, status: 'holds' as const, locator: 'claim:k1' } : item,
            ),
          }
        : row,
    ),
    claims: [
      {
        id: 'k1',
        kind: 'exists',
        statement: 'The request pricer logs through getLogger.',
        subject: { path: READ, symbol: 'priceRequest' },
        locators: [],
        expected: true,
      },
    ],
  };
}

function verdict(value: ClaimVerdict['verdict'] = 'holds'): ClaimVerdict {
  return {
    claimId: 'k1',
    verdict: value,
    evidence: [],
    method: 'deterministic',
    verifier: null,
    inputsDigest: 'inputs-k1',
    claimDigest: 'claim-k1',
    reads: [{ path: READ, digest: 'stamped-by-the-verifier' }],
  };
}

function digestsOf(paths: readonly string[], moved: readonly string[]): Map<string, string | null> {
  return new Map(
    paths.map((file) => [
      file,
      fileDigestOf(`${file} at CR-14's base${moved.includes(file) ? ', moved' : ''}`),
    ]),
  );
}

function reviewedOf(recordId: string, payload: SubmitDetailedDesignInput): ReviewedDelivery {
  return { recordId, activityType: PRODUCER, payload, adapter, documents: [DOCUMENT] };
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

interface Case {
  // What the plan reviewer is shown now: the detail's accepted delivery.
  now?: (approved: SubmitDetailedDesignInput) => SubmitDetailedDesignInput;
  verdictsNow?: readonly ClaimVerdict[];
  moved?: readonly string[];
  decision?: 'approved' | 'rejected';
  // design-levels-adoption 2.3/2.4: the upstream ticks bound to their obligation, the level the
  // upstream reviewer was told, and the level the plan reviewer is told now.
  tickLapse?: 'obligation';
  toldUpstream?: AssuranceLevel;
  levelNow?: AssuranceLevel;
  // plan-review-on-the-shared-doer-reviewer-base 3.5: the producer's accepted record id the plan
  // reviewer was told (its upstream by id).
  accepted?: string;
}

// The detailed-design gate approves its cycle-1 delivery (its L3's stamped confirms); the plan
// reviewer is shown the detail as `now` and the files as they are.
async function settledFor(over: Case = {}) {
  const approved = withClaim(storedDetail(recorded('detailed_design.cycle-1')));
  const ledger = await answeredLedger(approved);
  const rows = reviewRows();
  const atReview = attestationOf(approved, ledger, [verdict()]);
  const sources = { reviewed: reviewedOf(RECORD.detail1, approved) };
  const stamped = withRecheckStamps(
    {
      contractId: REVIEW_CONTRACT_ID,
      decision: over.decision ?? 'approved',
      payload: { ...recorded('detailed_design_review_l3.cycle-1'), verdict: 'approve' },
      upstreamConformance: rows,
      attestedLedgers: { [PRODUCER]: ledger.digest },
    } as never,
    atReview,
    digestsOf(recheckReadsOf(rows, atReview, sources), []),
    sources,
    { tickLapse: over.tickLapse },
  );
  const records = [
    gateRecord(
      RECORD.detail1,
      PRODUCER,
      { stepKey: STEP.detail1 },
      { ...detailOutput(approved, ledger), claimVerdicts: [verdict()], documents: [DOCUMENT] },
    ),
    gateRecord(
      RECORD.review1,
      REVIEWER,
      {
        stepKey: STEP.review1,
        ...(over.toldUpstream !== undefined && {
          parameters: { assuranceLevel: over.toldUpstream },
        }),
      },
      stamped,
    ),
  ];
  const now = over.now?.(approved) ?? approved;
  const attestation = attestationOf(now, ledger, over.verdictsNow ?? [verdict()]);
  const candidates = settledCandidatesOf({
    stepKey: PLAN_REVIEW,
    activityType: 'plan_review_l1',
    records,
    lookup: protocolContractLookup,
    producers: attestation.producers,
    ...(over.accepted !== undefined && { accepted: new Map([[PRODUCER, over.accepted]]) }),
  });
  // The plan reviewer's view of the detail's parts is its accepted delivery now.
  const upstream = candidates.upstream.map((gate) => ({
    ...gate,
    reviewed: { ...gate.reviewed, payload: now },
  }));
  const settled = settledUpstreamOf(
    { upstream },
    attestation,
    digestsOf(settledReadsOf(candidates), over.moved ?? []),
    over.levelNow ?? null,
  );
  return {
    attestation,
    ledger,
    candidates: candidates.upstream.flatMap((gate) =>
      gate.candidates.map((entry) => entry.obligationId),
    ),
    settled,
    settledIds: settled.map((item) => item.obligationId),
  };
}

describe('the plan review reads the detailed-design gate’s verdict record (verified-review-cycle 7.1)', () => {
  it('a determinable must confirmed at the approving round is settled — not re-judged at the plan gate', async () => {
    const { ledger, candidates, settled, settledIds } = await settledFor();
    expect(candidates).toEqual([CLAIMED, SIDE_EFFECTS, ACTOR, OBSERVABILITY]);
    const levels = new Map(ledger.obligations.map((entry) => [entry.id, entry.level]));
    expect([CLAIMED, SIDE_EFFECTS, ACTOR, OBSERVABILITY].map((id) => levels.get(id))).toEqual([
      'must',
      'must',
      'must',
      'explain',
    ]);
    // The explain is confirmed too, and not settled: only a determinable must is.
    expect(settledIds).toEqual([CLAIMED, SIDE_EFFECTS, ACTOR]);
    expect(settled[0]).toMatchObject({
      producer: PRODUCER,
      gateStepId: 'default-cr-5',
      round: 1,
      fromRecordId: RECORD.review1,
    });
    // A dispute of one is refused; a confirm, or a dispute of something not settled, is not.
    const [first] = settledIds;
    if (first === undefined) throw new Error('nothing settled');
    expect(
      settledDisputeFindings(
        [{ activityType: PRODUCER, obligationId: first, assessment: 'disputed' }],
        settled,
        'agent',
      ),
    ).toEqual([
      {
        rule: 'attestation_settled_upstream_dispute',
        rows: [
          { activityType: PRODUCER, obligationId: first, gateStepId: 'default-cr-5', round: 1 },
        ],
      },
    ]);
    expect(
      settledDisputeFindings(
        [
          { activityType: PRODUCER, obligationId: first, assessment: 'confirmed' },
          { activityType: PRODUCER, obligationId: 'check.side-effects#3', assessment: 'disputed' },
        ],
        settled,
        'agent',
      ),
    ).toEqual([]);
    expect(
      settledDisputeFindings(
        [{ activityType: PRODUCER, obligationId: first, assessment: 'disputed' }],
        settled,
        'person',
      ),
    ).toEqual([]);
    // The plan reviewer is shown them as settled.
    expect(renderSettledUpstream(settled)).toContain(`\`${first}\` (${PRODUCER}) — settled at`);
  });

  it('is re-judged when its digests changed: its part at the approved checkpoint, its cited code, its claim’s reads', async () => {
    const all = [CLAIMED, SIDE_EFFECTS, ACTOR];
    expect((await settledFor()).settledIds).toEqual(all);
    // The detail's side-effects part changed since the approval.
    const part = await settledFor({ now: (approved) => edited(approved, 'Side effects') });
    // Both side-effects confirms rest on that part (the reviewer's own row locators cite it).
    expect(part.settledIds).toEqual([ACTOR]);
    // The code a confirm cites moved.
    const code = await settledFor({ moved: [CODE] });
    expect(code.settledIds).toEqual(all.filter((id) => id !== ACTOR));
    // A file the claim's verdict read moved.
    const read = await settledFor({ moved: [READ] });
    expect(read.settledIds).toEqual(all.filter((id) => id !== CLAIMED));
  });

  it('a claim the verifier did not find to hold settles nothing that rests on it', async () => {
    const unsettled = await settledFor({ verdictsNow: [verdict('undeterminable')] });
    expect(unsettled.settledIds).toEqual([SIDE_EFFECTS, ACTOR]);
  });

  it('nothing is settled by a gate whose latest round did not approve', async () => {
    expect((await settledFor({ decision: 'rejected' })).settled).toEqual([]);
  });

  // 3.5: the upstream gate's round is keyed on the accepted upstream id the reviewer was told.
  it('told the accepted record, settles at the round that delivered it — and nothing for a record the gate never judged', async () => {
    const told = await settledFor({ accepted: RECORD.detail1 });
    expect(told.settledIds).toEqual((await settledFor()).settledIds);
    expect(told.settled[0]).toMatchObject({ round: 1 });
    expect((await settledFor({ accepted: 'not-in-the-gate' })).settled).toEqual([]);
  });
});

describe('the later gate reads the same ticks (design-levels-adoption 2.3, 2.4)', () => {
  const bound = { tickLapse: 'obligation' as const };

  it('an upstream tick bound to its obligation settles, and is not re-owed at the next gate', async () => {
    const { attestation, settled, settledIds } = await settledFor(bound);
    expect(settledIds).toEqual([CLAIMED, SIDE_EFFECTS, ACTOR]);
    const owedBefore = owedNow(attestation).map((item) => item.id);
    expect(owedBefore).toEqual(expect.arrayContaining([CLAIMED, SIDE_EFFECTS, ACTOR]));
    const owedAfter = owedNow({ ...attestation, carried: settledAsCarried(settled) }).map(
      (item) => item.id,
    );
    // The plan reviewer owes a row for everything else on the list, and for none of the three.
    expect(owedAfter).toEqual(owedBefore.filter((id) => !settledIds.includes(id)));
  });

  it('is re-judged when what it rests on changed, as within a gate', async () => {
    const part = await settledFor({
      ...bound,
      now: (approved) => edited(approved, 'Side effects'),
    });
    expect(part.settledIds).toEqual([ACTOR]);
    expect((await settledFor({ ...bound, moved: [CODE] })).settledIds).toEqual([
      CLAIMED,
      SIDE_EFFECTS,
    ]);
  });

  it('an L1 tick is not carried to an L3 review: an approval at L1 settles nothing for an L3 reviewer', async () => {
    expect((await settledFor({ ...bound, toldUpstream: 1, levelNow: 3 })).settled).toEqual([]);
    // Settled at L3, it stands for a reviewer at L3 or below.
    expect((await settledFor({ ...bound, toldUpstream: 3, levelNow: 3 })).settledIds).toEqual([
      CLAIMED,
      SIDE_EFFECTS,
      ACTOR,
    ]);
    expect((await settledFor({ ...bound, toldUpstream: 3, levelNow: 1 })).settledIds).toEqual([
      CLAIMED,
      SIDE_EFFECTS,
      ACTOR,
    ]);
    // Ticks of a change request frozen before 2.4 compare no level, as before.
    expect((await settledFor({ toldUpstream: 1, levelNow: 3 })).settledIds).toEqual([
      CLAIMED,
      SIDE_EFFECTS,
      ACTOR,
    ]);
  });
});
