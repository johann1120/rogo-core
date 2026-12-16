// Resume and redo of a gate step, on CR-14's recorded detailed-design gate
// (_plans/design-review-rework/verified-review-cycle.md, step 0.0 — the legacy paths). What a run
// sees of the gate's history after a park resume or a redo — the protocol's view of the run
// (`protocolRunState`, what the engine and the context gatherer both read), the revise base a doer
// takes from it (`reviseBaseOf`), the confirms a reviewer may carry (`carryCandidatesOf` — the
// gate run restarts on a resume and a redo) and the cycle brief each side is shown
// (`renderCycleBrief`). Pinned in `behaviour-baseline/legacy/resume-redo.json` and, for each
// brief, `legacy/cycle-briefs.md`.
//
//   next round  the recorded order: detail cycle 1, the L3 send-back, the detail's cycle-2 run
//               (its failed list on its record), then the cycle-2 review
//   resume      after cycle 2, the gate parked and was resumed: it runs again from cycle 1 — the
//               reviewer at cycle 1, then the doer's first revise turn of the new run
//   redo        after cycle 2, the detail was redone: its opening step runs again at cycle 1, with
//               no failed list, then the gate's cycle-2 review of the redone detail
//
// The workflow side of the same — what `runGateCycle` rethrows and re-dispatches — is pinned by
// `gate-redo-resume-baseline.spec.ts`; the gate run's restart rule by `recheck-scope.spec.ts`.
//
// Re-record: `UPDATE_BEHAVIOUR_BASELINE=1 pnpm exec vitest run --project default <this file>`,
// then `pnpm exec biome format --write test/fixtures/behaviour-baseline` (README.md).

import { beforeAll, describe, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import { renderCycleBrief } from '../../../src/change-requests/core/review-protocol/cycle-brief.js';
import {
  type FailedEntry,
  reviewerFailedEntries,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { protocolRunState } from '../../../src/change-requests/core/review-protocol/history.js';
import {
  carryCandidatesOf,
  fileDigestOf,
  recheckReadsOf,
  withRecheckStamps,
} from '../../../src/change-requests/core/review-protocol/recheck.js';
import { reviseBaseOf } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { producersOf } from '../../../src/governance/core/obligation-ledger/attestation-rule.js';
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

interface Run {
  id: string;
  activityType: string;
  stepKey: string;
  side: 'doer' | 'reviewer';
  failedList?: FailedEntry[];
}

// What one run sees of the history before it: the protocol's view, the revise base, the carry,
// the brief.
function seen(history: readonly ActivityRecordRow[], run: Run) {
  const own = gateRecord(
    run.id,
    run.activityType,
    { stepKey: run.stepKey, ...(run.failedList !== undefined && { failedList: run.failedList }) },
    null,
  );
  const records = [...history, { ...own, status: 'running', completedAt: null }];
  const state = protocolRunState({
    changeRequestId: 'cr-14',
    stepKey: run.stepKey,
    activityType: run.activityType,
    activityRecordId: run.id,
    side: run.side,
    submittedBy: 'agent',
    records,
    lookup: protocolContractLookup,
  });
  const base =
    run.side === 'doer'
      ? reviseBaseOf({
          activityType: run.activityType,
          activityRecordId: run.id,
          records,
          deliveries: state.reviseDeliveries,
        })
      : undefined;
  const brief = renderCycleBrief({
    side: run.side,
    run: state.gate.run,
    round: state.gate.round,
    deliveries: state.deliveries,
  });
  return {
    view: {
      gateStepId: state.position?.gateStepId ?? null,
      round: state.gate.round,
      deliveries: state.deliveries.map(
        (delivery) =>
          `${delivery.record.id} ${delivery.entry.side} ${delivery.record.activityType}`,
      ),
      reviseDeliveries: state.reviseDeliveries.map((delivery) => delivery.record.id),
    },
    reviseBase:
      base === undefined
        ? null
        : {
            recordId: base.baseRecordId,
            digest: base.baseDigest,
            failedEntries: base.failedList.length,
          },
    carryCandidates:
      run.side === 'reviewer'
        ? carryCandidatesOf({
            activityType: run.activityType,
            stepKey: run.stepKey,
            deliveries: state.deliveries,
          }).map(
            (entry) =>
              `${entry.obligationId} from ${entry.fromRecordId} round ${String(entry.round)}`,
          )
        : null,
    // A reviewer's checkpoint brief (verified-review-cycle 5.5) is a section of its own, pinned
    // right after the cycle brief it sits beside.
    brief:
      brief === null
        ? null
        : {
            carries: brief.carries,
            text:
              brief.checkpointBrief === undefined
                ? brief.text
                : `${brief.text}\n\n${brief.checkpointBrief.text}`,
          },
  };
}

describe("CR-14's detailed-design gate: what a run sees after a resume and after a redo", () => {
  it('the protocol view, the revise base, the carry and the cycle brief, as today', async () => {
    const dd1 = storedDetail(recorded('detailed_design.cycle-1'));
    const dd2 = storedDetail(recorded('detailed_design.cycle-2'));
    const rawReview = recorded('detailed_design_review_l3.cycle-1');
    const review = storedReview(rawReview);
    const ledger = await answeredLedger(dd1);
    const reviewer = getStructuredContract(REVIEW_CONTRACT_ID).attestsObligations;
    if (reviewer === undefined) throw new Error('the detailed review attests nothing');
    const failedList = reviewerFailedEntries({
      reviewer: REVIEWER,
      attestations: reviewer.attestationsOf(review),
      findings: reviewer.findingsOf(review),
      producers: [
        {
          producer: PRODUCER,
          digest: ledger.digest,
          obligationIds: ledger.obligations.map((obligation) => obligation.id),
        },
      ],
      deliveryRecordIds: { [PRODUCER]: RECORD.detail1 },
    });
    // The review as an agent reviewer under `failed` stamps it: its confirms carry-able.
    const attestation = {
      producers: producersOf({ [PRODUCER]: detailPrior(dd1, ledger) }),
      pathExists: null,
    };
    const rows = review['upstreamConformance'] as never;
    const reviewOutput = withRecheckStamps(
      {
        contractId: REVIEW_CONTRACT_ID,
        decision: 'rejected',
        payload: rawReview,
        upstreamConformance: rows,
        attestedLedgers: { [PRODUCER]: ledger.digest },
        failedList,
      } as never,
      attestation,
      new Map(
        recheckReadsOf(rows, attestation).map((file) => [file, fileDigestOf(`${file} at base`)]),
      ),
    );

    const detail1 = gateRecord(
      RECORD.detail1,
      PRODUCER,
      { stepKey: STEP.detail1 },
      detailOutput(dd1, ledger),
    );
    const review1 = gateRecord(RECORD.review1, REVIEWER, { stepKey: STEP.review1 }, reviewOutput);
    const detail2 = gateRecord(
      RECORD.detail2,
      PRODUCER,
      { stepKey: STEP.detail2, failedList },
      detailOutput(dd2, ledger),
    );
    const recordedOrder = [detail1, review1, detail2];

    // ── the next round ──
    const nextRound = {
      doerRevise: seen([detail1, review1], {
        id: RECORD.detail2,
        activityType: PRODUCER,
        stepKey: STEP.detail2,
        side: 'doer',
        failedList,
      }),
      reviewer: seen(recordedOrder, {
        id: RECORD.review2,
        activityType: REVIEWER,
        stepKey: STEP.review2,
        side: 'reviewer',
      }),
    };

    // ── a park resume after cycle 2: the gate runs again from cycle 1 ──
    const resumedReview = gateRecord(
      'cr14-resumed-review-c1',
      REVIEWER,
      { stepKey: STEP.review1 },
      reviewOutput,
    );
    const resume = {
      reviewer: seen(recordedOrder, {
        id: 'cr14-resumed-review-c1',
        activityType: REVIEWER,
        stepKey: STEP.review1,
        side: 'reviewer',
      }),
      doerRevise: seen([...recordedOrder, resumedReview], {
        id: 'cr14-resumed-detail-c2',
        activityType: PRODUCER,
        stepKey: STEP.detail2,
        side: 'doer',
        failedList,
      }),
    };

    // ── a redo of the detail after cycle 2: its opening step again, then the gate's review ──
    const redoneDetail = gateRecord(
      'cr14-redone-detail-c1',
      PRODUCER,
      { stepKey: STEP.detail1 },
      detailOutput(dd2, ledger),
    );
    const redo = {
      doer: seen(recordedOrder, {
        id: 'cr14-redone-detail-c1',
        activityType: PRODUCER,
        stepKey: STEP.detail1,
        side: 'doer',
      }),
      reviewer: seen([...recordedOrder, redoneDetail], {
        id: 'cr14-redone-review-c1',
        activityType: REVIEWER,
        stepKey: STEP.review1,
        side: 'reviewer',
      }),
    };

    const briefs: Record<string, { text: string } | null> = {
      'next-round.doer': nextRound.doerRevise.brief,
      'next-round.reviewer': nextRound.reviewer.brief,
      'resume.reviewer': resume.reviewer.brief,
      'resume.doer': resume.doerRevise.brief,
      'redo.doer': redo.doer.brief,
      'redo.reviewer': redo.reviewer.brief,
    };
    const withoutText = (view: ReturnType<typeof seen>) => ({
      ...view,
      brief: view.brief === null ? null : { carries: view.brief.carries },
    });
    pinnedJson('legacy/resume-redo.json', {
      nextRound: {
        doerRevise: withoutText(nextRound.doerRevise),
        reviewer: withoutText(nextRound.reviewer),
      },
      resume: {
        reviewer: withoutText(resume.reviewer),
        doerRevise: withoutText(resume.doerRevise),
      },
      redo: { doer: withoutText(redo.doer), reviewer: withoutText(redo.reviewer) },
    });
    pinned(
      'legacy/cycle-briefs.md',
      `${Object.entries(briefs)
        .map(([name, brief]) => `======== ${name} ========\n\n${brief?.text ?? '(no brief)'}`)
        .join('\n\n')}\n`,
      'text',
    );
  });
});
