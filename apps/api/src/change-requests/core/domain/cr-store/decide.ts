// Read, decide, apply — the write loop of a port kept over the CR store (one-cr-store Phase 6;
// the asks' `CrStorePersonAsks` is its first shape). A caller decides its change on the document it
// read; a write that lost a race (a stale version, or another write moved the generation under a
// caller that fences by the document's own) is decided again on the document read next. A decision
// of nothing writes nothing.

import { randomUUID } from 'node:crypto';

import {
  type CrApplied,
  type CrFence,
  CrGenerationMismatchError,
  type CrRead,
  CrStaleVersionError,
  type ICrStore,
} from '../../ports/CrStore.port.js';
import type { CrChange } from './changes.js';

// How often a write decides again after losing a race before it gives up.
const ATTEMPTS = 8;

// The change and its operation id, or nothing to do. `generation`: the generation the write is
// fenced at, when it is not the document's own (evidence names the generation it belongs to).
export type CrDecision = {
  readonly change: CrChange;
  readonly opId: string;
  readonly generation?: number;
} | null;

export interface CrDecided {
  // The document the write ends on: the applied one, or the one read when nothing was to do.
  readonly read: CrRead;
  readonly applied: CrApplied | null;
}

// Null when the change request has no CR row. Each call is one operation: its id is the decision's
// name and the call's own, so a retry inside the call carries it and another caller's identical
// transition is another operation. `write` replaces `apply` for a change written with more than the
// document (evidence with its blob). A write fenced at a generation of its own is never decided
// again on a generation mismatch: that refusal is final.
export async function decideAndApply(
  store: ICrStore,
  crId: string,
  decide: (read: CrRead) => CrDecision,
  write: (fence: CrFence, change: CrChange) => Promise<CrApplied> = (fence, change) =>
    store.apply(crId, fence, change),
): Promise<CrDecided | null> {
  const call = randomUUID();
  let read = await store.read(crId);
  for (let attempt = 1; ; attempt += 1) {
    if (read === null) return null;
    const decision = decide(read);
    if (decision === null) return { read, applied: null };
    const fence: CrFence = {
      generation: decision.generation ?? read.generation,
      version: read.version,
      opId: `${decision.opId}:${call}`,
    };
    try {
      const applied = await write(fence, decision.change);
      return { read: applied, applied };
    } catch (error) {
      const lost =
        error instanceof CrStaleVersionError ||
        (error instanceof CrGenerationMismatchError && decision.generation === undefined);
      if (!lost || attempt >= ATTEMPTS) throw error;
      read = await store.read(crId);
    }
  }
}
