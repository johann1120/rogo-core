// The known fact's transitions (verified-review-cycle 10.0, `_docs/features/known-facts.md`): what
// each moves the fact to, who may run it, and the handoff to the change request that writes
// `_rogo/facts/<area>.md` — claim, its retry, the release of an unmerged holder, the
// acknowledgement of a merged one, and the write owed again when the store moved meanwhile.

import { describe, expect, it } from 'vitest';
import type { KnownFactRecord } from '../../../src/governance/core/known-facts/fact.js';
import {
  accept,
  acknowledge,
  claim,
  decideRetirement,
  decline,
  flagRetirement,
  type KnownFactActor,
  NO_HANDOFF,
  propose,
  release,
  type Transition,
} from '../../../src/governance/core/known-facts/transitions.js';

const AT = '2026-11-04T10:00:00.000Z';
const PERSON: KnownFactActor = { kind: 'person', userId: 'auth0|ann' };
const ROGO: KnownFactActor = { kind: 'system', what: 'spec' };

function fact(patch: Partial<KnownFactRecord> = {}): KnownFactRecord {
  return {
    id: 'f1',
    repositoryId: 'repo',
    functionalArea: 'migrations',
    factKey: 'deploy-md-1a2b3c4d',
    statement: 'A failed migration refuses every later deploy with P3009.',
    source: { path: '_docs/deploy.md', line: 448, quote: 'refuses with **P3009**' },
    origin: { changeRequestId: 'cr-14', claimId: 'k01', claimStatement: 'it re-applies' },
    status: 'proposed',
    decidedBy: null,
    decidedAt: null,
    retirement: null,
    handoff: NO_HANDOFF,
    createdAt: AT,
    updatedAt: AT,
    version: 1,
    ...patch,
  };
}

function ok(transition: Transition): KnownFactRecord {
  if (!transition.ok) throw new Error(transition.refused.reason);
  return transition.fact;
}

const RETIREMENT = {
  flaggedAt: AT,
  changeRequestId: 'cr-20',
  reason: 'its source no longer says it',
  evidence: { path: '_docs/deploy.md', found: 'the quote is nowhere in _docs/deploy.md' },
};

describe('status: who may move a fact, and where to', () => {
  it('a person accepts a proposed fact, its statement and area corrected; the file is owed it', () => {
    const accepted = ok(
      accept(fact(), PERSON, AT, { statement: 'A failed migration is never re-applied.' }),
    );
    expect(accepted).toMatchObject({
      status: 'accepted',
      statement: 'A failed migration is never re-applied.',
      decidedBy: 'auth0|ann',
      decidedAt: AT,
      handoff: { state: 'pending', inFile: false },
    });
  });

  it('a person declines one; nothing is owed to the file', () => {
    const declined = ok(decline(fact(), PERSON, AT));
    expect(declined).toMatchObject({ status: 'declined', handoff: { state: 'none' } });
  });

  it('only a person accepts, declines, retires or keeps; only Rogo proposes, flags or hands off', () => {
    for (const transition of [
      accept(fact(), ROGO, AT),
      decline(fact(), ROGO, AT),
      decideRetirement(fact({ status: 'retirement_flagged' }), ROGO, 'retire', AT),
    ]) {
      expect(transition).toMatchObject({ ok: false, refused: { code: 'not_a_person' } });
    }
    for (const transition of [
      propose(fact({ status: 'retired' }), PERSON, fact().origin, AT),
      flagRetirement(fact({ status: 'accepted' }), PERSON, RETIREMENT),
      claim(fact(), PERSON, 'cr-15', AT),
    ]) {
      expect(transition).toMatchObject({ ok: false, refused: { code: 'not_a_system' } });
    }
  });

  it('a decided fact is not decided again the other way; the same word twice changes nothing', () => {
    const accepted = ok(accept(fact(), PERSON, AT));
    expect(accept(accepted, PERSON, AT)).toEqual({ ok: true, fact: accepted, changed: false });
    expect(decline(accepted, PERSON, AT)).toMatchObject({
      ok: false,
      refused: { code: 'not_proposed' },
    });
  });

  it('proposing again keeps what the person said; a retired fact is proposed afresh', () => {
    const declined = ok(decline(fact(), PERSON, AT));
    expect(propose(declined, ROGO, { ...fact().origin, changeRequestId: 'cr-15' }, AT)).toEqual({
      ok: true,
      fact: declined,
      changed: false,
    });
    const again = ok(
      propose(
        fact({ status: 'retired' }),
        ROGO,
        { ...fact().origin, changeRequestId: 'cr-15' },
        AT,
      ),
    );
    expect(again).toMatchObject({ status: 'proposed', origin: { changeRequestId: 'cr-15' } });
  });

  it('the verifier flags an accepted fact; a person retires it or keeps it', () => {
    const accepted = ok(accept(fact(), PERSON, AT));
    const flagged = ok(flagRetirement(accepted, ROGO, RETIREMENT));
    expect(flagged).toMatchObject({ status: 'retirement_flagged', retirement: RETIREMENT });
    expect(flagRetirement(flagged, ROGO, RETIREMENT)).toMatchObject({ ok: true, changed: false });
    expect(flagRetirement(fact(), ROGO, RETIREMENT)).toMatchObject({
      ok: false,
      refused: { code: 'not_accepted' },
    });
    expect(ok(decideRetirement(flagged, PERSON, 'keep', AT))).toMatchObject({
      status: 'accepted',
      retirement: null,
    });
    expect(ok(decideRetirement(flagged, PERSON, 'retire', AT))).toMatchObject({
      status: 'retired',
      handoff: { state: 'none' },
    });
    expect(decideRetirement(accepted, PERSON, 'retire', AT)).toMatchObject({
      ok: false,
      refused: { code: 'not_flagged' },
    });
  });
});

function pending(): KnownFactRecord {
  return ok(accept(fact(), PERSON, AT));
}

describe('the handoff to the change request that writes the file', () => {
  it('a change request claims a pending write; its own retry claims again as a no-op', () => {
    const held = ok(claim(pending(), ROGO, 'cr-15', AT));
    expect(held.handoff).toMatchObject({
      state: 'claimed',
      changeRequestId: 'cr-15',
      branchHolds: true,
      claims: 1,
    });
    expect(claim(held, ROGO, 'cr-15', AT)).toEqual({ ok: true, fact: held, changed: false });
  });

  it('another change request is refused while one holds it; nothing owed is refused too', () => {
    const held = ok(claim(pending(), ROGO, 'cr-15', AT));
    expect(claim(held, ROGO, 'cr-16', AT)).toMatchObject({ ok: false, refused: { code: 'held' } });
    expect(claim(fact(), ROGO, 'cr-15', AT)).toMatchObject({
      ok: false,
      refused: { code: 'nothing_owed' },
    });
  });

  it('a holder that ended unmerged releases it: owed again, and the next claim counts', () => {
    const held = ok(claim(pending(), ROGO, 'cr-15', AT));
    const released = ok(release(held, ROGO, 'cr-15', AT));
    expect(released.handoff).toMatchObject({
      state: 'pending',
      changeRequestId: null,
      branchHolds: null,
      claims: 1,
    });
    expect(release(released, ROGO, 'cr-15', AT)).toMatchObject({ ok: true, changed: false });
    expect(ok(claim(released, ROGO, 'cr-16', AT)).handoff).toMatchObject({
      state: 'claimed',
      changeRequestId: 'cr-16',
      claims: 2,
    });
  });

  it('a merged holder acknowledges it once: persisted, in the file, with the merge', () => {
    const held = ok(claim(pending(), ROGO, 'cr-15', AT));
    const persisted = ok(acknowledge(held, ROGO, 'cr-15', { sha: 'abc123' }, AT));
    expect(persisted.handoff).toMatchObject({
      state: 'persisted',
      changeRequestId: 'cr-15',
      persistedSha: 'abc123',
      inFile: true,
      branchHolds: null,
    });
    expect(acknowledge(persisted, ROGO, 'cr-15', { sha: 'abc123' }, AT)).toMatchObject({
      ok: true,
      changed: false,
    });
    expect(acknowledge(pending(), ROGO, 'cr-15', { sha: 'x' }, AT)).toMatchObject({
      ok: false,
      refused: { code: 'not_holder' },
    });
  });

  it('a fact retired while its branch was open is owed again once that branch merges', () => {
    const held = ok(claim(pending(), ROGO, 'cr-15', AT));
    const flagged = ok(flagRetirement(held, ROGO, RETIREMENT));
    const retired = ok(decideRetirement(flagged, PERSON, 'retire', AT));
    // Still held: the branch wrote it in.
    expect(retired.handoff.state).toBe('claimed');
    const merged = ok(acknowledge(retired, ROGO, 'cr-15', { sha: 'def456' }, AT));
    expect(merged.handoff).toMatchObject({ state: 'pending', inFile: true });
  });

  it('a landed fact retired later is owed to the file again: its removal', () => {
    const held = ok(claim(pending(), ROGO, 'cr-15', AT));
    const persisted = ok(acknowledge(held, ROGO, 'cr-15', { sha: 'abc123' }, AT));
    const flagged = ok(flagRetirement(persisted, ROGO, RETIREMENT));
    const retired = ok(decideRetirement(flagged, PERSON, 'retire', AT));
    expect(retired.handoff).toMatchObject({ state: 'pending', inFile: true });
    const removal = ok(claim(retired, ROGO, 'cr-30', AT));
    expect(removal.handoff).toMatchObject({ state: 'claimed', branchHolds: false });
    expect(ok(acknowledge(removal, ROGO, 'cr-30', { sha: 'fff' }, AT)).handoff).toMatchObject({
      state: 'persisted',
      inFile: false,
    });
  });
});
