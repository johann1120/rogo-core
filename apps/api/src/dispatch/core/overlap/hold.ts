import { STATION_IDS } from '@rogo/api-schemas';
// The overlap hold (_plans/functional-areas/functional-area-hierarchy.md, Phase 5; decisions
// 1.7–1.10; a feature of its own, `dispatch/core/overlap/`, _plans/mvp-rework/10-cr-orchestration.md): whether a change request waits for started work, decided here and nowhere else. The
// report, `mayStartAlone`, `actOn` and the start admission all ask this module. Pure.
//
// A change request is held while a functional area it declares meets a functional area of
// started work it has no permission to run beside. Derived on every read, never stored; it is a
// fact of its own beside readiness (`rule.readiness-decided-once`: readiness is the chain's, the
// hold never feeds it).
//
// - Started work: every change request whose pipeline has started and whose merge has not been
//   seen — running, parked, paused, a draft its start has claimed, completed with its PR open.
// - Meet: what `collide` (`facts/meet.ts`) says, the one rule the overlaps and the design currency
//   ask too: the same functional area, one under the other or one above it, at any depth; siblings
//   never. Within a repository through its tree; across two only through a capability, whose
//   links hold. Former ids are read as what they became. A cross-cutting functional area
//   (`shared` among them) and every one under one meets nothing.
// - Report-only, never holding: a changed functional area every file of which is on the hub list
//   (`viaHubsOnly`).
// - Sharing no file lets them through (_plans/dispatcher-keeps-work-moving.md, 6.2; `files.ts`):
//   two pieces of work in one repository whose file sets are both known and complete and share no
//   file meet nowhere (`metOf` is empty), whatever their functional areas; a permission is still
//   kept and compared on the functional areas alone (`areasMetOf`). An unknown or
//   incomplete set, or two repositories, holds as the functional areas say.
// - Every blocker is listed, not the first.
// - A permission (earlier = the blocker, later = the held one) removes that blocker while what it
//   was granted on still stands (`permitted`): both change requests' declared functional areas,
//   read as they are now, equal those at the grant (`declaredKeyOf`, the grant's ids read as they
//   are now as well), and where the two meet now is no wider than where they met then (`areasMetOf`,
//   both resolved) — a rename alone lapses nothing; a hierarchy change, or work that reached
//   further, that makes new pairs meet lapses it. One work item is no exemption.
// - A repository whose code map cannot be trusted (`invalid`) holds every start of its own as
//   `code_map_invalid`: nothing starts on its own against it.
//
// Mid-run (1.10): two running change requests that came to meet with no permission — the
// later-started one is the one to pause (`pausesOf`).

import type { WorkFiles } from '@rogo/api-schemas';

import type { AreaTree } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { resolveTreeIds } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import type { DispatchChangeRequest, DispatchFacts, StartedWork } from '../facts/facts.js';
import { overlapCollide as collide } from '../facts/meet.js';
import type { CapabilityMapEntry } from '../ports/CapabilityMap.port.js';
import type { StoredPermission } from '../ports/DispatchStore.port.js';
import { filesApart } from './files.js';
import { implementingWork } from './work.js';

// The change request asking to start.
export interface HoldCandidate {
  id: string;
  repositoryId: string;
  // Its declared functional areas, as recorded: former ids are resolved here.
  declared: readonly string[];
  // Where its detailed design lands, once it has one (_plans/mvp-rework/10-cr-orchestration.md,
  // "Designed areas"): they hold like declared ones.
  designed?: readonly string[];
  // The files its work touches (6.2, `files.ts`); absent or null, unknown.
  files?: WorkFiles | null;
}

export type HoldPermission = Pick<
  StoredPermission,
  | 'earlierChangeRequestId'
  | 'laterChangeRequestId'
  | 'declaredAtGrant'
  | 'earlierDeclaredAtGrant'
  | 'metAtGrant'
>;

// One side of a pair, as a permission reads it: a draft has changed nothing yet.
export interface PermissionParty {
  id: string;
  repositoryId: string;
  declared: readonly string[];
  changed?: readonly { functionalAreaId: string; viaHubsOnly: boolean }[];
  // Where its detailed design lands (10, "Designed areas"): part of where a pair meets, so a
  // permission granted before the design lapses once the design widens the meet.
  designed?: readonly string[];
  // The files its work touches (6.2, `files.ts`); absent or null, unknown.
  files?: WorkFiles | null;
}

export interface HoldWorld {
  trees: ReadonlyMap<string, AreaTree>;
  capabilities: readonly CapabilityMapEntry[];
  // The live permissions (not revoked).
  permissions: readonly HoldPermission[];
}

export interface HoldInput extends HoldWorld {
  candidate: HoldCandidate;
  started: readonly StartedWork[];
}

export interface Blocker {
  changeRequestId: string;
  // The waiting one's own functional areas where it meets this one, in its own order.
  functionalAreas: string[];
}

export interface Hold {
  held: boolean;
  reason: 'overlap' | 'code_map_invalid' | null;
  // Every blocker: started work it meets with no live permission.
  waitsFor: Blocker[];
}

// What a permission is keyed on: the later one's declared functional areas as they are now —
// former ids resolved, each once, sorted. A permission whose `declaredAtGrant` differs has lapsed.
export function declaredKeyOf(tree: AreaTree | undefined, declared: readonly string[]): string[] {
  return [...new Set(resolveTreeIds(tree, declared))].toSorted((a, b) => a.localeCompare(b));
}

// The ids of a piece of work that can hold, or be held: its declared ones, where its detailed
// design lands (10, "Designed areas"), and for started work the ones it changed beyond the hub
// files. Whether two collide, cross-cutting ones never, is `collide`'s.
function holdingIds(party: Pick<PermissionParty, 'declared' | 'changed' | 'designed'>): string[] {
  return [
    ...new Set([
      ...party.declared,
      ...(party.designed ?? []),
      ...(party.changed ?? []).filter((c) => !c.viaHubsOnly).map((c) => c.functionalAreaId),
    ]),
  ];
}

// Where `a`'s ids meet `b`'s: `a`'s own ids that collide with any of `b`'s, in `a`'s order.
function meetingOf(
  world: Pick<HoldWorld, 'trees' | 'capabilities'>,
  a: { repositoryId: string; ids: readonly string[] },
  b: { repositoryId: string; ids: readonly string[] },
): string[] {
  const facts: Pick<DispatchFacts, 'trees' | 'capabilities'> = world;
  return a.ids.filter((aId) =>
    b.ids.some(
      (bId) =>
        collide(
          facts,
          { repositoryId: a.repositoryId, functionalAreaId: aId },
          { repositoryId: b.repositoryId, functionalAreaId: bId },
        ) !== null,
    ),
  );
}

// Where `later` meets `earlier` on functional areas alone: `later`'s own holding ids (declared,
// designed, and changed beyond the hub files) that meet any of `earlier`'s. What a permission keeps
// at its grant (`metAtGrant`) and compares with at every read: a person allows two pieces of work
// on where their functional areas meet, files or none.
export function areasMetOf(
  world: Pick<HoldWorld, 'trees' | 'capabilities'>,
  earlier: PermissionParty,
  later: PermissionParty,
): string[] {
  return meetingOf(
    world,
    { repositoryId: later.repositoryId, ids: holdingIds(later) },
    { repositoryId: earlier.repositoryId, ids: holdingIds(earlier) },
  );
}

// Where `later` meets `earlier` as the hold reads it: `areasMetOf`, and none when the two are known
// to share no file (6.2, `filesApart`).
export function metOf(
  world: Pick<HoldWorld, 'trees' | 'capabilities'>,
  earlier: PermissionParty,
  later: PermissionParty,
): string[] {
  return filesApart(earlier, later) ? [] : areasMetOf(world, earlier, later);
}

const sameKey = (a: readonly string[], b: readonly string[]): boolean =>
  a.join('\n') === b.join('\n');

// Whether a live permission lets `later` start, or keep running, beside `earlier`. It stands
// while what the person saw still holds: the later one's declared functional areas and the
// earlier one's, each read as they are now (`declaredKeyOf`), equal those at the grant, and every
// functional area where the two meet now is one where they met then. Anything else — either
// scope changed, or a hierarchy change or further work made new pairs meet — lapses it.
export function permitted(
  world: Pick<HoldWorld, 'trees' | 'capabilities' | 'permissions'>,
  earlier: PermissionParty,
  later: PermissionParty,
): boolean {
  const pair = world.permissions.filter(
    (p) => p.earlierChangeRequestId === earlier.id && p.laterChangeRequestId === later.id,
  );
  if (pair.length === 0) return false;
  const laterTree = world.trees.get(later.repositoryId);
  const earlierTree = world.trees.get(earlier.repositoryId);
  const laterKey = declaredKeyOf(laterTree, later.declared);
  const earlierKey = declaredKeyOf(earlierTree, earlier.declared);
  const met = resolveTreeIds(laterTree, areasMetOf(world, earlier, later));
  // What the grant stored is read as it is now too: ids recorded under a map that has since
  // renamed or split them resolve through `formerly` exactly as the declared ones do, so a
  // renaming of the code map alone lapses nothing.
  return pair.some((p) => {
    const metThen = new Set(resolveTreeIds(laterTree, p.metAtGrant));
    return (
      sameKey(declaredKeyOf(laterTree, p.declaredAtGrant), laterKey) &&
      sameKey(declaredKeyOf(earlierTree, p.earlierDeclaredAtGrant), earlierKey) &&
      met.every((id) => metThen.has(id))
    );
  });
}

// Whether the candidate waits, and for what: every piece of started work it meets.
export function holdOf(input: HoldInput): Hold {
  const { candidate } = input;
  const waitsFor: Blocker[] = [];
  for (const work of input.started) {
    if (work.repositoryId !== candidate.repositoryId) continue;
    if (work.id === candidate.id) continue;
    const functionalAreas = metOf(input, work, candidate);
    if (functionalAreas.length === 0) continue;
    if (permitted(input, work, candidate)) continue;
    waitsFor.push({ changeRequestId: work.id, functionalAreas });
  }
  if (input.trees.get(candidate.repositoryId)?.invalid === true) {
    return { held: true, reason: 'code_map_invalid', waitsFor };
  }
  return waitsFor.length === 0
    ? { held: false, reason: null, waitsFor }
    : { held: true, reason: 'overlap', waitsFor };
}

// Whether two running ones may run together: a live permission for the pair, either way round,
// that has not lapsed (`permitted`).
function permittedPair(world: HoldWorld, a: StartedWork, b: StartedWork): boolean {
  return permitted(world, a, b) || permitted(world, b, a);
}

// The later-started of two: a claimed start is the latest, one whose time was not recorded the
// earliest; on a tie, the one whose id sorts last, so exactly one of a pair is later. One with a
// stop point counts from its release, when it went into implementation
// (_plans/mvp-rework/10-cr-orchestration.md, act 2).
export function startedLater(a: StartedWork, b: StartedWork): boolean {
  const at = (w: StartedWork): number => {
    if (w.claimed) return Number.POSITIVE_INFINITY;
    const from = w.releasedAt ?? w.startedAt;
    return from === null ? Number.NEGATIVE_INFINITY : Date.parse(from);
  };
  if (at(a) !== at(b)) return at(a) > at(b);
  return a.id.localeCompare(b.id) > 0;
}

export interface Pause {
  // The later-started one: the one to pause.
  changeRequestId: string;
  // The earlier-started running work it meets with no permission.
  waitsFor: Blocker[];
}

// Mid-run (1.10): among running change requests, each that meets an earlier-started one with no
// permission for the pair (either way round: once both run, a pair let run together stays so
// while the permission has not lapsed), with every such one. Both sides' declared
// and changed functional areas count, hub-only changes and cross-cutting ones never.
function beforeBuild(work: StartedWork): boolean {
  return (
    work.station !== undefined && STATION_IDS.indexOf(work.station) < STATION_IDS.indexOf('build')
  );
}

// What one running change request waits for: each earlier-started one it meets with no permission.
function blockersOf(
  world: HoldWorld,
  running: readonly StartedWork[],
  later: StartedWork,
): Blocker[] {
  const waitsFor: Blocker[] = [];
  for (const earlier of running) {
    if (beforeBuild(earlier) || earlier.id === later.id || !startedLater(later, earlier)) continue;
    const functionalAreas = metOf(world, earlier, later);
    if (functionalAreas.length === 0 || permittedPair(world, earlier, later)) continue;
    waitsFor.push({ changeRequestId: earlier.id, functionalAreas });
  }
  return waitsFor;
}

export function pausesOf(world: HoldWorld, running: readonly StartedWork[]): Pause[] {
  const out: Pause[] = [];
  for (const later of running) {
    if (beforeBuild(later)) continue;
    const waitsFor = blockersOf(world, running, later);
    if (waitsFor.length > 0) out.push({ changeRequestId: later.id, waitsFor });
  }
  return out;
}

// ── over the Dispatcher's facts ─────────────────────────────────────────────

// The hold of one change request of the facts, against every other piece of started work in
// them, and `alsoStarted` (the starts made earlier in this pass).
export function holdIn(
  facts: Pick<
    DispatchFacts,
    'changeRequests' | 'unmerged' | 'trees' | 'capabilities' | 'permissions'
  >,
  cr: DispatchChangeRequest,
  alsoStarted: readonly StartedWork[] = [],
): Hold {
  return holdOf({
    candidate: {
      id: cr.ref.id,
      repositoryId: cr.ref.repositoryId,
      declared: cr.declared,
      designed: cr.designed,
      files: cr.files,
    },
    started: [...implementingWork(facts), ...alsoStarted],
    trees: facts.trees,
    capabilities: facts.capabilities,
    permissions: facts.permissions,
  });
}
