// How the store-backed ports of the CR's own records write (_plans/one-cr-store.md, 6.3 and 6.4),
// as the asks do (`human-loop/asks/cr-store-asks.ts`): read the document, decide on it — the
// guarded transition the old table made with one `UPDATE … WHERE` — and apply the one change for
// it; a write that lost a race (a stale version, or a generation moved meanwhile) decides again on
// the document it reads next. Each call is one operation: its id is the decision's name and the
// call's own, so a retry inside the call carries it and another caller's identical transition is a
// different operation.

import { randomUUID } from 'node:crypto';

import type { CrChange } from '../domain/cr-store/changes.js';
import {
  CrGenerationMismatchError,
  type CrRead,
  CrStaleVersionError,
  type ICrStore,
} from '../ports/CrStore.port.js';

// How often a write decides again after losing a race before it gives up.
const ATTEMPTS = 8;

// What a write decides on the document it read: the change and its operation id, or nothing to do.
export type CrDecision = { readonly change: CrChange; readonly opId: string } | null;

export interface CrWritten {
  // The document the write ends on; null when the change request has no CR store row.
  readonly read: CrRead | null;
  // The last decision named a change and it was applied.
  readonly applied: boolean;
}

export async function writeThroughStore(
  store: ICrStore,
  crId: string,
  decide: (read: CrRead) => CrDecision,
): Promise<CrWritten> {
  const call = randomUUID();
  let read = await store.read(crId);
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    if (read === null) return { read: null, applied: false };
    const decision = decide(read);
    if (decision === null) return { read, applied: false };
    try {
      const applied = await store.apply(
        crId,
        { generation: read.generation, version: read.version, opId: `${decision.opId}:${call}` },
        decision.change,
      );
      return { read: applied, applied: true };
    } catch (error) {
      const lost =
        error instanceof CrStaleVersionError || error instanceof CrGenerationMismatchError;
      if (!lost || attempt >= ATTEMPTS) throw error;
      read = await store.read(crId);
    }
  }
  return { read, applied: false };
}

// The first change request the index finds holding the record, read; null when none does.
export async function readOwner(
  store: ICrStore,
  found: readonly string[],
): Promise<{ crId: string; read: CrRead } | null> {
  const crId = found[0];
  if (crId === undefined) return null;
  const read = await store.read(crId);
  return read === null ? null : { crId, read };
}

export const isoOf = (date: Date | null): string | null =>
  date === null ? null : date.toISOString();
export const dateOf = (iso: string | null): Date | null => (iso === null ? null : new Date(iso));
