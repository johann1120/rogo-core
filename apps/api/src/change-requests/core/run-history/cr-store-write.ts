// One write of the CR store as a port implementation makes it (one-cr-store 6.1, 6.2; the shape of
// `CrStorePersonAsks.write`, Phase 4): read the document, decide the change on it, apply it; a
// write that lost a race (a stale version, a generation another write just started) decides again
// on the document it reads next. Each call is one operation: its op id is the decision's name and
// the call's own, so a retry inside the call carries it and another caller's identical decision is
// another operation.

import { randomUUID } from 'node:crypto';

import type { CrChange } from '../domain/cr-store/changes.js';
import {
  CrGenerationMismatchError,
  type CrRead,
  CrStaleVersionError,
  CrStoreMissingError,
  type ICrStore,
} from '../ports/CrStore.port.js';

// How often a write decides again after losing a race before it gives up.
const ATTEMPTS = 8;

// What a write decides on the document it read: the change and its operation id, or nothing to do.
export type CrDecision = { readonly change: CrChange; readonly opId: string } | null;

// The document the write ends on (the one read, when nothing was to do). A change request with no
// CR row is refused (`CrStoreMissingError`).
export async function writeDecided(
  store: ICrStore,
  crId: string,
  decide: (read: CrRead) => CrDecision,
): Promise<CrRead> {
  const call = randomUUID();
  let read = await store.read(crId);
  for (let attempt = 1; ; attempt += 1) {
    if (read === null) throw new CrStoreMissingError(crId);
    const decision = decide(read);
    if (decision === null) return read;
    try {
      return await store.apply(
        crId,
        { generation: read.generation, version: read.version, opId: `${decision.opId}:${call}` },
        decision.change,
      );
    } catch (error) {
      const lost =
        error instanceof CrStaleVersionError || error instanceof CrGenerationMismatchError;
      if (!lost || attempt >= ATTEMPTS) throw error;
      read = await store.read(crId);
    }
  }
}
