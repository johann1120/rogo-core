// What a change request changed, placed in functional areas with TODAY's code
// map (_plans/initiatives-and-epics/detailed-design-stage3.md, decision 9 and
// chunk 5). Derived on read, never recorded: a map recorded at commit time
// goes stale the day an area is split. Pure over the store's index.

import type { CompiledAreaIndex, InFlightChangeRequest } from '@rogo/api-schemas';

import {
  definitionsOf,
  meetingIds,
  resolveIds,
} from '../../../../governance/core/code-map-driven-governance/hierarchy.js';
import { resolveLabels } from '../../../../governance/core/code-map-driven-governance/labels.js';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';
import { detailedDesignAreas, priorPayload } from '../../structured-contract/prior-outputs.js';

type Areas = InFlightChangeRequest['areas'];

// `declared` as the CR names them, former ids resolved to what they are now
// (the CR row keeps what the analyst wrote; _plans/functional-areas/
// functional-area-hierarchy.md, step 2.4). `changed` per functional area, in
// the order one was first met: a file counts under EVERY functional area it
// belongs to, so the counts may sum above the number of files (step 2.2). A
// file no functional area claims counts under `unclaimed`. A change in a
// functional area that meets none it declared — not the same, not under one,
// not above one — is `undeclared`: a fact, not a finding (the scope verdict
// never blocks). A repository with no code map places nothing: every file is
// unclaimed.
//
// A changed functional area every one of whose files is on the central list's
// hub list (`index.hubs`, exact paths; decision 1.9) is `viaHubsOnly`: the
// counts arrive without their paths, so the mark is made here, where the paths
// are. Such a change is report-only — it never holds other work (Phase 5).
export function placeChanges(
  index: CompiledAreaIndex | null,
  declared: readonly string[],
  files: readonly string[],
): Areas {
  if (index === null) return { declared: [...declared], changed: [], unclaimed: files.length };
  const counts = new Map<string, number>();
  // The functional areas a file off the hub list reached.
  const beyondHubs = new Set<string>();
  const hubs = new Set(index.hubs);
  let unclaimed = 0;
  for (const file of files) {
    const labels = resolveLabels(index, file);
    if (labels.unclaimed) {
      unclaimed += 1;
      continue;
    }
    for (const areaId of labels.areas) {
      counts.set(areaId, (counts.get(areaId) ?? 0) + 1);
      if (!hubs.has(file)) beyondHubs.add(areaId);
    }
  }
  // Everything a declared functional area meets: itself, above it, under it.
  const met = new Set(meetingIds(index, declared));
  return {
    declared: resolveIds(index, declared),
    changed: [...counts].map(([areaId, n]) => ({
      areaId,
      files: n,
      undeclared: !met.has(areaId),
      ...(!beyondHubs.has(areaId) && { viaHubsOnly: true as const }),
    })),
    unclaimed,
  };
}

// ── designed areas (_plans/mvp-rework/10-cr-orchestration.md, "Designed areas") ──

// The design outputs a change request's designed areas are read from: its latest succeeded
// detailed design's (`toOutput` hoists `areas`, 07) and its latest succeeded high-level design's
// (`payload.mapProposal`, where a new functional area names its parent). Null for none.
export interface DesignOutputs {
  detailed: Record<string, unknown> | null;
  architect: Record<string, unknown> | null;
}

export const NO_DESIGN: DesignOutputs = { detailed: null, architect: null };

// The latest succeeded record of each design step, oldest first in `records`.
export function designOutputsOf(
  records: readonly {
    activityType: string;
    status: string;
    outputData: Record<string, unknown> | null;
  }[],
): DesignOutputs {
  const latest = (activityType: string): Record<string, unknown> | null =>
    records.findLast((r) => r.activityType === activityType && r.status === 'success')
      ?.outputData ?? null;
  return { detailed: latest('detailed_design'), architect: latest('solution_architect') };
}

// The functional areas a change request's detailed design lands in (07's `detailedDesignAreas`:
// its files' and its other artifacts', `unmapped` left out), each once, as they are now: a former
// id resolved; a new id the code map does not have yet read as its parent from the high-level
// design's functional area list — or, for a design from before 15, its `mapProposal` — (conservative —
// the parent meets every child), up the chain of new ids; a
// new root area (no parent) as itself, so it meets only another change request naming it. Empty
// until a detailed design exists.
export function designedAreasOf(index: CompiledAreaIndex | null, design: DesignOutputs): string[] {
  if (design.detailed === null) return [];
  const ids = detailedDesignAreas({ detailed_design: design.detailed });
  if (index === null) return ids;
  const known = new Set(definitionsOf(index).map((d) => d.id));
  const parents = new Map([
    ...proposedParents(design.architect),
    ...listedParents(design.architect),
    ...listedParents(design.detailed),
  ]);
  const inMap = (id: string): boolean => resolveIds(index, [id]).some((c) => known.has(c));
  return [...new Set(ids.flatMap((id) => resolveIds(index, [homeOf(id, inMap, parents)])))];
}

// The parent each functional area the high-level design proposes adding names; null for a root.
function proposedParents(architect: Record<string, unknown> | null): Map<string, string | null> {
  const proposals = priorPayload<{ mapProposal: unknown[] }>(
    architect === null ? {} : { solution_architect: architect },
    'solution_architect',
  ).mapProposal;
  const parents = new Map<string, string | null>();
  for (const entry of Array.isArray(proposals) ? proposals : []) {
    const add = entry as { kind?: unknown; functionalArea?: unknown; parent?: unknown } | null;
    if (add?.kind !== 'add' || typeof add.functionalArea !== 'string') continue;
    parents.set(add.functionalArea, typeof add.parent === 'string' ? add.parent : null);
  }
  return parents;
}

// The parent each `new` entry of a design's functional area list names
// (15-functional-domain-gates): the list replaced `mapProposal`, so a design submitted after it
// names its new functional areas there — the high-level design's, completed by the detailed
// design's. Null for a root.
function listedParents(output: Record<string, unknown> | null): Map<string, string | null> {
  const payload = output === null ? null : readDoerDelivery(output).read.payloads.stored;
  const list =
    payload !== null && typeof payload === 'object'
      ? (payload as { functionalAreas?: unknown }).functionalAreas
      : undefined;
  const parents = new Map<string, string | null>();
  for (const entry of Array.isArray(list) ? list : []) {
    const created = entry as {
      status?: unknown;
      functionalAreaId?: unknown;
      parent?: unknown;
    } | null;
    if (created?.status !== 'new' || typeof created.functionalAreaId !== 'string') continue;
    parents.set(
      created.functionalAreaId,
      typeof created.parent === 'string' ? created.parent : null,
    );
  }
  return parents;
}

// Where an id counts: itself when the code map has it; else the nearest proposed ancestor the code
// map has, up the chain of new ids; else the last new id (a new root counts as itself).
function homeOf(
  id: string,
  inMap: (id: string) => boolean,
  parents: ReadonlyMap<string, string | null>,
): string {
  let current = id;
  const seen = new Set<string>();
  while (!inMap(current) && !seen.has(current)) {
    seen.add(current);
    const parent = parents.get(current) ?? null;
    if (parent === null) break;
    current = parent;
  }
  return current;
}
