// The run audit, the bench measurers and `cr:timing` read a level record's parts through the
// contract reader (plan-review-on-the-shared-doer-reviewer-base 2.6), so a record reads the same in
// either layout. Over the captured records (0.4): each answer, on the records as stored (legacy)
// and on the same records moved into the delivery layout (`deliveryLayoutOf`, part by part), is
// the one pinned under `behaviour-baseline/doer-reviewer/pinned/{run-audit,bench,timing}`. Never
// re-records: `behaviour-baseline.spec.ts` owns the pins.

import { deliveryLayoutOf, isDeliveryLayout } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { reviewersOf } from '../../../src/change-requests/core/doer-reviewer/level.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { buildTimingReport } from '../../../src/change-requests/core/timing/timing-report.js';
import { planningPlanMeasurer } from '../../../src/run-insights/core/bench/measurers/planning-plan.js';
import {
  doerReviewerAuditOf,
  doerReviewerBenchOf,
  doerReviewerTimingOf,
} from '../../fixtures/behaviour-baseline/doer-reviewer/pins.js';
import {
  type CapturedCr,
  capturedCrs,
} from '../../fixtures/behaviour-baseline/doer-reviewer/records.js';
import {
  benchRecordsOf,
  plain,
  timingSourceOf,
} from '../../fixtures/behaviour-baseline/doer-reviewer/views.js';
import { readFixtureJson } from '../../fixtures/behaviour-baseline/pinned.js';

const DOERS = new Set(LEVELS.map((level) => level.doer));
const REVIEWERS = new Set(LEVELS.flatMap((level) => reviewersOf(level)));

function sideOf(activityType: string): 'doer' | 'reviewer' | null {
  if (DOERS.has(activityType)) return 'doer';
  return REVIEWERS.has(activityType) ? 'reviewer' : null;
}

// The CR with every level record's output moved into the delivery layout; every other record (a
// triage, an intake, a verification: no level's) keeps its own step output.
function inDeliveryLayout(cr: CapturedCr): { cr: CapturedCr; moved: number } {
  let moved = 0;
  const records = cr.records.map((record) => {
    const side = sideOf(record.activityType);
    if (side === null || record.outputData === null) return record;
    moved += 1;
    return { ...record, outputData: deliveryLayoutOf(record.outputData, { side }).layout };
  });
  return { cr: { ...cr, records }, moved };
}

function pinnedOf(family: string, cr: CapturedCr): unknown {
  return readFixtureJson(
    `behaviour-baseline/doer-reviewer/pinned/${family}/cr-${String(cr.crNumber)}.json`,
  );
}

// The planning suite's numbers over the CR, as the bench reads its timing report and records.
function planningOf(cr: CapturedCr): unknown {
  return plain(
    planningPlanMeasurer.measure({
      scenario: { scenario: `copy-of-prod/cr-${String(cr.crNumber)}`, expectedDepth: 'full' },
      timing: buildTimingReport(timingSourceOf(cr)),
      records: benchRecordsOf(cr),
      targetSha: null,
    }),
  );
}

const READERS = [
  ['run-audit', doerReviewerAuditOf],
  ['bench', doerReviewerBenchOf],
  ['timing', doerReviewerTimingOf],
] as const;

// The review cycle reads each delivery through its registered contract (`reviewProtocolReads`).
beforeAll(() => {
  registerActivityContracts();
});

describe('the run audit, the bench and cr:timing read a level record in either layout', () => {
  it('every captured CR has level records to move, and the move gives the delivery layout', () => {
    for (const cr of capturedCrs()) {
      const { cr: moved, moved: count } = inDeliveryLayout(cr);
      expect(count, `cr-${String(cr.crNumber)}`).toBeGreaterThan(0);
      const levelRecords = moved.records.filter(
        (record) => sideOf(record.activityType) !== null && record.outputData !== null,
      );
      expect(levelRecords.every((record) => isDeliveryLayout(record.outputData))).toBe(true);
      expect(cr.records.some((record) => isDeliveryLayout(record.outputData))).toBe(false);
    }
  });

  for (const [family, read] of READERS) {
    describe(family, () => {
      // The legacy records against the same pins are behaviour-baseline.spec.ts's.
      for (const cr of capturedCrs()) {
        it(`cr-${String(cr.crNumber)}: the same records in the delivery layout read as pinned`, () => {
          expect(read(inDeliveryLayout(cr).cr)).toEqual(pinnedOf(family, cr));
        });
      }
    });
  }

  // The planning suite's measurer is not pinned (no captured CR passed plan review): its numbers
  // off the delivery layout are its numbers off the records as stored.
  describe('the planning measurer', () => {
    for (const cr of capturedCrs()) {
      it(`cr-${String(cr.crNumber)}: the same numbers in either layout`, () => {
        expect(planningOf(inDeliveryLayout(cr).cr)).toEqual(planningOf(cr));
      });
    }
    it('reads the plan the planner delivered', () => {
      const phases = capturedCrs().map(
        (cr) =>
          (planningOf(inDeliveryLayout(cr).cr) as { planning: { phases: number | null } }).planning
            .phases,
      );
      expect(phases.some((count) => typeof count === 'number' && count > 0)).toBe(true);
    });
  });
});
