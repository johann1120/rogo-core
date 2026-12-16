// Which activities are the design's (post-deploy-bench 0.2): the two design doers and their
// review gates, by the reviewer activity's prefix. Shared by the design suite's measurers.

import type { TimingRow } from '../../../../change-requests/core/timing/timing-report.js';
import { DESIGN_DOERS, type DesignDoer } from '../framework/domain.js';

// The review gate of each design level, by the reviewer activity's prefix.
export function gateOf(doer: DesignDoer): string {
  return doer === 'solution_architect' ? 'design_review_l' : 'detailed_design_review_l';
}

export function isDesignActivity(activity: string): boolean {
  return DESIGN_DOERS.some((doer) => activity === doer || activity.startsWith(gateOf(doer)));
}

/** The design rows that ran on this CR: seeded rows are the seed's, not this run's. */
export function designRows(rows: readonly TimingRow[]): TimingRow[] {
  return rows.filter((row) => isDesignActivity(row.activityType) && !row.seeded);
}
