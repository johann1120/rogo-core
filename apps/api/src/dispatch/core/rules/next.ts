import { stopPointExplanation } from '../../../change-requests/core/ports/StopPointExplanation.port.js';
// What runs next (R12; _plans/initiatives-and-epics/detailed-design-stage4.md, 7c, "The
// findings"). Pure. In order:
// 1. drafts whose turn has come and that nothing holds (with the Dispatcher switched on, these
//    start by themselves and show in its log instead; one it could not start says why). Among
//    them, one out of date and not judged `unaffected` is `ready_out_of_date`: a released draft
//    starts fresh (_plans/functional-areas/functional-area-hierarchy.md, 1.7 and 5.5) — its
//    branch is cut at start — so it carries Start like any other, and what landed is advice
//    beside it (`advice`: its brief's edit, or its Epic's rework), with its judgement;
// 2. drafts whose turn has come that overlap running work without being held by it — the two
//    may run together, or the running one reached it only through hub files;
// 3. drafts whose turn has come that are held (Phase 5; `hold.ts`): they meet started work,
//    every piece of it listed with the permission that would let them run beside it, or their
//    repository's code map cannot be trusted. Whatever the switch: a person may start one,
//    warned;
// 4. work items To Do with nothing before them and no intake, oldest first: Start intake.
// Before them all, change requests waiting at their stop point (_plans/mvp-rework/
// 10-cr-orchestration.md): `ready_to_build`, with why the Dispatcher has not released one, Release
// for a person (warned on an overlap; none while the Dispatcher acts and an overlap holds it), and
// the design's redo when what landed made it out of date. A draft of a repository that starts with
// a stop point is never held: designs run in parallel.
// Each tier longest waiting first. Next is never dismissed.

import type { DispatchWaitsFor, NextItem, OutOfDate, Overlap } from '@rogo/api-schemas';

import { personMayStart } from '../admission.js';
import { currencyOf } from '../design-currency/currency.js';
import {
  type DispatchChangeRequest,
  type DispatchFacts,
  isWaiting,
  ownerHeld,
  releaseClaimed,
  repositorySettingsOf,
} from '../facts/facts.js';
import { type Blocker, declaredKeyOf, type Hold, holdIn } from '../overlap/hold.js';
import { releaseHold } from '../release-hold.js';

// Why the Dispatcher, switched on, did not start a ready draft (8), whatever the draft: the
// switch, the system status, the hour's starts. The hold is the draft's own (`hold.ts`).
export type Held = 'switched_off' | 'no_new_work' | 'hourly_cap';

function oldestFirst<T extends { since: string }>(items: T[]): T[] {
  return items.toSorted((a, b) => a.since.localeCompare(b.since));
}

// A work item's number without its kind's prefix (`B-17` → 17): one sequence per customer, so
// the lower number is the older work item, whatever its kind.
function numberOf(displayNumber: string): number {
  return Number(displayNumber.slice(displayNumber.lastIndexOf('-') + 1));
}

// A running (started) piece of work it overlaps without being held by it, and where: the first
// in the report's order. Every one that holds it is in its `waitsFor` instead.
function runningOverlap(
  cr: DispatchChangeRequest,
  overlaps: readonly Overlap[],
): { with: Overlap['a']; functionalAreas: string[] } | null {
  const isMe = (ref: Overlap['a']): boolean =>
    ref.kind === 'change_request' && ref.id === cr.ref.id;
  for (const overlap of overlaps) {
    let side: 'a' | 'b';
    if (isMe(overlap.a)) side = 'a';
    else if (isMe(overlap.b)) side = 'b';
    else continue;
    const other = side === 'a' ? overlap.b : overlap.a;
    if (other.kind !== 'change_request' || !other.started) continue;
    return {
      with: other,
      functionalAreas: [...new Set(overlap.functionalAreas.map((m) => (side === 'a' ? m.a : m.b)))],
    };
  }
  return null;
}

// A blocker as the report names it, with the permission that would let `cr` run beside it.
function waitsForOf(
  cr: DispatchChangeRequest,
  blockers: readonly Blocker[],
  facts: DispatchFacts,
): DispatchWaitsFor[] {
  const refs = new Map([...facts.changeRequests, ...facts.unmerged].map((c) => [c.ref.id, c.ref]));
  const declared = declaredKeyOf(facts.trees.get(cr.ref.repositoryId), cr.declared);
  return blockers.flatMap((blocker) => {
    const ref = refs.get(blocker.changeRequestId);
    if (ref === undefined) return [];
    return [
      {
        changeRequestId: blocker.changeRequestId,
        ref,
        functionalAreas: blocker.functionalAreas,
        permission: {
          earlierChangeRequestId: blocker.changeRequestId,
          laterChangeRequestId: cr.ref.id,
          declared: [...declared],
        },
      },
    ];
  });
}

export function next(
  facts: DispatchFacts,
  outOfDate: readonly OutOfDate[],
  overlaps: readonly Overlap[],
  held: (cr: DispatchChangeRequest) => Held | null,
): NextItem[] {
  const ready = facts.changeRequests.filter((cr) => cr.readiness === 'ready');
  const stale = new Map(
    outOfDate.flatMap((f) => (f.kind === 'landed' ? [[f.changeRequest.id, f] as const] : [])),
  );
  const plain: NextItem[] = [];
  const overlapping: NextItem[] = [];
  const holding: NextItem[] = [];
  for (const cr of ready) {
    const since = cr.readySince ?? facts.now.toISOString();
    const start = {
      kind: 'start' as const,
      changeRequestId: cr.ref.id,
      workItemId: cr.ref.workItemId,
    };
    if (ownerHeld(facts, cr)) {
      holding.push({
        kind: 'ready',
        changeRequest: cr.ref,
        since,
        held: 'owner_hold',
        waitsFor: [],
        proposes: null,
      });
      continue;
    }
    const hold = startsWithStop(facts, cr) ? NOT_HELD : holdIn(facts, cr);
    if (hold.held) {
      // Switched on, a person's start of a draft that overlaps is refused: the permission is
      // the way on. Off, a person may start it, warned. The admission's own rule, so Start is
      // offered exactly when the admission would let a person through.
      const startable = personMayStart(hold, held(cr) !== 'switched_off');
      holding.push({
        kind: 'ready',
        changeRequest: cr.ref,
        since,
        held: hold.reason,
        waitsFor: waitsForOf(cr, hold.waitsFor, facts),
        proposes: startable ? start : null,
      });
      continue;
    }
    const finding = stale.get(cr.ref.id);
    if (finding?.kind === 'landed' && finding.judgement.status !== 'unaffected') {
      plain.push({
        kind: 'ready_out_of_date',
        changeRequest: cr.ref,
        since,
        held: held(cr),
        judgement: finding.judgement,
        proposes: start,
        advice: finding.proposes,
      });
      continue;
    }
    const running = runningOverlap(cr, overlaps);
    if (running !== null) {
      overlapping.push({
        kind: 'ready_overlaps',
        changeRequest: cr.ref,
        since,
        ...running,
        proposes: start,
      });
      continue;
    }
    plain.push({
      kind: 'ready',
      changeRequest: cr.ref,
      since,
      held: held(cr),
      waitsFor: [],
      proposes: start,
    });
  }
  const open = new Set(facts.workItems.map((item) => item.ref.id));
  const intake: NextItem[] = facts.workItems
    .filter(
      (item) =>
        item.target.status === 'todo' &&
        !item.hasIntake &&
        !item.hasOpenChangeRequest &&
        !item.target.after.some((id) => open.has(id)),
    )
    .toSorted((a, b) => numberOf(a.target.displayNumber) - numberOf(b.target.displayNumber))
    .map((item) => ({
      kind: 'start_intake' as const,
      workItem: item.ref,
      since: facts.now.toISOString(),
      proposes: { kind: 'start_intake' as const, workItemDisplay: item.target.displayNumber },
    }));
  return [
    ...oldestFirst(readyToBuild(facts, outOfDate, held)),
    ...oldestFirst(plain),
    ...oldestFirst(overlapping),
    ...oldestFirst(holding),
    ...intake,
  ];
}

const NOT_HELD: Hold = { held: false, reason: null, waitsFor: [] };

function startsWithStop(facts: DispatchFacts, cr: DispatchChangeRequest): boolean {
  return repositorySettingsOf(facts, cr.ref.repositoryId).stopAfter !== 'none';
}

// The change requests waiting at their stop point (10), each with why the Dispatcher has not
// released it — its own reason (`releaseHold`, the act's), else the switch or the outage.
function readyToBuild(
  facts: DispatchFacts,
  outOfDate: readonly OutOfDate[],
  held: (cr: DispatchChangeRequest) => Held | null,
): NextItem[] {
  const landed = new Map(
    outOfDate.flatMap((f) => (f.kind === 'landed' ? [[f.changeRequest.id, f] as const] : [])),
  );
  return facts.changeRequests
    .filter((cr) => isWaiting(cr) && !releaseClaimed(cr))
    .map((cr) => {
      const own = releaseHold(cr, facts);
      const dispatcher = held(cr);
      const stopping = dispatcher === 'switched_off' || dispatcher === 'no_new_work';
      const hold = holdIn(facts, cr);
      const currency = currencyOf(cr, facts);
      const finding = landed.get(cr.ref.id);
      // The redo dialog answers the judgement when there is one, else the landed head.
      const from = finding?.kind === 'landed' ? finding.judgement.id : null;
      return {
        kind: 'ready_to_build' as const,
        stopExplanation: stopPointExplanation({
          source: cr.stop?.source ?? { kind: 'unknown' },
          arrivedAt: cr.stop?.stoppedAt ?? null,
          releasedAt: cr.stop?.releasedAt ?? null,
          releaseClaimed: releaseClaimed(cr),
          dispatcherActs: dispatcher !== 'switched_off',
          paused: cr.stop?.explanation?.release === 'paused',
          personReleaseOffered: personMayStart(hold, dispatcher !== 'switched_off'),
          admissionHold: own?.held ?? (stopping ? dispatcher : null),
        }),
        changeRequest: cr.ref,
        since: cr.stop?.stoppedAt ?? facts.now.toISOString(),
        held: own?.held ?? (stopping ? dispatcher : null),
        waitsFor: hold.held ? waitsForOf(cr, hold.waitsFor, facts) : [],
        judgement: finding?.kind === 'landed' ? finding.judgement : null,
        // A person releases it unless the Dispatcher acts and an overlap holds it (the
        // admission's own rule, as for a start).
        proposes: personMayStart(hold, dispatcher !== 'switched_off')
          ? { kind: 'release' as const, changeRequestId: cr.ref.id }
          : null,
        redo:
          currency.kind === 'redo'
            ? {
                kind: 'redo' as const,
                changeRequestId: cr.ref.id,
                step: currency.step,
                from: from ?? currency.head,
                note: currency.note,
              }
            : null,
      };
    });
}
