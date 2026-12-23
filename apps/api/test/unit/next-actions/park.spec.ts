// The park's pure parts (_plans/next-actions.md 4.1, 4.2, 4.8): the policy narrows the workflow's
// allowed inputs, the catalog words them by cause, a redo says what it drops — and CR-21's
// not-converging gate offers Revise again (primary, keeps the branch), Override, then Redo (drops
// 45 commits).

import { describe, expect, it } from 'vitest';
import {
  type ParkState,
  parkPolicy,
  parkVersionOf,
} from '../../../src/change-requests/core/next-actions/park.js';
import { parkSubject } from '../../../src/change-requests/features/next-actions/park-subject.js';
import { buildOffers } from '../../../src/shared/core/next-actions/offers.js';
import { PARK_ROWS } from '../../port-contracts/next-actions/park-fixture.js';

const subject = parkSubject(
  { read: () => Promise.resolve(null) },
  {
    currentVersion: () => Promise.resolve(null),
    resume: () => Promise.resolve({ status: 'done', says: '' }),
    resumeEffect: () => Promise.resolve('not_done'),
    override: () => Promise.resolve({ status: 'done', says: '' }),
    grantRounds: () => Promise.resolve({ status: 'done', says: '' }),
    decideFinding: () => Promise.resolve({ status: 'done', says: '' }),
    findingEffect: () => Promise.resolve('not_done'),
    carryOn: () => Promise.resolve({ status: 'done', says: '' }),
    redo: () => Promise.resolve({ status: 'done', says: '' }),
    release: () => Promise.resolve({ status: 'done', says: '' }),
  },
);

function stateOf(name: string): ParkState {
  const row = new Map(Object.entries(PARK_ROWS)).get(name);
  if (row === undefined) throw new Error(`no row ${name}`);
  return { changeRequestId: 'cr-21', generation: 4, ...row };
}

const offersOf = (name: string) =>
  buildOffers(subject, 'cr-21', { state: stateOf(name), version: 'v' });

describe('the park as a subject', () => {
  it('CR-21: Revise again (primary, keeps the branch), Override, Redo (drops 45 commits)', () => {
    const offers = offersOf('gate_blocked · not converging (CR-21)');
    expect(offers.map((o) => [o.kind, o.label, o.primary])).toEqual([
      ['resume', 'Revise again', true],
      ['override', 'Accept as it stands', false],
      ['redo', 'Redo from Developer', false],
    ]);
    expect(offers[0]?.consequence).toEqual({
      keeps: 'Keeps the branch and its work.',
      drops: null,
    });
    expect(offers[2]?.consequence.drops).toBe('It redoes from Developer and drops 45 commits.');
    expect(offers[2]?.consequence.preview?.href).toBe(
      '/change-requests/cr-21?step=developer&act=redo',
    );
  });

  it('a red base offers Restart: from the first step, on the target branch as it is now', () => {
    const conflict = stateOf('error · base conflict');
    const state: ParkState = {
      ...conflict,
      park: { ...conflict.park, cause: { ...conflict.park.cause, code: 'base_red' } },
      redo: { activityType: 'design_triage', phaseId: null, label: 'Design Triage', drops: null },
      restart: true,
    };
    const offers = buildOffers(subject, 'cr-3', { state, version: 'v' });
    const redo = offers.find((offer) => offer.kind === 'redo');
    expect(redo?.label).toBe('Restart');
    expect(redo?.meaning).toContain('once the base is fixed there');
    expect(redo?.mode === 'command' ? redo.args?.initial : null).toMatchObject({
      activityType: 'design_triage',
      updateBase: true,
    });
  });

  it('a park on its own merge conflict offers neither Resume nor Override', () => {
    expect(parkPolicy(stateOf('error · base conflict'))).toEqual(['redo']);
  });

  it('a closer offers Override only with its readable record', () => {
    const readable = stateOf('closer · readable');
    expect(parkPolicy(readable)).toEqual(['resume', 'override', 'redo']);
    expect(
      parkPolicy({ ...readable, gate: readable.gate && { ...readable.gate, closer: false } }),
    ).toEqual(['resume', 'redo']);
  });

  it('a stop leaves Redo alone, never a Resume the park refuses', () => {
    const offers = offersOf('error · ownership stop (redo only)');
    expect(offers.map((o) => [o.kind, o.primary])).toEqual([['redo', true]]);
  });

  it("leaves a ticket's verdict, an ask's answer and the system's preview to their own subjects", () => {
    expect(parkPolicy(stateOf('verdict_wait · person'))).toEqual(['redo']);
    const preview = {
      ...stateOf('error · work'),
      park: {
        ...stateOf('error · work').park,
        allowedInputs: ['preview_available' as const, 'redo' as const],
      },
    };
    expect(parkPolicy(preview)).toEqual(['redo']);
  });

  it('an exhausted gate grants its own lane, with a form, and a person carries a step-in on', () => {
    const exhausted = offersOf('exhausted · review');
    expect(exhausted[0]).toMatchObject({
      kind: 'grant_rounds',
      label: 'Grant review rounds and continue',
      args: { form: 'grant_rounds', initial: { rounds: 1 } },
    });
    const steppedIn = offersOf('stepped_in · person');
    expect(steppedIn.map((o) => o.kind)).toEqual(['carry_on', 'redo']);
    expect(subject.catalog['carry_on']?.personOnly).toBe(true);
  });

  it('the version moves with every part of the fence', () => {
    const fence = {
      crId: 'cr',
      generation: 1,
      lifecycle: 'active',
      position: { cycle: 1 },
      park: { id: 'p' },
      paused: false,
    };
    const base = parkVersionOf(fence);
    expect(parkVersionOf({ ...fence })).toBe(base);
    for (const moved of [
      { generation: 2 },
      { position: { cycle: 2 } },
      { park: { id: 'q' } },
      { paused: true },
    ])
      expect(parkVersionOf({ ...fence, ...moved })).not.toBe(base);
  });
});
