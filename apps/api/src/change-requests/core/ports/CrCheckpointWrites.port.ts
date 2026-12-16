// A CR store write that also holds while the change request stands where its caller saw it
// (_plans/one-cr-store.md, 6.3 and 6.4): until the store owns the status and the checkpoint
// (Phase 8), the state projection keeps them, so a write that is only right at one checkpoint —
// a step-in retired by the owner decision of exactly this generation and seq, a merge conflict's
// proposal taken only while its change request is parked or ended — decides under the change
// request's lock, with the checkpoint read in the same transaction as the document it applies to.
// The Postgres adapter is `PrismaCrCheckpointWrites` (the store's adapter); the fake,
// `FakeCrCheckpointWrites`.

import type { CrChange } from '../domain/cr-store/changes.js';
import type { CrApplied, CrRead } from './CrStore.port.js';

export interface CrCheckpoint {
  // The state projection's generation, seq and canonical status (its validated state's); null
  // when the change request has none.
  readonly projection: {
    readonly generation: number;
    readonly seq: number;
    readonly status: string;
  } | null;
}

export interface ICrCheckpointWrites {
  // Under the change request's lock: `decide` sees the document and the checkpoint as they are
  // now; its change, when it names one, is applied at the document's own version under `opId`.
  // Null when it names none, or the change request has no CR store row.
  apply(
    crId: string,
    opId: string,
    decide: (read: CrRead, checkpoint: CrCheckpoint) => CrChange | null,
  ): Promise<CrApplied | null>;
}
