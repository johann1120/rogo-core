// An escaped defect routed to a design correction with its own allowance (verified-review-cycle
// 7.2), on the real interpreter (natural Temporal, every workflow task restored from server
// history), behind the `escaped-defect-correction` marker:
//
//   CR-15        the detailed-design gate approved having spent its every round; the plan review
//                disputes a design obligation; the correction's review gate no longer inherits the
//                spent allowance — it reviews the corrected delivery instead of parking
//   parked       the correction's own allowance spent (its review rejects the corrected delivery):
//                the gate parks on it, a grant revises — the fixture of a parked correction with
//                the marker in (`design-correction-own-allowance-park-*`)
//   escape       an escape a detailed-design reviewer recorded (5.7) reaches a corrected, reviewed
//                delivery on an approved plan round, without any reviewer finding it again
//
// `ROGO_DESIGN_CORRECTION_CAPTURE_DIR=<dir>` writes each scenario's histories there (then
// `pnpm histories:capture --from-dir <dir>`).

import type { CrProgressGate, CrProgressState } from '@rogo/api-schemas';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type { EscapedDesignEntry } from '../../src/change-requests/core/review-protocol/design-correction.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  approved,
  bundleDesignWorkflow,
  type CorrectionWorld,
  correctionWorld,
  DETAIL,
  PLAN,
} from './_design-correction.js';
import { signalV9 } from './_v9.js';

const DETAIL_GATE = 'cr/review-detailed_design';
const PLAN_GATE = 'cr/review-release_planner';

function gateOf(state: CrProgressState | undefined, key: string): CrProgressGate | undefined {
  return state === undefined ? undefined : new Map(Object.entries(state.gates)).get(key);
}

function authors(world: CorrectionWorld, activityType: string): ExecuteActivityFnInput[] {
  return world.calls.filter((call) => call.activityType === activityType);
}

function rejectedDetail(call: ExecuteActivityFnInput) {
  return approved(call, {
    decision: 'rejected',
    comments: 'the corrected delivery still misses it',
    payload: { verdict: 'revise' },
    failedList: [
      {
        source: 'reviewer',
        reviewer: call.activityType,
        producer: DETAIL,
        obligationId: `${DETAIL}#2`,
        ledgerDigest: 'b'.repeat(64),
        deliveryRecordId: null,
        reason: 'still missing',
        toHold: 'name the recovery',
        anchor: 'overview',
        findingId: 'R1',
      },
    ],
  });
}

describe('escaped defects reach a design correction with their own allowance (natural Temporal)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleDesignWorkflow();
  }, 120_000);

  it('CR-15: detailed-design approval on its last round, a plan-review dispute, the correction — it does not park on the carried budget', async () => {
    const world = await correctionWorld(bundle, {
      producers: [DETAIL],
      maxCycles: 1,
      name: 'own-allowance-cr15',
    });
    expect(world.states.some((state) => state.park?.kind === 'exhausted')).toBe(false);
    expect(authors(world, DETAIL)).toHaveLength(2);
    expect(authors(world, DETAIL)[1]?.designCorrection?.base.recordId).toBe(
      authors(world, DETAIL)[0]?.recordId,
    );
    const last = world.states.at(-1);
    // The spent round is kept; the allowance was raised for the correction's own review.
    expect(gateOf(last, DETAIL_GATE)).toMatchObject({ reviewRounds: 2, roundAllowance: 2 });
    expect(gateOf(last, PLAN_GATE)).toMatchObject({ reviewRounds: 2, roundAllowance: 2 });
    expect(last?.designCorrection?.progress?.[`cr/opening-${DETAIL}`]).toMatchObject({
      stage: 'resolved',
    });
  }, 180_000);

  it('parks once the correction’s own allowance is spent, and a grant carries it through', async () => {
    const world = await correctionWorld(bundle, {
      producers: [DETAIL],
      maxCycles: 1,
      name: 'own-allowance-park',
      execute: (call, current) =>
        call.activityType === 'detailed_review_l2' &&
        authors(current, 'detailed_review_l2').length === 2
          ? rejectedDetail(call)
          : undefined,
      run: async (current, handle) => {
        const deadline = Date.now() + 60_000;
        while (
          !current.states.some(
            (state) => state.park?.kind === 'exhausted' && state.park.stepKey === DETAIL_GATE,
          )
        ) {
          if (Date.now() > deadline)
            throw new Error('the correction never parked on its allowance');
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const parked = current.states.findLast((state) => state.park?.kind === 'exhausted');
        // Its own allowance (2 rounds: the one spent before, one for the correction) is spent.
        expect(gateOf(parked, DETAIL_GATE)).toMatchObject({ reviewRounds: 2, roundAllowance: 2 });
        expect(parked?.designCorrection?.stage).toBe('reopened');
        await signalV9(handle, 'grant_rounds', { budget: 'review', rounds: 1 });
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    });
    expect(authors(world, DETAIL)).toHaveLength(3);
    expect(gateOf(world.states.at(-1), DETAIL_GATE)).toMatchObject({
      reviewRounds: 3,
      roundAllowance: 3,
    });
  }, 180_000);

  it('an escape recorded at detailed-design review reaches a corrected, reviewed delivery without another reviewer finding it', async () => {
    let recorded: EscapedDesignEntry | undefined;
    const world = await correctionWorld(bundle, {
      producers: [],
      reviewRounds: [],
      name: 'escape',
      // The first plan round's capture finds the escape the detailed review recorded; once the
      // corrected delivery was handed it, it is no longer outstanding.
      escapesAt: (capture, current) => {
        if (capture !== 0) return;
        const review = authors(current, 'detailed_review_l2')[0];
        const detail = authors(current, DETAIL)[0];
        if (review?.recordId === undefined || detail?.recordId === undefined)
          throw new Error('no detailed review to have recorded the escape');
        recorded = {
          reviewRecordId: review.recordId,
          entry: {
            source: 'reviewer',
            reviewer: 'detailed_review_l2',
            producer: DETAIL,
            obligationId: `${DETAIL}#1`,
            ledgerDigest: 'e'.repeat(64),
            deliveryRecordId: detail.recordId,
            reason: 'The crash after the write has no recovery.',
            toHold: 'Recovery named in `claim:k2`.',
            anchor: 'narrative',
            findingId: 'c9',
            target: 'narrative side-effects',
          },
        };
        return [recorded];
      },
    });
    expect(world.calls.map((call) => call.activityType)).toEqual([
      'solution_architect',
      'design_review_l2',
      DETAIL,
      'detailed_review_l2',
      PLAN,
      'plan_review_l2',
      DETAIL,
      'detailed_review_l2',
      PLAN,
      'plan_review_l2',
      'developer',
      'developer',
    ]);
    const [first, corrected] = authors(world, DETAIL);
    // The corrected delivery is a revise of the accepted one, handed exactly the escape.
    expect(corrected?.designCorrection?.base.recordId).toBe(first?.recordId);
    expect(corrected?.failedList).toEqual([
      {
        ...recorded?.entry,
        deliveryRecordId: first?.recordId,
        ledgerDigest: 'b'.repeat(64),
      },
    ]);
    // No reviewer found it again: every plan and detailed review approved.
    expect(
      world.states.every((state) =>
        Object.values(state.gates).every((gate) =>
          Object.values(gate.decisions).every((decision) => decision.verdict !== 'rejected'),
        ),
      ),
    ).toBe(true);
    // The handoff completed: the corrected delivery passed its review.
    expect(world.states.at(-1)?.designCorrection?.progress?.[`cr/opening-${DETAIL}`]).toMatchObject(
      { stage: 'resolved', deliveryRef: { id: corrected?.recordId } },
    );
  }, 180_000);
});
