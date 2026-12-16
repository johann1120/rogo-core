// Implementing work, as the overlap hold reads it (`hold.ts`): a feature of its own
// (_plans/mvp-rework/10-cr-orchestration.md, steps 1 and 4). Pure.
//
// Implementing work: an open change request that has started and either has no stop point or whose
// release is claimed, plus completed ones whose merge is not seen yet. One started with a stop and
// not released is designing: it holds nothing and is held by nothing until its release (designs
// run in parallel, whatever their functional areas). Without a stop point (the setting at `none`,
// or one started before it) started work is implementing work, as it always was.

import type { DispatchChangeRequest, DispatchFacts, StartedWork } from '../facts/facts.js';
import { type PlaceInput, placeOf } from '../place/place.js';

export function startedWorkOf(cr: DispatchChangeRequest): StartedWork {
  return {
    id: cr.ref.id,
    station: cr.ref.station,
    repositoryId: cr.ref.repositoryId,
    declared: cr.declared,
    designed: cr.designed,
    files: cr.files,
    changed: cr.changed.map((c) => ({
      functionalAreaId: c.functionalAreaId,
      viaHubsOnly: c.viaHubsOnly,
    })),
    startedAt: cr.basis.startedAt,
    claimed: cr.claimed,
    releasedAt: cr.stop?.releasedAt ?? null,
  };
}

// Started, and implementing: no stop point, or released from it.
export function isImplementing(cr: PlaceInput): boolean {
  return cr.ref.started && placeOf(cr) !== 'designing';
}

// Every piece of implementing work in the facts: open change requests that started (or were
// claimed) and are not designing, and completed ones whose merge is not seen yet.
export function implementingWork(
  facts: Pick<DispatchFacts, 'changeRequests' | 'unmerged'>,
): StartedWork[] {
  return [...facts.changeRequests.filter((cr) => isImplementing(cr)), ...facts.unmerged].map((cr) =>
    startedWorkOf(cr),
  );
}

// Running: implementing and not a claimed draft — what can be paused.
export function runningWork(facts: Pick<DispatchFacts, 'changeRequests'>): StartedWork[] {
  return facts.changeRequests
    .filter((cr) => isImplementing(cr) && !cr.claimed && placeOf(cr) === 'running')
    .map((cr) => startedWorkOf(cr));
}
