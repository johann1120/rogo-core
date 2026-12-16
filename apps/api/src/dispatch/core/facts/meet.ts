// Where two functional areas meet (_plans/functional-areas/functional-area-hierarchy.md, Phase 2;
// capabilities, chunk 10). Neutral (_plans/mvp-rework/10-cr-orchestration.md, step 1): the
// overlap hold, the Dispatcher's overlaps and the design currency all read it (`collide`).

import {
  type AreaTree,
  resolveTreeIds,
  treeAncestorsOf,
  treeMeet,
} from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import type { CapabilityMapEntry } from '../ports/CapabilityMap.port.js';
import type { DispatchFacts } from './facts.js';

// ── functional areas ────────────────────────────────────────────────────────
//
// The tree is each repository's code map as the functional area store builds it, from the
// definitions (a functional area with no folder of its own is in it), walked with the store's
// one tree walk (_plans/functional-areas/functional-area-hierarchy.md, Phase 2). An id may be a
// former one (a store keeps what it was given, step 2.4): every question here resolves it to
// what it is now first, a split to all of its parts.

// Whether two functional areas of one repository meet: the same, one under the other, or one
// above it — either side read as it is now. (Members of one capability meet too, chunk 10.)
export function meet(tree: AreaTree | undefined, a: string, b: string): boolean {
  if (a === b) return true;
  const bs = resolveTreeIds(tree, [b]);
  return resolveTreeIds(tree, [a]).some((x) => bs.some((y) => treeMeet(tree, x, y)));
}

// The capability a functional area of a repository counts in: one with a member that is it or
// above it (a member counts with everything under it). Null for none.
export function capabilityOf(
  capabilities: readonly CapabilityMapEntry[],
  tree: AreaTree | undefined,
  repositoryId: string,
  functionalAreaId: string,
): CapabilityMapEntry | null {
  const reached = new Set(
    resolveTreeIds(tree, [functionalAreaId]).flatMap((id) => [id, ...treeAncestorsOf(tree, id)]),
  );
  return (
    capabilities.find((c) =>
      c.members.some(
        (m) =>
          m.repositoryId === repositoryId &&
          resolveTreeIds(tree, [m.functionalAreaId]).some((id) => reached.has(id)),
      ),
    ) ?? null
  );
}

// Whether two functional areas, maybe of two repositories, count as one: they meet in one
// repository (`capability` null), or both count in one capability (that one). Null: they do not.
export function meetAcross(
  facts: Pick<DispatchFacts, 'trees' | 'capabilities'>,
  a: { repositoryId: string; functionalAreaId: string },
  b: { repositoryId: string; functionalAreaId: string },
): { capability: CapabilityMapEntry | null } | null {
  if (a.repositoryId === b.repositoryId) {
    return meet(facts.trees.get(a.repositoryId), a.functionalAreaId, b.functionalAreaId)
      ? { capability: null }
      : null;
  }
  const ca = capabilityOf(
    facts.capabilities,
    facts.trees.get(a.repositoryId),
    a.repositoryId,
    a.functionalAreaId,
  );
  const cb = capabilityOf(
    facts.capabilities,
    facts.trees.get(b.repositoryId),
    b.repositoryId,
    b.functionalAreaId,
  );
  return ca !== null && ca.id === cb?.id ? { capability: ca } : null;
}

// Whether a functional area is cross-cutting: it, or a functional area above it, is marked so (every
// change touches them, so they never hold and never overlap). A former id is when everything it
// became is.
export function isCrossCutting(tree: AreaTree | undefined, id: string): boolean {
  const crossCutting = new Set(
    (tree?.areas ?? []).filter((area) => area.crossCutting).map((area) => area.id),
  );
  if (crossCutting.size === 0) return false;
  return resolveTreeIds(tree, [id]).every(
    (current) =>
      crossCutting.has(current) || treeAncestorsOf(tree, current).some((a) => crossCutting.has(a)),
  );
}

// ── where two pieces of work collide ────────────────────────────────────────
//
// The one rule the overlap hold (`overlap/hold.ts`), the Dispatcher's overlaps (`rules/overlaps.ts`)
// and the design currency (`design-currency/landed.ts`) ask; none of them decides it on its own.
// Two functional areas collide when they meet (`meetAcross`: the same, one under the other or one
// above it; siblings never; across two repositories only through a capability) and neither is
// cross-cutting nor under a cross-cutting one (`isCrossCutting`). A file counts in the lowest
// functional area it is in (`resolveLabels`), so two files collide when their functional areas do.
export interface AreaOf {
  repositoryId: string;
  functionalAreaId: string;
}

// Whether two functional areas, maybe of two repositories, collide; null for not.
export function collide(
  facts: Pick<DispatchFacts, 'trees' | 'capabilities'>,
  a: AreaOf,
  b: AreaOf,
): { capability: CapabilityMapEntry | null } | null {
  if (
    isCrossCutting(facts.trees.get(a.repositoryId), a.functionalAreaId) ||
    isCrossCutting(facts.trees.get(b.repositoryId), b.functionalAreaId)
  ) {
    return null;
  }
  return meetAcross(facts, a, b);
}

// Whether the code map still has it: as it is, or as what a former id became. An id neither
// defined nor listed in any `formerly` is gone.
export function inCodeMap(tree: AreaTree | undefined, id: string): boolean {
  return resolveTreeIds(tree, [id]).some((c) => tree?.areas.some((area) => area.id === c) === true);
}

// Overlap is repository-local. Capability context stays available through collide/meetAcross
// for landed work and functional-area questions.
export function overlapCollide(
  facts: Pick<DispatchFacts, 'trees' | 'capabilities'>,
  a: AreaOf,
  b: AreaOf,
): ReturnType<typeof collide> {
  return a.repositoryId === b.repositoryId ? collide(facts, a, b) : null;
}
