import { nextStart } from './decide/decide.js';
// `next_to_run`'s decision (_plans/dispatcher-keeps-work-moving.md, Phase 2), pure: every change
// request the Dispatcher holds, what holds each, and the one act that moves it. Built on what
// exists — `currencyOf` (the currency ladder), act 5's once-per-head key (`redoKeyOf`), the release
// hold, the start hold and the pause rule's `waitsForOf` — extended to the roots the Dispatcher
// paused mid-run, which act 5 never reached (the 2026-11-05 stall: CR-17 paused, out of date, its
// redo "suggested, never sent").
//
// Candidates by state (2.2):
// - a held draft (ready, refused by the start hold) → Start, through the start admission;
// - a change request waiting at its stop point → Release through the release admission, or the
//   redo its currency names;
// - one the Dispatcher paused → Resume once nothing it waits for runs and its design is current
//   (`currencyOf`), or the redo it names — what landed, a removed area — or a person for a basis
//   that cannot be read.
// Each candidate's `waits_for` is followed to its root: work the Dispatcher paused is not a
// blocker of the root (2.3) — the root is what moves. A person's pause or a park on a person is
// skipped, not a stop. Roots first, earlier in their chain first (fewer predecessors), then the
// longest started.
//
// The redo's authorization by stage (2.5): automatic at the design stage, a suggestion needing a
// person's approval once code is committed (`redoStageOf`). The judge's target always goes through
// `currencyOf`, never straight to the redo (which takes only the two design steps).

import { redoKeyOf, startRefusal, waitsForOf } from './act.js';
import { currencyOf } from './design-currency/currency.js';
import { redoStageOf } from './design-currency/stage.js';
import {
  type DispatchChangeRequest,
  type DispatchFacts,
  isWaiting,
  releaseClaimed,
  repositorySettingsOf,
} from './facts/facts.js';
import { implementingWork } from './overlap/work.js';
import type { StoredDispatcherPause } from './ports/DispatchStore.port.js';
import type { HeldState, NextAction, NextBlocker, NextCandidate } from './ports/NextToRun.port.js';
import { releaseHold } from './release-hold.js';

// A candidate before its history is read.
export type NextDecision = Omit<NextCandidate, 'history'>;

interface World {
  readonly facts: DispatchFacts;
  readonly byId: ReadonlyMap<string, DispatchChangeRequest>;
  // The change requests the Dispatcher paused itself and has not resumed.
  readonly live: ReadonlyMap<string, StoredDispatcherPause>;
  // Started work that still holds others (implementing, or completed with its merge not seen).
  readonly implementing: ReadonlySet<string>;
}

function worldOf(facts: DispatchFacts, live: readonly StoredDispatcherPause[]): World {
  return {
    facts,
    byId: new Map(facts.changeRequests.map((cr) => [cr.ref.id, cr])),
    live: new Map(live.filter((p) => p.resumedAt === null).map((p) => [p.changeRequestId, p])),
    implementing: new Set(implementingWork(facts).map((w) => w.id)),
  };
}

// One change request it waits on, classified (2.3).
function blockerOf(world: World, id: string): NextBlocker {
  if (!world.implementing.has(id)) return { kind: 'cleared', changeRequestId: id };
  if (world.live.has(id)) return { kind: 'only_paused', changeRequestId: id };
  const other = world.byId.get(id);
  // Paused by a person, or waiting on one: the Dispatcher never moves it.
  if (other !== undefined && (other.ref.state === 'paused' || other.ref.state === 'yours')) {
    return { kind: 'person_owned', changeRequestId: id };
  }
  if (other?.ref.state === 'stuck') return { kind: 'stuck', changeRequestId: id };
  return { kind: 'running', changeRequestId: id };
}

// What its waits leave it with: running work → wait; work paused by the Dispatcher → follow it;
// a person's → wait for the person; all cleared → null (it may move).
function throughWaits(world: World, blockers: readonly NextBlocker[]): NextAction | null {
  const running = blockers.find((b) => b.kind === 'running');
  if (running !== undefined && 'changeRequestId' in running) {
    return {
      kind: 'wait',
      why: `it waits for ${displayOf(world, running.changeRequestId)}, which runs`,
    };
  }
  const paused = blockers.find((b) => b.kind === 'only_paused');
  if (paused !== undefined && 'changeRequestId' in paused) {
    return { kind: 'follow', rootId: paused.changeRequestId };
  }
  const stuck = blockers.find((b) => b.kind === 'stuck');
  if (stuck !== undefined && 'changeRequestId' in stuck) {
    return {
      kind: 'wait',
      why: `it waits for ${displayOf(world, stuck.changeRequestId)}, which is stuck: unblock_cr acts on it, or a person does`,
    };
  }
  const person = blockers.find((b) => b.kind === 'person_owned');
  if (person !== undefined && 'changeRequestId' in person) {
    return {
      kind: 'wait',
      why: `it waits for ${displayOf(world, person.changeRequestId)}, which a person holds`,
    };
  }
  return null;
}

function displayOf(world: World, id: string): string {
  return world.byId.get(id)?.ref.displayNumber ?? world.facts.names.get(id) ?? id;
}

// The redo `currencyOf` names, authorized by stage; null when its design is current.
function currencyAction(cr: DispatchChangeRequest, facts: DispatchFacts): NextAction | null {
  const currency = currencyOf(cr, facts);
  switch (currency.kind) {
    case 'current': {
      return null;
    }
    case 'pending': {
      return { kind: 'wait', why: 'what landed since its basis is judged on the next pass' };
    }
    case 'person': {
      return {
        kind: 'escalate',
        why: currency.why,
        personAction: 'read what landed and decide whether its design or brief must change',
      };
    }
    case 'redo': {
      return {
        kind: 'redo',
        step: currency.step,
        why: currency.why,
        note: currency.note,
        key: redoKeyOf(currency.step, currency.head),
        stage: redoStageOf(cr),
      };
    }
  }
}

function decided(
  cr: DispatchChangeRequest,
  state: HeldState,
  blockers: readonly NextBlocker[],
  action: NextAction,
): NextDecision {
  return {
    changeRequestId: cr.ref.id,
    display: cr.ref.displayNumber,
    state,
    blockers,
    action,
    approvalNeeded: action.kind === 'redo' && action.stage === 'committed',
    why: whyOf(action),
  };
}

function whyOf(action: NextAction): string {
  switch (action.kind) {
    case 'start': {
      return 'nothing holds it any more: start it';
    }
    case 'release': {
      return 'its design is current and nothing holds it: release it into implementation';
    }
    case 'resume': {
      return 'nothing it waits for runs, and what landed waits for no redo: resume it';
    }
    case 'redo': {
      return action.stage === 'design'
        ? `redo its ${action.step} with main taken in: ${action.why}`
        : `its code is committed — a person approves the redo of its ${action.step}: ${action.why}`;
    }
    case 'follow': {
      return 'it waits for work the Dispatcher paused: that one moves first';
    }
    case 'wait': {
      return action.why;
    }
    case 'escalate': {
      return `${action.why} — ${action.personAction}`;
    }
  }
}

// A held draft: refused by the start hold (not by its turn or a gone area — those are a person's).
function draftDecision(world: World, cr: DispatchChangeRequest): NextDecision | null {
  const degreeMode = repositorySettingsOf(world.facts, cr.ref.repositoryId).decision === 'degree';
  if (
    cr.readiness === null ||
    cr.readiness === 'ended' ||
    (!degreeMode && cr.readiness !== 'ready')
  )
    return null;
  const refusal = startRefusal(cr, world.facts);
  if (refusal === null) return decided(cr, 'held_draft', [], { kind: 'start' });
  if (refusal.reason.startsWith('a functional area it declared is gone')) return null;
  if (refusal.waitsFor.length === 0) {
    return decided(cr, 'held_draft', [{ kind: 'code_map_invalid' }], {
      kind: 'escalate',
      why: refusal.reason,
      personAction: "fix its repository's code map (`pnpm code-map:lint`)",
    });
  }
  const blockers = refusal.waitsFor.map((id) => blockerOf(world, id));
  return decided(cr, 'held_draft', blockers, throughWaits(world, blockers) ?? { kind: 'start' });
}

// Waiting at its stop point: the release hold says what holds it.
function stopDecision(world: World, cr: DispatchChangeRequest): NextDecision | null {
  if (!isWaiting(cr) || releaseClaimed(cr)) return null;
  const held = releaseHold(cr, world.facts);
  if (held === null) return decided(cr, 'stop_point', [], { kind: 'release' });
  switch (held.held) {
    case 'design_pending':
    case 'design_redo':
    case 'person': {
      const action = currencyAction(cr, world.facts) ?? { kind: 'release' };
      return decided(cr, 'stop_point', [{ kind: 'out_of_date', why: whyOf(action) }], action);
    }
    case 'code_map_invalid': {
      return decided(cr, 'stop_point', [{ kind: 'code_map_invalid' }], {
        kind: 'escalate',
        why: "its repository's code map cannot be trusted",
        personAction: "fix its repository's code map (`pnpm code-map:lint`)",
      });
    }
    case 'no_score':
    case 'overlap_degree':
    case 'predecessor_wait':
    case 'predecessor_ended': {
      const why = {
        no_score: 'no_score: waiting for a current overlap score',
        overlap_degree: 'overlap degree exceeds the current allowance',
        predecessor_wait: 'waiting for every predecessor merge to be seen',
        predecessor_ended: 'a predecessor ended; a person must decide whether to continue',
      }[held.held];
      return decided(cr, 'stop_point', [{ kind: held.held }], { kind: 'wait', why });
    }
    case 'implementation_cap': {
      return decided(cr, 'stop_point', [{ kind: 'implementation_cap' }], {
        kind: 'wait',
        why: 'its repository implements as many change requests as `dispatcher.maxImplementing` lets it',
      });
    }
    case 'overlap': {
      const blockers = held.waitsFor.map((id) => blockerOf(world, id));
      return decided(
        cr,
        'stop_point',
        blockers,
        throughWaits(world, blockers) ?? { kind: 'wait', why: 'its release admission decides' },
      );
    }
  }
}

// Paused by the Dispatcher: what it still waits for, then whether what landed waits for a redo.
function pausedDecision(world: World, cr: DispatchChangeRequest): NextDecision | null {
  const pause = world.live.get(cr.ref.id);
  if (pause === undefined) return null;
  const blockers = waitsForOf(world.facts, pause, cr).map((id) => blockerOf(world, id));
  const waits = throughWaits(world, blockers);
  if (waits !== null) return decided(cr, 'paused', blockers, waits);
  // Its currency, whole (2.4): what landed (`needsRedo`'s question), and as well a removed area or
  // a basis that cannot be read, which `needsRedo` lets through.
  const action = currencyAction(cr, world.facts);
  if (action === null) return decided(cr, 'paused', blockers, { kind: 'resume' });
  return decided(cr, 'paused', [...blockers, { kind: 'out_of_date', why: whyOf(action) }], action);
}

// Every held change request, decided, roots first.
export function nextToRunDecisions(
  facts: DispatchFacts,
  live: readonly StoredDispatcherPause[],
): NextDecision[] {
  const world = worldOf(facts, live);
  const decisions = facts.changeRequests.flatMap((cr) => {
    if (cr.stepped === true) return [];
    const one = pausedDecision(world, cr) ?? stopDecision(world, cr) ?? draftDecision(world, cr);
    return one === null ? [] : [one];
  });
  const ordered = orderRootsFirst(world, decisions);
  const degreeFacts: DispatchFacts = {
    ...facts,
    changeRequests: facts.changeRequests.filter(
      (cr) => repositorySettingsOf(facts, cr.ref.repositoryId).decision === 'degree',
    ),
  };
  const next = nextStart(degreeFacts);
  if (next === null) return ordered;
  return ordered.toSorted(
    (a, b) =>
      Number(b.changeRequestId === next.candidate.ref.id && b.action.kind === 'release') -
      Number(a.changeRequestId === next.candidate.ref.id && a.action.kind === 'release'),
  );
}

// Roots (any action but `follow`) before the work that follows them; among roots, earlier in their
// chain first (fewer predecessors), then the longest started, then the longest ready.
function orderRootsFirst(world: World, decisions: NextDecision[]): NextDecision[] {
  const key = (d: NextDecision): [number, number, string] => {
    const cr = world.byId.get(d.changeRequestId);
    return [
      d.action.kind === 'follow' ? 1 : 0,
      cr?.predecessors.length ?? 0,
      cr?.basis.startedAt ?? cr?.readySince ?? '~',
    ];
  };
  return decisions.toSorted((a, b) => {
    const [ra, pa, sa] = key(a);
    const [rb, pb, sb] = key(b);
    return ra - rb || pa - pb || sa.localeCompare(sb);
  });
}

// The root a `follow` leads to, through any number of paused change requests; null on a cycle or
// a root that is not held.
export function rootOf(decisions: readonly NextDecision[], id: string): NextDecision | null {
  const byId = new Map(decisions.map((d) => [d.changeRequestId, d]));
  const seen = new Set<string>();
  let at = byId.get(id);
  while (at?.action.kind === 'follow') {
    if (seen.has(at.changeRequestId)) return null;
    seen.add(at.changeRequestId);
    at = byId.get(at.action.rootId);
  }
  return at ?? null;
}

// Whether a decision's act may be sent alone now.
export function sendable(decision: NextDecision): boolean {
  switch (decision.action.kind) {
    case 'start':
    case 'release':
    case 'resume': {
      return true;
    }
    case 'redo': {
      return !decision.approvalNeeded;
    }
    default: {
      return false;
    }
  }
}
