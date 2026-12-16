// The in-memory side of the CR store's records (one-cr-store 6.3, 6.4), as
// `PrismaCrStoreRecords.ts` keeps them: the creation's revision 1 of the functional area list and
// the checkpoint-fenced writes. The fake's writes are synchronous, so a
// checkpoint read and the change applied after it share one turn, as the row lock holds them.

import { nextAreaListRevision } from '../../../../change-requests/core/cr-store-facts/area-list.js';
import type { CrChange } from '../../../../change-requests/core/domain/cr-store/changes.js';
import { parseCrView } from '../../../../change-requests/core/domain/cr-store/view.js';
import type {
  CrCheckpoint,
  ICrCheckpointWrites,
} from '../../../../change-requests/core/ports/CrCheckpointWrites.port.js';
import type { CrApplied, CrRead } from '../../../../change-requests/core/ports/CrStore.port.js';
import type { ReviseFunctionalAreaListInput } from '../../../../change-requests/core/ports/FunctionalAreaListStore.port.js';
import { statusOf } from '../../../../change-requests/core/state/status.js';
import { validatedCrProjection } from '../../../../change-requests/core/state/validated-projection.js';
import { applyFakeCrChange } from './FakeCrStore.js';
import { projectFakeCrChange } from './FakeCrStoreIndex.js';
import type { InMemoryStore } from './store.js';

// The functional area list's clock in a store: the wall clock, strictly increasing — a revision
// stamps the CR's `updatedAt`, which age-based reads (stale_work) compare with now, so a fixed date
// would age every CR a fake creates.
const AREA_LIST_CLOCKS = new WeakMap<InMemoryStore, number>();

export function nextFakeAreaListTime(store: InMemoryStore): Date {
  const next = Math.max((AREA_LIST_CLOCKS.get(store) ?? 0) + 1, Date.now());
  AREA_LIST_CLOCKS.set(store, next);
  return new Date(next);
}

// As `seedAreaListIn`: revision 1 in the document the change request is born with, and its
// projection.
export function seedFakeAreaList(
  store: InMemoryStore,
  input: ReviseFunctionalAreaListInput,
  at: Date,
): void {
  const row = store.crDocuments.get(input.changeRequestId);
  if (row === undefined) throw new Error(`ChangeRequest ${input.changeRequestId} not found`);
  const revision = nextAreaListRevision(row.view.areaListRevisions, input, at);
  store.crDocuments.set(input.changeRequestId, {
    ...row,
    view: parseCrView({
      ...row.view,
      areaListRevisions: [...(row.view.areaListRevisions ?? []), revision],
    }),
    updatedAt: at,
  });
  projectFakeCrChange(store, input.changeRequestId, { kind: 'areaListRevised', revision });
}

// As `PrismaCrCheckpointWrites`: the checkpoint from the change request's index status and its
// state projection (`crProjections`).
export class FakeCrCheckpointWrites implements ICrCheckpointWrites {
  constructor(private readonly store: InMemoryStore) {}

  apply(
    crId: string,
    opId: string,
    decide: (read: CrRead, checkpoint: CrCheckpoint) => CrChange | null,
  ): Promise<CrApplied | null> {
    try {
      const row = this.store.crDocuments.get(crId);
      if (row === undefined) return Promise.resolve(null);
      const projection = this.store.crProjections.get(crId);
      const read: CrRead = {
        view: structuredClone(row.view),
        generation: row.generation,
        version: row.version,
      };
      // A stored projection whose identity does not match its state is refused before the
      // document is touched.
      const state = projection === undefined ? null : validatedCrProjection(crId, projection);
      const change = decide(read, {
        projection:
          state === null
            ? null
            : { generation: state.generation, seq: state.seq, status: statusOf(state) },
      });
      if (change === null) return Promise.resolve(null);
      return Promise.resolve(
        applyFakeCrChange(
          this.store,
          crId,
          { generation: row.generation, version: row.version, opId },
          change,
        ),
      );
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }
}
