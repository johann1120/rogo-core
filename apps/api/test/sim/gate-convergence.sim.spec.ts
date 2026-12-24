// The convergence rule on the real interpreter (verified-review-cycle 8.2, 8.3): natural Temporal,
// every workflow task restored from server history. The detailed-design review rejects one
// concern, the revise claims to fix it, and the next round closes it but raises two new ones
// (1 fixed, 2 new). The ask is retired (`gate-convergence-runs-to-max`, prod nexus-pipeline CR-3):
// a new run never parks on the question — the gate sends the revise, the next round approves, and
// the change request completes. Histories recorded before the marker, which asked, replay from the
// corpus (`gate-convergence-ask-*`).
//
// `ROGO_DESIGN_CORRECTION_CAPTURE_DIR=<dir>` writes each scenario's histories there as
// `gate-convergence-<name>-…` (then `pnpm histories:capture --from-dir <dir>`).

import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FailedEntry } from '../../src/change-requests/core/review-protocol/failed-list.js';
import { failedEntryId } from '../../src/change-requests/core/review-protocol/failed-list.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  approved,
  bundleDesignWorkflow,
  type CorrectionWorld,
  correctionWorld,
  DETAIL,
} from './_design-correction.js';

const REVIEWER = 'detailed_review_l2';

type ReviewerEntry = Extract<FailedEntry, { source: 'reviewer' }>;

function finding(obligation: string, target: string, toHold: string): ReviewerEntry {
  return {
    source: 'reviewer',
    reviewer: REVIEWER,
    producer: DETAIL,
    obligationId: `${DETAIL}#${obligation}`,
    ledgerDigest: 'b'.repeat(64),
    deliveryRecordId: null,
    reason: `${obligation} does not hold on ${target}`,
    toHold,
    anchor: target,
    findingId: `F${obligation}`,
    target,
  };
}

const A = finding('1', 'overview', 'the recovery is named');
const B = finding('2', 'side-effects', 'every write is listed');
const C = finding('3', 'observability', 'the failure is logged');

function authors(world: CorrectionWorld, activityType: string): ExecuteActivityFnInput[] {
  return world.calls.filter((call) => call.activityType === activityType);
}

// Round 1 rejects A; round 2 closes A and raises B and C; any later round approves.
function execute(call: ExecuteActivityFnInput, world: CorrectionWorld) {
  if (call.activityType === REVIEWER) {
    const round = authors(world, REVIEWER).length;
    if (round === 1) return rejectedWith([A], []);
    if (round === 2) return rejectedWith([B, C], [A]);
    return approved(call);
  }
  // A revise: one `fixes` row per entry it was handed.
  if (call.activityType === DETAIL && (call.failedList?.length ?? 0) > 0) {
    return approved(call, {
      payload: {
        fixes: (call.failedList ?? []).map((entry, index) => ({
          part: entry.source === 'reviewer' ? (entry.target ?? 'overview') : 'overview',
          entries: [failedEntryId(entry, index)],
          reason: 'changed to hold it',
        })),
      },
    });
  }
  return;

  function rejectedWith(entries: readonly ReviewerEntry[], closed: readonly ReviewerEntry[]) {
    return approved(call, {
      decision: 'rejected',
      comments: 'not yet',
      payload: {
        verdict: 'revise',
        closedRows: closed.map((entry) => ({
          id: `${encodeURIComponent(entry.producer)}:${encodeURIComponent(entry.obligationId ?? '')}@${encodeURIComponent(entry.target ?? '-')}`,
          status: 'closed',
          evidence: [entry.target],
        })),
      },
      failedList: entries,
    });
  }
}

describe('a gate that does not converge runs to its round budget (natural Temporal)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleDesignWorkflow();
  }, 120_000);

  it('new ≥ fixed sends the revise, never the question; the next round approves', async () => {
    const world = await correctionWorld(bundle, {
      producers: [],
      reviewRounds: [],
      name: 'runs-to-max',
      fixturePrefix: 'gate-convergence',
      execute,
      run: async (_current, handle) => {
        expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    });
    expect(
      world.states.some(
        (state) =>
          state.park?.kind === 'gate_blocked' && state.park.cause.code === 'not_converging',
      ),
    ).toBe(false);
    expect(authors(world, DETAIL)).toHaveLength(3);
    expect(authors(world, REVIEWER)).toHaveLength(3);
    // The second revise was handed round 2's findings.
    expect(
      authors(world, DETAIL)[2]?.failedList?.map((entry) =>
        entry.source === 'reviewer' ? entry.obligationId : entry.source,
      ),
    ).toEqual([B.obligationId, C.obligationId]);
  }, 180_000);
});
