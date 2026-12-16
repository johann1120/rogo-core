// The change request's functional area list through the CR store (one-cr-store 6.4):
// `IFunctionalAreaListStore`, kept as it was, over `doc.areaListRevisions`. `revise` is the ONE
// writer: revision n+1 (the whole list, `changes` against revision n) applied as one change, and the
// store projects it into the change request's `metadata.areas` in the same write — so dispatch,
// admission, the web and similarity, which read the projection, never disagree with the agents,
// which read the list.

import { randomUUID } from 'node:crypto';

import type {
  CrFunctionalAreaEntry,
  CrViewAreaListRevision,
  DroppedFunctionalArea,
  FunctionalAreaListChanges,
  FunctionalAreaListRevision,
} from '@rogo/api-schemas';

import type { CrChange } from '../domain/cr-store/changes.js';
import { diffFunctionalAreaLists } from '../domain/functional-area-list.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import type {
  CurrentFunctionalAreaList,
  IFunctionalAreaListStore,
  ReviseFunctionalAreaListInput,
} from '../ports/FunctionalAreaListStore.port.js';
import { writeThroughStore } from './write.js';

type RevisedList = Extract<CrChange, { kind: 'areaListRevised' }>['revision'];

// A revision of a document as the port reads it.
export function areaListRevisionOf(row: CrViewAreaListRevision): FunctionalAreaListRevision {
  return {
    revision: row.revision,
    revisedBy: row.revisedBy,
    actor: row.actor,
    activityRecordId: row.activityRecordId,
    entries: row.entries as unknown as CrFunctionalAreaEntry[],
    dropped: row.dropped as unknown as DroppedFunctionalArea[],
    changes: row.changes as unknown as FunctionalAreaListChanges,
    createdAt: row.createdAt,
  };
}

// A revision of a document as its table's row was, in its column order.
export function areaListRowOf(crId: string, row: CrViewAreaListRevision) {
  return {
    id: row.id,
    changeRequestId: crId,
    revision: row.revision,
    revisedBy: row.revisedBy,
    actor: row.actor,
    activityRecordId: row.activityRecordId,
    entries: row.entries,
    dropped: row.dropped,
    changes: row.changes,
    createdAt: row.createdAt,
  };
}

// Revision n+1 of the list a document holds: the whole list and what it changed against n.
export function nextAreaListRevision(
  revisions: readonly CrViewAreaListRevision[] | undefined,
  input: ReviseFunctionalAreaListInput,
  at: Date,
  id: string = randomUUID(),
): RevisedList {
  const previous = revisions?.at(-1);
  const before = (previous?.entries ?? []) as unknown as CrFunctionalAreaEntry[];
  return {
    id,
    revision: (previous?.revision ?? 0) + 1,
    revisedBy: input.revisedBy,
    actor: input.actor ?? null,
    activityRecordId: input.activityRecordId ?? null,
    entries: structuredClone([...input.entries]),
    dropped: structuredClone([...(input.dropped ?? [])]),
    changes: diffFunctionalAreaLists(before, input.entries),
    createdAt: at.toISOString(),
  };
}

export class CrStoreFunctionalAreaList implements IFunctionalAreaListStore {
  constructor(
    private readonly store: () => ICrStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async current(changeRequestId: string): Promise<CurrentFunctionalAreaList | null> {
    const read = await this.store().read(changeRequestId);
    const revisions = read?.view.areaListRevisions ?? [];
    const last = revisions.at(-1);
    if (last === undefined) return null;
    return {
      revision: last.revision,
      entries: structuredClone(last.entries) as unknown as CrFunctionalAreaEntry[],
      gated: revisions.some((row) => row.revisedBy === 'cr_intake'),
    };
  }

  async history(changeRequestId: string): Promise<FunctionalAreaListRevision[]> {
    const read = await this.store().read(changeRequestId);
    const revisions = read?.view.areaListRevisions ?? [];
    return revisions.map((row) => areaListRevisionOf(structuredClone(row)));
  }

  async revise(input: ReviseFunctionalAreaListInput): Promise<FunctionalAreaListRevision> {
    const at = this.now();
    const id = randomUUID();
    const written = await writeThroughStore(this.store(), input.changeRequestId, (read) => {
      const revision = nextAreaListRevision(read.view.areaListRevisions, input, at, id);
      return {
        change: { kind: 'areaListRevised', revision },
        opId: `areas:${id}:r${String(revision.revision)}`,
      };
    });
    const done = written.applied
      ? written.read?.view.areaListRevisions?.find((row) => row.id === id)
      : undefined;
    if (done === undefined) {
      throw new Error(`ChangeRequest ${input.changeRequestId} not found`);
    }
    return areaListRevisionOf(structuredClone(done));
  }
}
