'use client';

// The change request's high-level design, from its header's More menu
// (_plans/high-level-design/plan.md, 8.1): the latest design the architect
// submitted — a finalized `payload` or an accepted `submitted`, never an
// unfinished draft (`contractPayload`) — and nothing for a design without a
// high-level design, or before any design.

import { useMemo } from 'react';
import {
  type DetailedDesignModel,
  fromDetailedDesign,
  partNamesOf,
} from '@/change-requests/components/detailed-design/view-model';
import {
  fromSolutionDesign,
  type HighLevelDesignModel,
} from '@/change-requests/components/high-level-design/view-model';
import { withoutPanelMembers } from '@/change-requests/lib/panel';

import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { contractPayload } from './stepPanelKit';

const DESIGN_STEP = 'solution_architect';

/**
 * The latest submitted design among a change request's own records: the last
 * `solution_architect` record that carries a contract payload, so a redo still
 * running leaves the design it replaces on show. Null before any.
 */
export function latestDesignPayload(
  records: readonly ActivityRecordRow[],
  activityType: string = DESIGN_STEP,
): Record<string, unknown> | null {
  const designs = withoutPanelMembers(records.filter((r) => r.activityType === activityType));
  return (
    designs
      .map((r) => contractPayload(r))
      .findLast((payload): payload is Record<string, unknown> => payload !== null) ?? null
  );
}

/**
 * The change request's high-level design, for the header's button and the
 * bottom panel's tab alike: null before any design, or for one without it.
 */
export function useCrHighLevelDesign(
  records: readonly ActivityRecordRow[],
  areaLabel: (id: string) => string,
): HighLevelDesignModel | null {
  const payload = useMemo(() => latestDesignPayload(records), [records]);
  return useMemo(() => fromSolutionDesign(payload, { areaLabel }), [payload, areaLabel]);
}

/**
 * The change request's detailed design, for the bottom panel's tab: the latest the detailed
 * design step submitted, null before any.
 */
export function useCrDetailedDesign(
  records: readonly ActivityRecordRow[],
  areaLabel: (id: string) => string,
): DetailedDesignModel | null {
  const payload = useMemo(() => latestDesignPayload(records, 'detailed_design'), [records]);
  // The parts its files serve, by their names in the high-level design.
  const partName = useMemo(() => partNamesOf(latestDesignPayload(records)), [records]);
  return useMemo(
    () => fromDetailedDesign(payload, { areaLabel, partName }),
    [payload, areaLabel, partName],
  );
}
