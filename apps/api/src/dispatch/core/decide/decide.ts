// The single admission decision: each candidate's conflict with the work in flight, worked out in
// sync. Pure.
import type { DispatchChangeRequest, DispatchFacts } from '../facts/facts.js';
import { repositorySettingsOf } from '../facts/facts.js';
import { collide } from '../facts/meet.js';
import { type HoldWorld, permitted } from '../overlap/hold.js';
import { startedWorkOf } from '../overlap/work.js';
import { pairKeyOf } from '../overlap-score/evidence.js';
import { defaultOverlapResources } from '../overlap-score/resources/index.js';
import { candidatesOf, codeWindowOf, runningOf } from '../place/window.js';
import type { OverlapDegree } from '../ports/OverlapScoreStore.port.js';

export interface PairDegree {
  degree: OverlapDegree;
  reason: string;
  blocking: ConflictWith | null;
}

export interface StartDecision extends PairDegree {
  candidate: DispatchChangeRequest;
  allowance: OverlapDegree;
}

export function allowanceOf(running: number): 1 | 3 | 4 {
  if (running === 0) return 4;
  return running === 1 ? 3 : 1;
}

// How much a candidate starting would conflict with the work in flight in its repository, worked
// out in sync from facts each time it is asked (no job, no stored score, nothing to wait for):
//   1  nothing in flight, or no functional area and no file in common with any of it
//   2  a functional area in common (or either side's areas unknown), no file in common
//   3  a file in common (a hub file — an append registry — does not count), or changes unreadable
//   4  the same lines of a file in common (their committed hunks overlap)
//   5  the same table or model, a migration the other depends on, the workflow version
// The highest that applies to any one change request in flight is the candidate's score; that
// change request is what it conflicts with. `_plans/dispatch-strategy/strategy.md`'s scale.
export type AreaWorld = Pick<DispatchFacts, 'trees' | 'capabilities'>;

export interface ConflictWith {
  leftChangeRequestId: string;
  rightChangeRequestId: string;
  pairKey: string;
  degree: OverlapDegree;
  reason: string;
}

function areasOf(cr: DispatchChangeRequest): string[] {
  return [
    ...new Set([
      ...cr.declared,
      ...cr.designed,
      ...cr.changed.filter((a) => !a.viaHubsOnly).map((a) => a.functionalAreaId),
    ]),
  ];
}

function areasMeet(a: DispatchChangeRequest, b: DispatchChangeRequest, world: AreaWorld): boolean {
  const repositoryId = a.ref.repositoryId;
  return areasOf(a).some((l) =>
    areasOf(b).some(
      (r) =>
        collide(
          world,
          { repositoryId, functionalAreaId: l },
          { repositoryId, functionalAreaId: r },
        ) !== null,
    ),
  );
}

function sharedFiles(
  a: DispatchChangeRequest,
  b: DispatchChangeRequest,
  world: AreaWorld,
): string[] {
  const hubs = new Set(
    (world.trees.get(a.ref.repositoryId)?.hubs ?? []).map((path) => path.toLowerCase()),
  );
  const theirs = new Set(b.files?.paths.map((path) => path.toLowerCase()));
  return (a.files?.paths ?? []).filter(
    (path) => theirs.has(path.toLowerCase()) && !hubs.has(path.toLowerCase()),
  );
}

// A 5 from what both change: the same table or model, a migration the other depends on, the
// workflow version (`resources/rules.ts`). A side whose changes could not be read is a 3, never
// counted as apart; one with no code yet has nothing to collide with.
function collisionOf(
  candidate: DispatchChangeRequest,
  other: DispatchChangeRequest,
): { degree: 3 | 5; reason: string } | null {
  const left = candidate.resources;
  const right = other.resources;
  if (left === 'unreadable' || right === 'unreadable')
    return {
      degree: 3,
      reason: `the changes of ${left === 'unreadable' ? candidate.ref.displayNumber : other.ref.displayNumber} could not be read: a collision cannot be ruled out`,
    };
  if (left == null || right == null) return null;
  const found = defaultOverlapResources.collision({ left, right });
  return found === null
    ? null
    : { degree: 5, reason: `collides with ${other.ref.displayNumber}: ${found}` };
}

// Whether both change overlapping base lines of one path (their committed hunks).
function linesMeet(a: DispatchChangeRequest, b: DispatchChangeRequest, path: string): boolean {
  const linesOf = (cr: DispatchChangeRequest) =>
    new Map(Object.entries(cr.changedLines ?? {})).get(path) ?? [];
  const left = linesOf(a);
  const right = linesOf(b);
  return left.some(([from, to]) => right.some(([start, end]) => from <= end && start <= to));
}

// One change request in flight against the candidate.
export function conflictOf(
  candidate: DispatchChangeRequest,
  other: DispatchChangeRequest,
  world: AreaWorld,
): ConflictWith {
  const pairKey = pairKeyOf(candidate.ref.id, other.ref.id);
  const [left = candidate.ref.id, right = other.ref.id] = pairKey.split(':');
  const base = { leftChangeRequestId: left, rightChangeRequestId: right, pairKey };
  const collision = collisionOf(candidate, other);
  if (collision !== null) return { ...base, degree: collision.degree, reason: collision.reason };
  const files = sharedFiles(candidate, other, world);
  const sameLines = files.filter((path) => linesMeet(candidate, other, path));
  if (sameLines.length > 0)
    return {
      ...base,
      degree: 4,
      reason: `the same lines as ${other.ref.displayNumber} in ${sameLines.slice(0, 5).join(', ')}`,
    };
  if (files.length > 0)
    return {
      ...base,
      degree: 3,
      reason: `files in common with ${other.ref.displayNumber}: ${files.slice(0, 5).join(', ')}`,
    };
  if (areasOf(candidate).length === 0 || areasOf(other).length === 0)
    return {
      ...base,
      degree: 2,
      reason: `functional areas unknown beside ${other.ref.displayNumber}: not counted as apart`,
    };
  if (areasMeet(candidate, other, world))
    return {
      ...base,
      degree: 2,
      reason: `a functional area in common with ${other.ref.displayNumber}, no file in common`,
    };
  return {
    ...base,
    degree: 1,
    reason: `no functional area or file in common with ${other.ref.displayNumber}`,
  };
}

function inFlightBeside(
  candidate: DispatchChangeRequest,
  window: readonly DispatchChangeRequest[],
): DispatchChangeRequest[] {
  return window.filter(
    (other) =>
      other.ref.id !== candidate.ref.id && other.ref.repositoryId === candidate.ref.repositoryId,
  );
}

// The candidate's score against everything in flight, and the one it conflicts with most.
export function degreeOf(
  candidate: DispatchChangeRequest,
  window: readonly DispatchChangeRequest[],
  world: AreaWorld,
): PairDegree {
  let highest: PairDegree = {
    degree: 1,
    reason: 'nothing in flight in this repository',
    blocking: null,
  };
  for (const other of inFlightBeside(candidate, window)) {
    const conflict = conflictOf(candidate, other, world);
    if (highest.blocking === null || conflict.degree > highest.degree)
      highest = { degree: conflict.degree, reason: conflict.reason, blocking: conflict };
  }
  return highest;
}

// What in flight holds it: a collision always; else its worst conflict above the allowance, unless a
// person let the two run together or overrode it.
export function blockingScoreOf(
  candidate: DispatchChangeRequest,
  window: readonly DispatchChangeRequest[],
  allowance: number,
  facts: HoldWorld,
  override = false,
): ConflictWith | null {
  const blockers = inFlightBeside(candidate, window)
    .map((other) => ({ other, conflict: conflictOf(candidate, other, facts) }))
    .filter(
      ({ other, conflict }) =>
        // A collision holds whoever asks; anything else only above the allowance, unless a person
        // overrode it or let the two run together.
        conflict.degree === 5 ||
        (conflict.degree > allowance &&
          !override &&
          !permitted(facts, startedWorkOf(other), startedWorkOf(candidate)) &&
          !permitted(facts, startedWorkOf(candidate), startedWorkOf(other))),
    )
    .map(({ conflict }) => conflict);
  return (
    blockers.toSorted((a, b) => b.degree - a.degree || a.pairKey.localeCompare(b.pairKey))[0] ??
    null
  );
}

export function withinAllowance(
  candidate: DispatchChangeRequest,
  window: readonly DispatchChangeRequest[],
  allowance: number,
  facts: HoldWorld,
  override = false,
): boolean {
  return blockingScoreOf(candidate, window, allowance, facts, override) === null;
}

export function nextStart(
  facts: DispatchFacts,
  released: readonly DispatchChangeRequest[] = [],
): StartDecision | null {
  const releasedIds = new Set(released.map((cr) => cr.ref.id));
  const window = [
    ...new Map([...codeWindowOf(facts), ...released].map((cr) => [cr.ref.id, cr])).values(),
  ];
  const options: StartDecision[] = [];
  for (const candidate of candidatesOf(facts)) {
    if (releasedIds.has(candidate.ref.id)) continue;
    const repositoryId = candidate.ref.repositoryId;
    const running = new Set(
      [
        ...runningOf(facts, repositoryId),
        ...released.filter((cr) => cr.ref.repositoryId === repositoryId),
      ].map((cr) => cr.ref.id),
    ).size;
    const max = repositorySettingsOf(facts, repositoryId).maxImplementing;
    if (max > 0 && running >= max) continue;
    const allowance = allowanceOf(running);
    const pair = degreeOf(candidate, window, facts);
    if (pair.degree === 5 || !withinAllowance(candidate, window, allowance, facts)) continue;
    options.push({ candidate, allowance, ...pair });
  }
  return (
    options.toSorted(
      (a, b) =>
        a.degree - b.degree ||
        (a.candidate.stop?.stoppedAt ?? a.candidate.readySince ?? '').localeCompare(
          b.candidate.stop?.stoppedAt ?? b.candidate.readySince ?? '',
        ) ||
        a.candidate.ref.id.localeCompare(b.candidate.ref.id),
    )[0] ?? null
  );
}
