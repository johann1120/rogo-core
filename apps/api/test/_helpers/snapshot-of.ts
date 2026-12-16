// A spec's snapshot of a progress (one-cr-store 8.5): the `CrState` an `ICrStateReader` serves, its
// record ids stated by the spec where the store would derive them from the attempts' placement.

import type { CrProgressState, CrState } from '@rogo/api-schemas';

import {
  type ProgressRecords,
  snapshotOfProgressState,
} from '../../src/change-requests/core/state/progress-records.js';

export function snapshotOf(
  state: CrProgressState,
  records: Partial<ProgressRecords> = {},
): CrState {
  return snapshotOfProgressState(state, {
    steps: records.steps ?? {},
    gates: records.gates ?? {},
    park: records.park ?? [],
  });
}
