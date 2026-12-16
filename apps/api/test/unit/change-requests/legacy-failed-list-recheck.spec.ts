// The failed-list path under both settings of `review-and-ship.recheckScope`, on CR-14's recorded
// detailed-design gate (_plans/design-review-rework/verified-review-cycle.md, step 0.0 — the
// legacy paths). The unit-level mirror of `test/e2e/gate-dispute-failed-list.e2e.spec.ts` for the
// gate the plan changes first: there a Null reviewer disputes one owed obligation on the sample
// repo; here the L3 reviewer's recorded cycle-1 send-back disputes four of CR-14's, and the
// recorded cycle 2 is the doer's revise. Pinned in `behaviour-baseline/legacy/`:
//
//   failed-list.json  the reviewer's failed list (`reviewerFailedEntries`, as `outputOf` stamps
//                     it), its entry ids, the round's list read back off the stamp and off a
//                     person's verdict (`failedListOfRound`), what it bounds the revise to
//                     (`failedBoundsOf`, `partsInBounds`), and — per setting — what the cycle-2
//                     reviewer carries and owes (`carryCandidatesOf`, `carriedConfirmsOf`,
//                     `owedNow`), and what a moved cited file re-owes
//   failed-list.md    the doer's `failed_list` prompt section (`renderFailedList`)
//   revise-brief.md   the doer's "Your previous work" section on the cycle-2 run (`renderReviseBrief`)
//
// As the e2e asserts it: the send-back stamps exactly its disputes; the revise receives that list
// and changes only inside its bound (with its `fixes`); under `all` the cycle-2 reviewer owes the
// whole list again and carries nothing; under `failed` — the default since verified-review-cycle
// 5.6 — it owes the failed obligations and carries the confirms whose answer, cited parts and cited
// files did not move. A confirm citing the detail's own document (`detailed-design.md#Side
// effects`) rests on the part that section names (`narrative side-effects`), digested off CR-14's
// real cycle-1 and cycle-2 payloads: the revise changed four narrative sub-parts, and only the
// confirms citing those lapse (`failed.roundTwo`). The document's bytes and every other cited
// file's are not recorded with CR-14, so each is stood in for by a fixed digest — unchanged
// between the rounds unless a case moves one: moving the document whole lapses nothing cited by
// part (`aCitedFileMoved`), while a row stamped before 5.6 — the document among its files, no
// parts — still lapses on it (`stampedBefore56`).
//
// Re-record: `UPDATE_BEHAVIOUR_BASELINE=1 pnpm exec vitest run --project default <this file>`,
// then `pnpm exec biome format --write test/fixtures/behaviour-baseline` (README.md).

import { beforeAll, describe, expect, it } from 'vitest';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../src/change-requests/core/activities/detailed-design/schema.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { amendDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { gatePositionOf } from '../../../src/change-requests/core/gate-history/gate.js';
import type { DoerProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { gateDeliveriesOf } from '../../../src/change-requests/core/review-protocol/deliveries.js';
import {
  type FailedEntry,
  failedEntryIds,
  failedListOfRound,
  renderFailedList,
  reviewerFailedEntries,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { protocolRunState } from '../../../src/change-requests/core/review-protocol/history.js';
import {
  carriedConfirmsOf,
  carryCandidatesOf,
  carryReadsOf,
  fileDigestOf,
  type PartSources,
  recheckReadsOf,
  withRecheckStamps,
} from '../../../src/change-requests/core/review-protocol/recheck.js';
import {
  failedBoundsOf,
  partsInBounds,
  renderReviseBrief,
  reviseBaseFromDelivery,
} from '../../../src/change-requests/core/review-protocol/revise-run.js';
import { withRecheckScope } from '../../../src/change-requests/core/structured-contract/for-run.js';
import {
  getStructuredContract,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { rechecksFailed } from '../../../src/change-requests/core/structured-contract/recheck-run.js';
import type { AttestationGateContext } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
import {
  owedAttestations,
  owedNow,
  producersOf,
} from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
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
  storedReview,
} from '../../fixtures/behaviour-baseline/cr-14.js';
import { pinned, pinnedJson } from '../../fixtures/behaviour-baseline/pinned.js';

beforeAll(() => {
  registerActivityContracts();
});

const adapter = detailedDesignContract.reviewProtocol as DoerProtocolAdapter<
  SubmitDetailedDesignInput,
  unknown
>;
const answersOf = (payload: SubmitDetailedDesignInput) => payload.documentConformance;

// The document CR-14's detail rendered, as the engine stamps it on the record (`delivered`
// `documents`, through the record's writer since doer-reviewer 2.6).
const DOCUMENT =
  '_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md';
const rendered = (output: Record<string, unknown>) =>
  amendDelivery(output, { delivered: { documents: [DOCUMENT] } });

// What a reviewer's confirms' parts are read off at `stepKey`: the delivery its gate's history
// says it reviews (`protocolRunState`'s `reviewed`) — none when `parts` is off, as before 5.6.
function partSourcesAt(
  records: ReturnType<typeof gateRecord>[],
  stepKey: string,
  parts: boolean,
): PartSources {
  if (!parts) return {};
  const state = protocolRunState({
    changeRequestId: 'cr-14',
    stepKey,
    activityType: REVIEWER,
    activityRecordId: null,
    side: 'reviewer',
    submittedBy: 'agent',
    records,
    lookup: protocolContractLookup,
  });
  return { reviewed: state.gate.reviewed };
}

// A cited file's digest, stood in for: its path at a round (`moved` names the paths that moved).
function digestsOf(
  paths: readonly string[],
  moved: readonly string[] = [],
): Map<string, string | null> {
  return new Map(
    paths.map((file) => [
      file,
      fileDigestOf(`${file} at CR-14's base${moved.includes(file) ? ', moved' : ''}`),
    ]),
  );
}

const ids = (
  items: readonly {
    producer?: string;
    activityType?: string;
    obligationId?: string;
    id?: string;
  }[],
) =>
  items.map(
    (item) => `${item.producer ?? item.activityType ?? ''}/${item.obligationId ?? item.id ?? ''}`,
  );

describe("CR-14's detailed-design gate: the failed list and the re-check, under all and failed", () => {
  it('stamps, bounds, renders, carries and owes as it does today', async () => {
    const dd1 = storedDetail(recorded('detailed_design.cycle-1'));
    const dd2raw = recorded('detailed_design.cycle-2');
    const dd2 = storedDetail(dd2raw);
    const rawReview = recorded('detailed_design_review_l3.cycle-1');
    const review = storedReview(rawReview);
    const ledger = await answeredLedger(dd1);
    const contract = getStructuredContract(REVIEW_CONTRACT_ID);
    const reviewer = contract.attestsObligations;
    if (reviewer === undefined) throw new Error('the detailed review attests nothing');

    // ── round 1: the send-back's failed list, as `outputOf` stamps it ──
    const attestation1: AttestationGateContext = {
      producers: producersOf({ [PRODUCER]: detailPrior(dd1, ledger) }),
      pathExists: null,
    };
    const sendsBack = reviewer.verdictPolicy.sendBack.includes(reviewer.verdictOf(review));
    const failedList: FailedEntry[] = reviewerFailedEntries({
      reviewer: REVIEWER,
      attestations: reviewer.attestationsOf(review),
      findings: reviewer.findingsOf(review),
      producers: attestation1.producers.map((producer) => ({
        producer: producer.activityType,
        digest: ledger.digest,
        obligationIds: (producer.ledger?.obligations ?? []).map((obligation) => obligation.id),
      })),
      deliveryRecordIds: { [PRODUCER]: RECORD.detail1 },
    });
    const entryIds = failedEntryIds(failedList);
    // The ids CR-14's own revise named in its `fixes` rows are this list's.
    const fixed = (dd2raw['fixes'] as { part: string; entries: string[] }[]).flatMap(
      (row) => row.entries,
    );
    expect(fixed.filter((id) => !entryIds.includes(id))).toEqual([]);

    // ── the revise: its base and the bound the list gives it ──
    const baseRecord = gateRecord(
      RECORD.detail1,
      PRODUCER,
      { stepKey: STEP.detail1 },
      rendered(detailOutput(dd1, ledger)),
    );

    // The send-back as an agent reviewer stores it; under `failed` its confirms stamped — by part
    // (5.6) unless `parts` is off, as a record stamped before 5.6 was.
    const reviewOutput = (failed: boolean, parts = true): Record<string, unknown> => {
      const output = {
        contractId: REVIEW_CONTRACT_ID,
        decision: 'rejected',
        payload: rawReview,
        upstreamConformance: review['upstreamConformance'],
        attestedLedgers: { [PRODUCER]: ledger.digest },
        failedList,
      };
      if (!failed) return output;
      const sources = partSourcesAt([baseRecord], STEP.review1, parts);
      const paths = recheckReadsOf(review['upstreamConformance'] as never, attestation1, sources);
      return withRecheckStamps(output as never, attestation1, digestsOf(paths), sources);
    };
    const base = reviseBaseFromDelivery(baseRecord, dd1, failedList);
    const bounds = failedBoundsOf(adapter, failedList, dd1, dd1.documentConformance);
    const inBounds = partsInBounds(adapter, base, answersOf);
    const changed = adapter.whatChanged(dd1, dd2);

    // ── round 2, under each setting ──
    const roundTwo = (
      failed: boolean,
      over: { moved?: readonly string[]; parts?: boolean } = {},
    ) => {
      const parts = over.parts ?? true;
      const records = [
        baseRecord,
        gateRecord(
          RECORD.review1,
          REVIEWER,
          { stepKey: STEP.review1 },
          reviewOutput(failed, parts),
        ),
        gateRecord(
          RECORD.detail2,
          PRODUCER,
          { stepKey: STEP.detail2, failedList },
          rendered(detailOutput(dd2, ledger)),
        ),
      ];
      const position = gatePositionOf(STEP.review2, REVIEWER);
      if (position === null) throw new Error('no detailed-design gate in the default definition');
      const deliveries = gateDeliveriesOf(records, position, protocolContractLookup, null);
      const candidates = carryCandidatesOf({
        activityType: REVIEWER,
        stepKey: STEP.review2,
        deliveries,
      });
      const ctx: AttestationGateContext = {
        producers: producersOf({ [PRODUCER]: { ...detailPrior(dd2, ledger), outOfBounds: [] } }),
        pathExists: null,
      };
      const carried = carriedConfirmsOf(
        candidates,
        ctx,
        digestsOf(carryReadsOf(candidates), over.moved),
        partSourcesAt(records, STEP.review2, parts),
      );
      return {
        candidates: ids(candidates),
        carried: ids(carried),
        owedNow: ids(owedNow({ ...ctx, carried })),
        owedWhole: owedAttestations(ctx).length,
      };
    };
    const all = roundTwo(false);
    const failed = roundTwo(true);
    // What each round-1 confirm rests on, as stamped: the parts it cites, else its files.
    const restsOn = (parts: boolean) =>
      Object.fromEntries(
        (
          reviewOutput(true, parts)['upstreamConformance'] as {
            obligationId?: string;
            citedFiles?: { path: string }[];
            citedParts?: { part: string }[];
          }[]
        ).flatMap((row) =>
          row.citedFiles === undefined
            ? []
            : [
                [
                  row.obligationId ?? '',
                  [
                    ...(row.citedParts ?? []).map((entry) => entry.part),
                    ...row.citedFiles.map((file) => file.path),
                  ],
                ],
              ],
        ),
      );
    // Which part each lapsed confirm rested on that the revise changed.
    const lapsed = failed.candidates.filter((id) => !failed.carried.includes(id));

    const disputed = ids(failedList as { producer: string; obligationId: string }[]);
    expect(all.carried).toEqual([]);
    expect(disputed.filter((id) => !failed.owedNow.includes(id))).toEqual([]);

    const allContract = withRecheckScope(contract, { [RECHECK_SCOPE.key]: 'all' });
    const failedContract = withRecheckScope(contract, { [RECHECK_SCOPE.key]: 'failed' });

    pinnedJson('legacy/failed-list.json', {
      roundOne: {
        sendsBack,
        failedList,
        entryIds,
        readBackFromStamp: failedListOfRound([
          { validator: REVIEWER, recordId: RECORD.review1, outputData: reviewOutput(false) },
        ]),
        byPerson: failedListOfRound([
          {
            validator: REVIEWER,
            recordId: RECORD.review1,
            outputData: {
              contractId: REVIEW_CONTRACT_ID,
              decision: 'rejected',
              payload: rawReview,
            },
            byPerson: true,
          },
        ]),
        stampedFirstConfirm: (reviewOutput(true)['upstreamConformance'] as unknown[]).find(
          (row) => (row as { assessment?: string }).assessment === 'confirmed',
        ),
      },
      revise: {
        baseRecordId: base.baseRecordId,
        baseDigest: base.baseDigest,
        bounds: { work: bounds.work, obligations: [...bounds.obligations] },
        partsInBounds: inBounds,
        changed,
        fixesParts: (dd2raw['fixes'] as { part: string }[]).map((row) => row.part),
      },
      settings: {
        // 5.6: no frozen value reads the default, `failed`.
        default: RECHECK_SCOPE.default,
        noFrozenValueIsFailed: withRecheckScope(contract, null) === failedContract,
        all: {
          contractIsRegistered: allContract === contract,
          rechecksFailed: rechecksFailed(allContract, { submittedBy: 'agent' }),
          roundTwo: all,
        },
        failed: {
          recheckScope: failedContract.recheckScope ?? null,
          rechecksFailedForAgent: rechecksFailed(failedContract, { submittedBy: 'agent' }),
          rechecksFailedForPerson: rechecksFailed(failedContract, { submittedBy: 'person' }),
          restsOn: restsOn(true),
          roundTwo: failed,
          lapsed,
          aCitedFileMoved: {
            file: DOCUMENT,
            roundTwo: roundTwo(true, { moved: [DOCUMENT] }),
          },
          stampedBefore56: {
            restsOn: restsOn(false),
            roundTwo: roundTwo(true, { parts: false }),
            aCitedFileMoved: roundTwo(true, { parts: false, moved: [DOCUMENT] }),
          },
        },
      },
    });
    pinned('legacy/failed-list.md', `${renderFailedList(failedList)}\n`, 'text');
    pinned(
      'legacy/revise-brief.md',
      `${renderReviseBrief({
        revise: base,
        adapter,
        submitTool: toolWireName(
          detailedDesignContract.serverName,
          detailedDesignContract.submitTool,
        ),
        documents: [
          '_rogo/change-requests/CR-14-cost-baseline-and-api-equivalent-rates-for-subscription-requests/design/detailed-design.md',
        ],
        answersOf,
      })}\n`,
      'text',
    );
  });
});
