// The rules of a capability's members (_plans/initiatives-and-epics/detailed-design-stage4.md, 10).
// Pure, over the customer's capabilities and each repository's code map as a tree.
//
// - One capability per branch of the tree: a member is refused when it, or one of its ancestors
//   or descendants in the same repository's code map, is a member of another capability;
//   otherwise a child would count in its parent's capability and its own. (The unique key covers
//   the same functional area; this covers the tree.)
// - A member counts with everything under it, as a functional area does (R28).
//
// The tree is walked by the code map's one traversal (`treeAncestorsOf`, `treeMeet`: validated,
// cycle-safe), and every id — a member's, a stored one, the one asked about — resolves its
// former ids first (`resolveTreeIds`): a member saved under an id the central list has since
// renamed or split still counts, for every functional area it became
// (functional-area-hierarchy 2.4).

import {
  resolveTreeIds,
  treeAncestorsOf,
  treeMeet,
} from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import type { CapabilityMapEntry } from '../ports/CapabilityMap.port.js';

import { CapabilityRefusedError } from './errors.js';

// One repository's code map as these rules read it: its functional areas, their parents and the
// ids they were known by. An `AreaTree` is one.
export interface CapabilityTree {
  areas: readonly { id: string; parent: string | null; formerly: readonly string[] }[];
}

// Each repository's code map, by repository id.
export type Trees = ReadonlyMap<string, CapabilityTree>;

// Whether two functional areas of one repository are on one branch: the same, or one above the
// other — after former ids resolve, so an old id is on the branch of every area it became.
export function onOneBranch(tree: CapabilityTree | undefined, a: string, b: string): boolean {
  const as = resolveTreeIds(tree, [a]);
  const bs = resolveTreeIds(tree, [b]);
  return as.some((x) => bs.some((y) => treeMeet(tree, x, y)));
}

export function checkMembers(
  members: readonly { repositoryId: string; functionalAreaId: string }[],
  others: readonly CapabilityMapEntry[],
  trees: Trees,
): void {
  const clashes = members.filter((member) =>
    others.some((other) =>
      other.members.some(
        (theirs) =>
          theirs.repositoryId === member.repositoryId &&
          onOneBranch(
            trees.get(member.repositoryId),
            theirs.functionalAreaId,
            member.functionalAreaId,
          ),
      ),
    ),
  );
  if (clashes.length > 0) {
    throw new CapabilityRefusedError(
      'IN_ANOTHER_CAPABILITY',
      `${clashes.map((m) => m.functionalAreaId).join(', ')} ${clashes.length === 1 ? 'is' : 'are'} already counted in another capability, itself or through a functional area above or under it.`,
      { members: clashes },
    );
  }
}

// The capability a functional area of a repository counts in: the one with a member that is it
// or above it. Null for none.
export function capabilityOf(
  capabilities: readonly CapabilityMapEntry[],
  trees: Trees,
  repositoryId: string,
  functionalAreaId: string,
): CapabilityMapEntry | null {
  const tree = trees.get(repositoryId);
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
