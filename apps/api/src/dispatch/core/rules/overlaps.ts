// Overlaps (R10; _plans/initiatives-and-epics/detailed-design-stage4.md, 7c, "The findings").
// Pure. Two pieces of open work, each touching a functional area of the same repository
// (targets, declared or changed, as the functional area index says), where the two collide
// (`collide`, `facts/meet.ts`): one functional area is the other, under it or above it.
//
// Left out:
// - two change requests of the same work item (its plan ordered them);
// - two pieces where one comes after the other, directly or through the chain (the chain
//   sequences them already), a work item and its own change requests included;
// - cross-cutting functional areas and everything under one (every change touches them).
// A work item counts as a piece only while it has no open change request: once it has one, its
// change requests speak for it, and the same meeting is not reported twice.
// Two running change requests that came to overlap with no permission (`pausesOf`) are never
// left out: they are the one finding that says the later-started should pause (Phase 5, 1.10).
//
// Files (_plans/dispatcher-keeps-work-moving.md, 6.2; `overlap/files.ts`): whether the two share a
// file. Two change requests of one repository whose file sets are known and complete and share
// none share the functional area and no file: the overlap is reported, marked `files: 'none'`, and
// holds neither. A work item's files, and a meeting across repositories, are unknown: no mark.
//
// Strength: both changed > one changed > declared or targeted only. What it proposes orders the
// one less far along after the other; for a pair to pause, it pauses the later-started one while
// the Dispatcher does not pause it itself. `permission` is what would let the held one of a pair
// run beside the other (the hold, `hold.ts`): a draft held by started work, or the later-started
// one to pause. Its offers are built from these facts (`next-actions/finding.ts`).

import type {
  AreaTouch,
  DispatchPermissionAsk,
  DispatchProposal,
  DispatchWorkRef,
  Overlap,
  OverlapFiles,
  OverlapStrength,
  WorkFiles,
} from '@rogo/api-schemas';

import type { DispatchFacts } from '../facts/facts.js';
import { overlapCollide as collide } from '../facts/meet.js';
import { fileContactOf } from '../overlap/files.js';
import { declaredKeyOf, type Hold, holdIn, type Pause, pausesOf } from '../overlap/hold.js';
import { runningWork } from '../overlap/work.js';

interface Piece {
  ref: DispatchWorkRef;
  // Its touches, per repository: functional area → how.
  touches: Map<string, Map<string, AreaTouch['how']>>;
  workItemId: string | null;
  // The change requests it comes after (a change request), or the work items (a work item).
  after: Set<string>;
  progress: number;
  started: boolean;
  // A change request's files (6.2); null for a work item, or unknown.
  files: WorkFiles | null;
}

const STRENGTH_ORDER: readonly OverlapStrength[] = ['both_changed', 'one_changed', 'declared'];

function piecesOf(facts: DispatchFacts): Piece[] {
  const byId = new Map<string, Piece>();
  const piece = (id: string): Piece | undefined => byId.get(id);
  for (const cr of facts.changeRequests) {
    byId.set(cr.ref.id, {
      ref: cr.ref,
      touches: new Map(),
      workItemId: cr.ref.workItemId,
      after: new Set(cr.predecessors),
      progress: cr.progress,
      started: cr.ref.started,
      files: cr.files,
    });
  }
  for (const item of facts.workItems) {
    if (item.hasOpenChangeRequest) continue;
    byId.set(item.ref.id, {
      ref: item.ref,
      touches: new Map(),
      workItemId: item.ref.id,
      after: new Set(item.target.after),
      progress: 0,
      started: false,
      files: null,
    });
  }
  for (const [key, touches] of facts.touches) {
    const at = key.indexOf(':');
    const repositoryId = key.slice(0, at);
    const areaId = key.slice(at + 1);
    for (const touch of touches) {
      const p = piece(touch.id);
      if (p === undefined) continue;
      const areas = p.touches.get(repositoryId) ?? new Map<string, AreaTouch['how']>();
      // A change beats a declaration of the same functional area.
      if (areas.get(areaId) !== 'changed') areas.set(areaId, touch.how);
      p.touches.set(repositoryId, areas);
    }
  }
  return [...byId.values()];
}

// Whether one comes after the other through what each comes after, followed through the open
// pieces.
function chained(a: Piece, b: Piece, byId: ReadonlyMap<string, Piece>): boolean {
  const reaches = (from: Piece, to: string): boolean => {
    const seen = new Set<string>();
    const stack = [...from.after];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined || seen.has(id)) continue;
      if (id === to) return true;
      seen.add(id);
      stack.push(...(byId.get(id)?.after ?? []));
    }
    return false;
  };
  return reaches(a, b.ref.id) || reaches(b, a.ref.id);
}

function leftOut(a: Piece, b: Piece, byId: ReadonlyMap<string, Piece>): boolean {
  if (a.workItemId !== null && a.workItemId === b.workItemId) return true;
  return chained(a, b, byId);
}

// The holds between pieces, read once per report: each draft's (memoised) and the mid-run pauses.
interface Holds {
  of(changeRequestId: string): Hold | null;
  pauses: ReadonlyMap<string, Pause>;
  suggestPause: boolean;
}

function holdsOf(facts: DispatchFacts, suggestPause: boolean): Holds {
  const drafts = new Map(
    facts.changeRequests.filter((cr) => !cr.ref.started).map((cr) => [cr.ref.id, cr]),
  );
  const memo = new Map<string, Hold>();
  return {
    of(id) {
      const cr = drafts.get(id);
      if (cr === undefined) return null;
      const hold = memo.get(id) ?? holdIn(facts, cr);
      memo.set(id, hold);
      return hold;
    },
    pauses: new Map(pausesOf(facts, runningWork(facts)).map((p) => [p.changeRequestId, p])),
    suggestPause,
  };
}

// For a pair where one holds the other: which is held, and by which.
function heldPair(
  a: Piece,
  b: Piece,
  holds: Holds,
): { later: Piece; earlier: Piece; pause: boolean } | null {
  for (const [later, earlier] of [
    [a, b],
    [b, a],
  ] as const) {
    if (
      holds.pauses.get(later.ref.id)?.waitsFor.some((w) => w.changeRequestId === earlier.ref.id)
    ) {
      return { later, earlier, pause: true };
    }
    if (holds.of(later.ref.id)?.waitsFor.some((w) => w.changeRequestId === earlier.ref.id)) {
      return { later, earlier, pause: false };
    }
  }
  return null;
}

function permissionOf(
  facts: DispatchFacts,
  pair: { later: Piece; earlier: Piece } | null,
): DispatchPermissionAsk | null {
  if (pair === null) return null;
  const later = facts.changeRequests.find((cr) => cr.ref.id === pair.later.ref.id);
  if (later === undefined) return null;
  return {
    earlierChangeRequestId: pair.earlier.ref.id,
    laterChangeRequestId: later.ref.id,
    declared: declaredKeyOf(facts.trees.get(later.ref.repositoryId), later.declared),
  };
}

function strengthOf(aHow: AreaTouch['how'], bHow: AreaTouch['how']): OverlapStrength {
  const changed = Number(aHow === 'changed') + Number(bHow === 'changed');
  if (changed === 2) return 'both_changed';
  return changed === 1 ? 'one_changed' : 'declared';
}

function stronger(x: OverlapStrength, y: OverlapStrength): OverlapStrength {
  return STRENGTH_ORDER.indexOf(x) <= STRENGTH_ORDER.indexOf(y) ? x : y;
}

// The one to order after the other: a draft change request less far along. Null when neither
// can gain an order (both started, or a work item with no change request).
function laterOf(a: Piece, b: Piece): { later: Piece; earlier: Piece } | null {
  const candidates = [a, b].filter((p) => p.ref.kind === 'change_request' && !p.started);
  if (candidates.length === 0) return null;
  const later = candidates.toSorted((x, y) => x.progress - y.progress)[0];
  if (later === undefined) return null;
  return { later, earlier: later === a ? b : a };
}

// One overlap per pair of repositories where the two meet: in one repository, where the two
// collide; across two, where both count in one capability (chunk 10).
interface Meeting {
  met: { a: string; b: string }[];
  strength: OverlapStrength;
  capability: { id: string; name: string } | null;
}

// Where two pieces' functional areas of two repositories (maybe the same one) meet (`collide`, the
// one rule the hold asks too); null for nowhere.
function meetingIn(
  facts: DispatchFacts,
  aRepository: string,
  aAreas: ReadonlyMap<string, AreaTouch['how']>,
  bRepository: string,
  bAreas: ReadonlyMap<string, AreaTouch['how']>,
): Meeting | null {
  const met: { a: string; b: string }[] = [];
  let strength: OverlapStrength | null = null;
  let capability: { id: string; name: string } | null = null;
  for (const [aArea, aHow] of aAreas) {
    for (const [bArea, bHow] of bAreas) {
      const how = collide(
        facts,
        { repositoryId: aRepository, functionalAreaId: aArea },
        { repositoryId: bRepository, functionalAreaId: bArea },
      );
      if (how === null) continue;
      if (how.capability !== null)
        capability = { id: how.capability.id, name: how.capability.name };
      met.push({ a: aArea, b: bArea });
      const s = strengthOf(aHow, bHow);
      strength = strength === null ? s : stronger(strength, s);
    }
  }
  return strength === null ? null : { met, strength, capability };
}

// One overlap per pair of repositories where the two meet: in one repository, where a
// functional area is the other, under it or above it; across two, where both count in one
// capability (chunk 10).
function meetings(
  facts: DispatchFacts,
  a: Piece,
  b: Piece,
  workItemDisplayOf: (workItemId: string | null) => string | null,
  repositoryNameOf: (repositoryId: string) => string,
  holds: Holds,
): Overlap[] {
  const out: Overlap[] = [];
  const [first, second] = [a.ref.id, b.ref.id].toSorted((x, y) => x.localeCompare(y));
  const pick = laterOf(a, b);
  const display = pick === null ? null : workItemDisplayOf(pick.later.workItemId);
  const held = heldPair(a, b, holds);
  const permission = permissionOf(facts, held);
  let proposes: DispatchProposal | null = null;
  if (held?.pause === true) {
    proposes = holds.suggestPause ? { kind: 'pause', changeRequestId: held.later.ref.id } : null;
  } else if (pick !== null && display !== null) {
    proposes = {
      kind: 'order',
      workItemDisplay: display,
      laterChangeRequestId: pick.later.ref.id,
      earlierChangeRequestId: pick.earlier.ref.id,
    };
  }
  for (const [aRepository, aAreas] of a.touches) {
    for (const [bRepository, bAreas] of b.touches) {
      const meeting = meetingIn(facts, aRepository, aAreas, bRepository, bAreas);
      if (meeting === null) continue;
      const areasKey = meeting.met
        .map((m) => `${m.a}~${m.b}`)
        .toSorted((x, y) => x.localeCompare(y))
        .join(',');
      out.push({
        key: `overlap:${first ?? ''}:${second ?? ''}:${areasKey}`,
        a: a.ref,
        b: b.ref,
        repositoryId: aRepository,
        repositoryName: repositoryNameOf(aRepository),
        functionalAreas: meeting.met,
        strength: meeting.strength,
        ...filesOf(a, aRepository, b, bRepository),
        capability:
          meeting.capability === null
            ? null
            : { ...meeting.capability, otherRepositoryName: repositoryNameOf(bRepository) },
        proposes,
        permission,
      });
    }
  }
  return out;
}

// Whether the two share a file (6.2); nothing when unknown.
function filesOf(
  a: Piece,
  aRepository: string,
  b: Piece,
  bRepository: string,
): { files?: OverlapFiles } {
  const contact = fileContactOf(
    { repositoryId: aRepository, files: a.files },
    { repositoryId: bRepository, files: b.files },
  );
  return contact === 'unknown' ? {} : { files: contact };
}

// `suggestPause`: whether a pair to pause suggests the pause to a person — the Dispatcher does
// not pause it itself (switched off, or no pause wired).
export function overlaps(
  facts: DispatchFacts,
  workItemDisplayOf: (workItemId: string | null) => string | null,
  repositoryNameOf: (repositoryId: string) => string,
  options?: { suggestPause: boolean },
): Overlap[] {
  const pieces = piecesOf(facts);
  const byId = new Map(pieces.map((p) => [p.ref.id, p]));
  const holds = holdsOf(facts, options?.suggestPause ?? true);
  const out: Overlap[] = [];
  for (const [i, a] of pieces.entries()) {
    for (const b of pieces.slice(i + 1)) {
      if (leftOut(a, b, byId) && heldPair(a, b, holds)?.pause !== true) continue;
      out.push(...meetings(facts, a, b, workItemDisplayOf, repositoryNameOf, holds));
    }
  }
  return out.toSorted(
    (x, y) => STRENGTH_ORDER.indexOf(x.strength) - STRENGTH_ORDER.indexOf(y.strength),
  );
}
