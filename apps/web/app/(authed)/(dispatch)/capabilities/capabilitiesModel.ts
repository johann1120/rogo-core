// The Capabilities page as the screen reads it (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 10, "The page"). Pure, no React.
//
// - A capability's members by repository, each with its name in today's code map (null: "not in
//   the code map", kept so a person fixes a rename) and how many functional areas are under it:
//   a member counts with everything under it.
// - The member picker's options: each repository a group, its tree indented, cross-cutting
//   functional areas left out (as the suggestions leave them out), level 3 folded under its
//   level 2 until a search, which shows each row's parent path (as the functional area picker
//   does, _plans/functional-areas/functional-area-hierarchy.md 4.3). One taken by another
//   capability — itself, or on its branch of the tree — cannot be picked, and says by which, as
//   the api refuses it (`IN_ANOTHER_CAPABILITY`); a member saved under a former id counts as
//   what it became, there and in the rows the dialog ticks.
// - What the dialog checks before it sends: a name, not the name of another capability, and a
//   member at least.

import type {
  Capability,
  CapabilityMember,
  FunctionalArea,
  RepositoryFunctionalAreas,
} from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import {
  ancestorPath,
  currentIdsOf,
  foldsOf,
  pathOf,
  rechoose,
  treeOrder,
} from '@/governance/components/functional-areas/areaTree';
import type { ComboboxOption } from '@/shared/components/ui/combobox';

/** What the page is for, under its title. */
export const PURPOSE =
  'One functional area across repositories. Overlaps, what landed and the Functional areas view count a capability’s members as one. Each member counts with everything under it.';

/** A member's identity, `repositoryId:functionalAreaId`: a React key and a picker value. */
export function memberKey(member: CapabilityMember): string {
  return `${member.repositoryId}:${member.functionalAreaId}`;
}

function areasOf(
  repositories: readonly RepositoryFunctionalAreas[],
  repositoryId: string,
): readonly FunctionalArea[] {
  return repositories.find((r) => r.repositoryId === repositoryId)?.areas ?? [];
}

/** Every functional area under `id` in its map, at any depth, not itself. */
export function areasUnder(areas: readonly FunctionalArea[], id: string): string[] {
  return areas
    .filter((area) => area.id !== id && pathOf(areas, area.id).some((above) => above.id === id))
    .map((area) => area.id);
}

// The same functional area, or one above the other.
function onOneBranch(areas: readonly FunctionalArea[], a: string, b: string): boolean {
  if (a === b) return true;
  return (
    pathOf(areas, a).some((above) => above.id === b) ||
    pathOf(areas, b).some((above) => above.id === a)
  );
}

// ── The list ────────────────────────────────────────────────────────────────

export interface MemberView extends CapabilityMember {
  /** Its name in today's code map; null when it is no longer there. */
  readonly name: string | null;
  /** How many functional areas are under it. */
  readonly under: number;
}

export interface RepositoryMembers {
  readonly repositoryId: string;
  readonly repositoryName: string;
  readonly members: readonly MemberView[];
}

/** A capability's members, by repository in the order first met. */
export function membersByRepository(
  capability: Capability,
  repositories: readonly RepositoryFunctionalAreas[],
): RepositoryMembers[] {
  const groups = new Map<string, { repositoryName: string; members: MemberView[] }>();
  for (const member of capability.members) {
    const group = groups.get(member.repositoryId) ?? {
      repositoryName: member.repositoryName,
      members: [],
    };
    groups.set(member.repositoryId, group);
    const areas = areasOf(repositories, member.repositoryId);
    group.members.push({
      repositoryId: member.repositoryId,
      functionalAreaId: member.functionalAreaId,
      name: member.functionalAreaName,
      under:
        member.functionalAreaName === null ? 0 : areasUnder(areas, member.functionalAreaId).length,
    });
  }
  return [...groups].map(([repositoryId, group]) => ({ repositoryId, ...group }));
}

/** "3 members in 2 repositories". */
export function membersLine(capability: Capability): string {
  const repositories = new Set(capability.members.map((m) => m.repositoryId)).size;
  return `${countOf(capability.members.length, 'member')} in ${countOf(repositories, 'repository', 'repositories')}`;
}

/** "and the one under it", "and the 3 under it"; '' for none. */
export function underWords(under: number): string {
  if (under === 0) return '';
  return under === 1 ? 'and the one under it' : `and the ${String(under)} under it`;
}

/** Where "What open work touches it" goes: the Functional areas view, Across repositories. */
export function openWorkHref(capabilityId: string): string {
  const params = new URLSearchParams({ view: 'areas', repo: 'across', area: capabilityId });
  return `/delivery?${params.toString()}`;
}

// ── The dialog ──────────────────────────────────────────────────────────────

/**
 * Why a functional area cannot be a member of the capability being edited (`self`; null for a
 * new one): "in Payments" when another capability has it, "a branch of Payments" when it is
 * above or under one of that capability's members. Null when it can.
 */
export function takenBy(
  capabilities: readonly Capability[],
  repositories: readonly RepositoryFunctionalAreas[],
  self: string | null,
  member: CapabilityMember,
): string | null {
  const areas = areasOf(repositories, member.repositoryId);
  for (const other of capabilities) {
    if (other.id === self) continue;
    const why = heldBy(other, areas, member);
    if (why !== null) return why;
  }
  return null;
}

// How one other capability holds a functional area: "in X", "a branch of X", or null.
function heldBy(
  other: Capability,
  areas: readonly FunctionalArea[],
  member: CapabilityMember,
): string | null {
  for (const theirs of other.members) {
    if (theirs.repositoryId !== member.repositoryId) continue;
    // Saved under an id the map has since renamed or split: what it became, as the api reads it.
    const current = currentIdsOf(areas, theirs.functionalAreaId);
    const ids = current.length === 0 ? [theirs.functionalAreaId] : current;
    if (ids.includes(member.functionalAreaId)) return `in ${other.name}`;
    if (ids.some((id) => onOneBranch(areas, id, member.functionalAreaId))) {
      return `a branch of ${other.name}`;
    }
  }
  return null;
}

const NO_CODE_MAP = 'No code map yet, so there are no functional areas to pick.';
const NO_AREAS = 'Its code map declares no functional areas yet.';

/** The member picker's options across the customer's repositories. */
export function memberOptions(
  repositories: readonly RepositoryFunctionalAreas[],
  capabilities: readonly Capability[],
  self: string | null,
): ComboboxOption[] {
  return repositories.flatMap((repository) => {
    const { repositoryId, repositoryName } = repository;
    const functional = repository.areas.filter((area) => !area.crossCutting);
    if (functional.length === 0) {
      return [
        {
          value: `none:${repositoryId}`,
          label: repository.hasCodeMap ? NO_AREAS : NO_CODE_MAP,
          group: repositoryName,
          disabled: true,
          keywords: [repositoryName],
        },
      ];
    }
    const rows = treeOrder(functional);
    const folds = foldsOf(rows);
    return rows.map(({ area, depth }): ComboboxOption => {
      const member = { repositoryId, functionalAreaId: area.id };
      const why = takenBy(capabilities, repositories, self, member);
      const path = ancestorPath(repository.areas, area.id);
      const under = folds.get(area.id);
      return {
        value: memberKey(member),
        label: area.name,
        aside: why ?? area.id,
        depth,
        group: repositoryName,
        disabled: why !== null,
        // While a search hides the tree, the row says where it sits.
        ...(path === '' ? {} : { context: path }),
        ...(under === undefined
          ? {}
          : { collapsedUnder: memberKey({ repositoryId, functionalAreaId: under }) }),
        // A search for the id, the repository or a parent's name finds it too.
        keywords: [
          area.id,
          repositoryName,
          ...pathOf(repository.areas, area.id)
            .slice(0, -1)
            .map((above) => above.name),
        ],
      };
    });
  });
}

/**
 * The members after the picker's keys changed (`chosenKeys` of the current ones, changed by a
 * pick): a current member stays, one the code maps no longer know included, and one saved under
 * a former id stays as it was until the row of what it became is unpicked; a new key joins the end.
 */
export function membersOf(
  keys: readonly string[],
  current: readonly CapabilityMember[],
  repositories: readonly RepositoryFunctionalAreas[],
): CapabilityMember[] {
  const known = new Map<string, CapabilityMember>();
  for (const repository of repositories) {
    for (const area of repository.areas) {
      const member = { repositoryId: repository.repositoryId, functionalAreaId: area.id };
      known.set(memberKey(member), member);
    }
  }
  return rechoose(repositories, current, keys, (key) => known.get(key));
}

export interface CapabilityDraft {
  readonly name: string;
  readonly purpose: string;
  readonly members: readonly CapabilityMember[];
}

export interface DraftErrors {
  readonly name?: string;
  readonly members?: string;
  readonly general?: string;
}

/** What the dialog says before it sends anything; empty when the draft can go. */
export function checkDraft(
  draft: CapabilityDraft,
  capabilities: readonly Capability[],
  self: string | null,
  customerName: string,
): DraftErrors {
  const name = draft.name.trim();
  let nameError: string | undefined;
  if (name === '') nameError = 'Name the capability.';
  else if (
    capabilities.some((c) => c.id !== self && c.name.trim().toLowerCase() === name.toLowerCase())
  ) {
    nameError = `${customerName} already has a capability of that name.`;
  }
  const membersError =
    draft.members.length === 0 ? 'Pick at least one functional area.' : undefined;
  return {
    ...(nameError === undefined ? {} : { name: nameError }),
    ...(membersError === undefined ? {} : { members: membersError }),
  };
}
