// The known fact's transitions (verified-review-cycle 10.0, `_docs/features/known-facts.md`), as
// pure functions of the fact as read and who asks: each answers the fact as it is after, or why it
// is refused. The store applies one to the version it read (`KnownFactsService`); nothing here
// reads or writes.
//
// Status — who may run each:
//
//   propose            system   (none) | retired → proposed; anything else unchanged (idempotent)
//   accept / decline   person   proposed → accepted | declined
//   flag retirement    system   accepted → retirement_flagged (the verifier: its source no longer
//                               says it); a flagged one stays flagged
//   retire / keep      person   retirement_flagged → retired | accepted
//
// Handoff to the change request that writes `_rogo/facts/<area>.md` — the system's alone:
//
//   claim(cr)          pending → claimed(cr); claimed(cr) → claimed(cr) (its retry); claimed by
//                      another → refused `held`; none / persisted → refused `nothing_owed`
//   release(cr)        claimed(cr) → pending (cancelled, failed, closed unmerged); else unchanged
//   acknowledge(cr)    claimed(cr) → persisted (merged): the file says what the branch wrote
//                      (`branchHolds`); pending again when that is not what the store says now
//                      (retired, or kept, while the branch was open)
//
// What the file owes follows the status: an accepted fact belongs in it, a retired one that landed
// must come out of it, the rest owe nothing.

import type { KnownFactHandoff, KnownFactRetirement } from '@rogo/api-schemas';

import type { KnownFactRecord } from './fact.js';

/** Who runs a transition: a person (on the change request page) or Rogo itself. */
export type KnownFactActor =
  | { kind: 'person'; userId: string }
  | { kind: 'system'; what: string; changeRequestId?: string };

export type TransitionRefusalCode =
  | 'not_a_person'
  | 'not_a_system'
  | 'not_proposed'
  | 'not_flagged'
  | 'not_accepted'
  | 'held'
  | 'not_holder'
  | 'nothing_owed';

export interface TransitionRefusal {
  code: TransitionRefusalCode;
  reason: string;
}

export type Transition =
  | { ok: true; fact: KnownFactRecord; changed: boolean }
  | { ok: false; refused: TransitionRefusal };

const unchanged = (fact: KnownFactRecord): Transition => ({ ok: true, fact, changed: false });
const refused = (code: TransitionRefusalCode, reason: string): Transition => ({
  ok: false,
  refused: { code, reason },
});

function personOnly(actor: KnownFactActor, what: string): Transition | null {
  return actor.kind === 'person' ? null : refused('not_a_person', `only a person may ${what}`);
}

function systemOnly(actor: KnownFactActor, what: string): Transition | null {
  return actor.kind === 'system' ? null : refused('not_a_system', `only Rogo ${what}`);
}

/** Whether a fact of this status belongs in its area's file: accepted, or flagged but not retired. */
export function wantedInFile(status: KnownFactRecord['status']): boolean {
  return status === 'accepted' || status === 'retirement_flagged';
}

/** The handoff a status owes the file, given what the file holds (`inFile`). */
export function handoffOwed(
  status: KnownFactRecord['status'],
  handoff: KnownFactHandoff,
): KnownFactHandoff {
  if (handoff.state === 'claimed') return handoff;
  const wanted = wantedInFile(status);
  if (wanted === handoff.inFile) {
    return handoff.state === 'persisted' ? handoff : { ...handoff, state: 'none' };
  }
  return { ...handoff, state: 'pending' };
}

export const NO_HANDOFF: KnownFactHandoff = {
  state: 'none',
  changeRequestId: null,
  claimedAt: null,
  persistedSha: null,
  persistedAt: null,
  inFile: false,
  branchHolds: null,
  claims: 0,
};

/**
 * A fact proposed again from a new refutation: a retired one is proposed afresh (its words are
 * back in its source); any other keeps its status — the person already said, or will.
 */
export function propose(
  fact: KnownFactRecord,
  actor: KnownFactActor,
  origin: KnownFactRecord['origin'],
  at: string,
): Transition {
  const denied = systemOnly(actor, 'proposes a fact');
  if (denied !== null) return denied;
  if (fact.status !== 'retired') return unchanged(fact);
  return changedTo(fact, {
    status: 'proposed',
    origin,
    decidedBy: null,
    decidedAt: null,
    retirement: null,
    updatedAt: at,
  });
}

/** The person accepts a proposed fact, its statement and area corrected or as proposed. */
export function accept(
  fact: KnownFactRecord,
  actor: KnownFactActor,
  at: string,
  edits: { statement?: string; functionalArea?: string } = {},
): Transition {
  const denied = personOnly(actor, 'accept a fact');
  if (denied !== null) return denied;
  if (fact.status === 'accepted') return unchanged(fact);
  if (fact.status !== 'proposed') {
    return refused('not_proposed', `the fact is ${fact.status}, not proposed`);
  }
  const next = {
    ...fact,
    status: 'accepted' as const,
    statement: edits.statement ?? fact.statement,
    functionalArea: edits.functionalArea ?? fact.functionalArea,
    decidedBy: actor.kind === 'person' ? actor.userId : null,
    decidedAt: at,
    updatedAt: at,
  };
  return changedTo(next, { handoff: handoffOwed(next.status, next.handoff) });
}

/** The person declines a proposed fact. */
export function decline(fact: KnownFactRecord, actor: KnownFactActor, at: string): Transition {
  const denied = personOnly(actor, 'decline a fact');
  if (denied !== null) return denied;
  if (fact.status === 'declined') return unchanged(fact);
  if (fact.status !== 'proposed') {
    return refused('not_proposed', `the fact is ${fact.status}, not proposed`);
  }
  return changedTo(fact, {
    status: 'declined',
    decidedBy: actor.kind === 'person' ? actor.userId : null,
    decidedAt: at,
    updatedAt: at,
  });
}

/** The verifier flags an accepted fact its own source contradicts. */
export function flagRetirement(
  fact: KnownFactRecord,
  actor: KnownFactActor,
  retirement: KnownFactRetirement,
): Transition {
  const denied = systemOnly(actor, 'flags a fact for retirement');
  if (denied !== null) return denied;
  if (fact.status === 'retirement_flagged') return unchanged(fact);
  if (fact.status !== 'accepted') {
    return refused('not_accepted', `the fact is ${fact.status}, not accepted`);
  }
  return changedTo(fact, {
    status: 'retirement_flagged',
    retirement,
    updatedAt: retirement.flaggedAt,
  });
}

/** The person confirms a retirement flag (`retire`) or overrules it (`keep`). */
export function decideRetirement(
  fact: KnownFactRecord,
  actor: KnownFactActor,
  decision: 'retire' | 'keep',
  at: string,
): Transition {
  const denied = personOnly(actor, 'retire or keep a fact');
  if (denied !== null) return denied;
  if (decision === 'retire' && fact.status === 'retired') return unchanged(fact);
  if (fact.status !== 'retirement_flagged') {
    return refused('not_flagged', `the fact is ${fact.status}, not flagged for retirement`);
  }
  const status = decision === 'retire' ? ('retired' as const) : ('accepted' as const);
  const next = {
    ...fact,
    status,
    ...(decision === 'keep' && { retirement: null }),
    decidedBy: actor.kind === 'person' ? actor.userId : null,
    decidedAt: at,
    updatedAt: at,
  };
  return changedTo(next, { handoff: handoffOwed(status, next.handoff) });
}

/** A change request claims the fact's write: it will write the file on its branch. */
export function claim(
  fact: KnownFactRecord,
  actor: KnownFactActor,
  changeRequestId: string,
  at: string,
): Transition {
  const denied = systemOnly(actor, 'hands a fact to a change request');
  if (denied !== null) return denied;
  const { handoff } = fact;
  const branchHolds = wantedInFile(fact.status);
  if (handoff.state === 'claimed') {
    if (handoff.changeRequestId !== changeRequestId) {
      return refused('held', `change request ${handoff.changeRequestId ?? '?'} writes it`);
    }
    // Its own retry: it writes the file again, as the fact is now.
    return handoff.branchHolds === branchHolds
      ? unchanged(fact)
      : changedTo(fact, { handoff: { ...handoff, branchHolds }, updatedAt: at });
  }
  if (handoff.state !== 'pending') {
    return refused('nothing_owed', 'the file already says what the store says');
  }
  return changedTo(fact, {
    handoff: {
      ...handoff,
      state: 'claimed',
      changeRequestId,
      claimedAt: at,
      branchHolds,
      claims: handoff.claims + 1,
    },
    updatedAt: at,
  });
}

/** The holder ended without merging (cancelled, failed, closed): the write is owed again. */
export function release(
  fact: KnownFactRecord,
  actor: KnownFactActor,
  changeRequestId: string,
  at: string,
): Transition {
  const denied = systemOnly(actor, 'releases a fact');
  if (denied !== null) return denied;
  const { handoff } = fact;
  if (handoff.state !== 'claimed' || handoff.changeRequestId !== changeRequestId) {
    return unchanged(fact);
  }
  const back = {
    ...handoff,
    state: 'pending' as const,
    changeRequestId: null,
    claimedAt: null,
    branchHolds: null,
  };
  return changedTo(fact, { handoff: handoffOwed(fact.status, back), updatedAt: at });
}

/** The holder merged: the default branch's file says what it wrote. */
export function acknowledge(
  fact: KnownFactRecord,
  actor: KnownFactActor,
  changeRequestId: string,
  merge: { sha: string },
  at: string,
): Transition {
  const denied = systemOnly(actor, 'acknowledges a merge');
  if (denied !== null) return denied;
  const { handoff } = fact;
  if (handoff.state === 'persisted' && handoff.changeRequestId === changeRequestId) {
    return unchanged(fact);
  }
  if (handoff.state !== 'claimed' || handoff.changeRequestId !== changeRequestId) {
    return refused('not_holder', `change request ${changeRequestId} does not hold the fact`);
  }
  const persisted: KnownFactHandoff = {
    ...handoff,
    state: 'persisted',
    persistedSha: merge.sha,
    persistedAt: at,
    // What its branch wrote is what the default branch now says.
    inFile: handoff.branchHolds ?? handoff.inFile,
    branchHolds: null,
  };
  return changedTo(fact, { handoff: handoffOwed(fact.status, persisted), updatedAt: at });
}

function changedTo(fact: KnownFactRecord, patch: Partial<KnownFactRecord>): Transition {
  return { ok: true, fact: { ...fact, ...patch }, changed: true };
}
