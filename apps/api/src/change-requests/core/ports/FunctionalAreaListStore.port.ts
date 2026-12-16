// The change request's functional area list, revision by revision
// (_plans/mvp-rework/15-functional-domain-gates.md, "Data"): `change_requests.functional_area_list_revisions`.
//
// `revise` is the ONE writer. In one transaction it inserts revision n+1 (the whole list, with
// `changes` computed against revision n) and merges the current revision's projection into the
// CR row's `metadata.areas` — so dispatch, admission, the web and similarity, which read the
// projection, can never disagree with the agents, which read the list.

import type {
  CrFunctionalAreaEntry,
  DroppedFunctionalArea,
  FunctionalAreaListRevision,
  FunctionalAreaRevisedBy,
} from '@rogo/api-schemas';

// The current list: its revision number, its entries, and whether the CR is gated — some
// revision is `cr_intake`'s. A CR with no intake revision is from before 15: every new rule
// skips it and approval still promotes its design's map proposal.
export interface CurrentFunctionalAreaList {
  revision: number;
  entries: CrFunctionalAreaEntry[];
  gated: boolean;
}

export interface ReviseFunctionalAreaListInput {
  changeRequestId: string;
  entries: readonly CrFunctionalAreaEntry[];
  dropped?: readonly DroppedFunctionalArea[];
  revisedBy: FunctionalAreaRevisedBy;
  // The auth subject for `person`.
  actor?: string | null;
  activityRecordId?: string | null;
}

export interface IFunctionalAreaListStore {
  current(changeRequestId: string): Promise<CurrentFunctionalAreaList | null>;
  // Every revision, oldest first.
  history(changeRequestId: string): Promise<FunctionalAreaListRevision[]>;
  // Inserts the next revision and writes the projection, in one transaction. Returns it.
  revise(input: ReviseFunctionalAreaListInput): Promise<FunctionalAreaListRevision>;
}

let _impl: IFunctionalAreaListStore | undefined;

export function registerFunctionalAreaListStore(impl: IFunctionalAreaListStore): void {
  _impl = impl;
}

export function getFunctionalAreaListStore(): IFunctionalAreaListStore {
  if (!_impl) {
    throw new Error('IFunctionalAreaListStore not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

// For the readers that must run where no store is wired (a unit-level gate, a test host): no
// store reads as no list, which is the pre-15 path. Production always wires one.
export function findFunctionalAreaListStore(): IFunctionalAreaListStore | null {
  return _impl ?? null;
}

export function resetFunctionalAreaListStore(): void {
  _impl = undefined;
}
