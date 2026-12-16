// The in-memory CR store's index and projection for the CR's own records (one-cr-store 6.3, 6.4),
// as `PrismaCrStore.ts` keeps them: the index's jsonb containment (`holding`) and the functional
// area list's projection onto the change request's row. `FakeCrStore` runs both.

import type { CrChange } from '../../../../change-requests/core/domain/cr-store/changes.js';
import { projectionPatch } from '../../../../change-requests/core/domain/functional-area-list.js';
import type { CrIndexedSection } from '../../../../change-requests/core/ports/CrStore.port.js';
import type { InMemoryStore } from './store.js';

// jsonb's `@>`: every key of an object probe holds a contained value; every element of an array
// probe is contained by some element of the value.
export function jsonContains(value: unknown, probe: unknown): boolean {
  if (Array.isArray(probe)) {
    return (
      Array.isArray(value) &&
      probe.every((wanted) => value.some((one) => jsonContains(one, wanted)))
    );
  }
  if (probe !== null && typeof probe === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return Object.entries(probe).every(
      // eslint-disable-next-line security/detect-object-injection -- `key` is the probe's own, checked present
      ([key, wanted]) => key in record && jsonContains(record[key], wanted),
    );
  }
  return value === probe;
}

// As `PrismaCrIndex.holding`: the change requests, oldest first, whose section holds an element
// containing the probe.
export function fakeHolding(
  store: InMemoryStore,
  section: CrIndexedSection,
  probe: Readonly<Record<string, unknown>>,
  options: { readonly statuses?: readonly string[]; readonly limit?: number } = {},
): string[] {
  return (
    [...store.crDocuments.values()]
      .filter((row) => options.statuses === undefined || options.statuses.includes(row.status))
      // eslint-disable-next-line security/detect-object-injection -- `section` is the closed `CrIndexedSection` union
      .filter((row) => jsonContains(row.view[section] ?? [], [probe]))
      .toSorted(
        (a, b) =>
          (store.changeRequests.get(a.crId)?.createdAt.getTime() ?? 0) -
            (store.changeRequests.get(b.crId)?.createdAt.getTime() ?? 0) ||
          a.crId.localeCompare(b.crId),
      )
      .slice(0, options.limit ?? 1000)
      .map((row) => row.crId)
  );
}

// As `projectCrChangeIn`: a functional area list revision onto the change request's
// `metadata.areas`, the row's `updatedAt` its time.
export function projectFakeCrChange(store: InMemoryStore, crId: string, change: CrChange): void {
  if (change.kind !== 'areaListRevised') return;
  const cr = store.changeRequests.get(crId);
  if (cr === undefined) return;
  const at = new Date(change.revision.createdAt);
  store.changeRequests.set(crId, {
    ...cr,
    metadata: {
      ...cr.metadata,
      ...projectionPatch(
        change.revision.entries,
        change.revision.revisedBy,
        change.revision.actor,
        at,
      ),
    },
    updatedAt: at,
  });
}
