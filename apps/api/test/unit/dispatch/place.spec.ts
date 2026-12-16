import { describe, expect, it } from 'vitest';
import { holdIn, pausesOf } from '../../../src/dispatch/core/overlap/hold.js';
import {
  isImplementing,
  runningWork,
  startedWorkOf,
} from '../../../src/dispatch/core/overlap/work.js';
import { placeOf } from '../../../src/dispatch/core/place/place.js';
import {
  candidatesOf,
  codeWindowOf,
  implementationGate,
  runningOf,
} from '../../../src/dispatch/core/place/window.js';
import { releaseHold } from '../../../src/dispatch/core/release-hold.js';
import { crId, dcr, dispatchFacts, NOW, REPO, wiId } from '../../_helpers/dispatch.js';

const waiting = () =>
  dcr(21, {
    started: true,
    station: 'plan_review',
    stop: { after: 'release_planner', stoppedAt: NOW.toISOString(), releasedAt: null },
  });

describe('implementation place and window', () => {
  // prod nexus CR-9 and CR-12: both at their stops with their run's position on the Build step;
  // each held the other as implementing work, and neither was a release candidate.
  it('never counts a change request waiting at its stop as implementing, at any station', () => {
    const atStop = (n: number) =>
      dcr(n, {
        started: true,
        station: 'build',
        declared: ['payments'],
        stop: { after: 'release_planner', stoppedAt: NOW.toISOString(), releasedAt: null },
      });
    const nine = atStop(9);
    const twelve = atStop(12);
    const facts = dispatchFacts({ changeRequests: [nine, twelve] });
    expect(placeOf(nine)).toBe('designing');
    expect(isImplementing(nine)).toBe(false);
    expect(holdIn(facts, nine).waitsFor).toEqual([]);
    expect(holdIn(facts, twelve).waitsFor).toEqual([]);
    const released = atStop(9);
    released.stop = {
      after: 'release_planner',
      stoppedAt: NOW.toISOString(),
      releasedAt: NOW.toISOString(),
    };
    expect(isImplementing(released)).toBe(true);
  });

  it.each([
    null,
    { after: 'detailed_design' as const, stoppedAt: null, releasedAt: null },
  ])('never counts a just-started design as implementing, stop %j', (stop) => {
    const design = dcr(22, { started: true, station: 'design', stop });
    const facts = dispatchFacts({ changeRequests: [design] });
    expect(placeOf(design)).toBe('designing');
    expect(isImplementing(design)).toBe(false);
    expect(codeWindowOf(facts)).toEqual([]);
    expect(runningWork(facts)).toEqual([]);
  });

  it('refuses a design pause even when an upstream caller incorrectly lists it as running', () => {
    const design = dcr(22, {
      started: true,
      station: 'design',
      declared: ['payments'],
      basis: { startedAt: '2026-11-10T12:00:01.500Z' },
    });
    const earlier = dcr(18, {
      started: true,
      declared: ['payments'],
      basis: { startedAt: '2026-11-10T12:00:00.000Z' },
    });
    const facts = dispatchFacts({ changeRequests: [design, earlier] });
    expect(pausesOf(facts, [startedWorkOf(earlier), startedWorkOf(design)])).toEqual([]);
  });

  it('keeps code waiting on a person in the window, freeing its slot', () => {
    const cr = dcr(16, { started: true });
    cr.ref.state = 'yours';
    const facts = dispatchFacts({ changeRequests: [cr] });
    expect(placeOf(cr)).toBe('waiting');
    expect(codeWindowOf(facts)).toEqual([cr]);
    expect(runningOf(facts, REPO)).toEqual([]);
    expect(candidatesOf(facts)).toEqual([]);
  });

  it('reserves a release claim before its stop has been left', () => {
    const cr = waiting();
    if (cr.stop !== null) cr.stop.releasedAt = NOW.toISOString();
    cr.ref.state = 'paused';
    expect(placeOf(cr)).toBe('claimed');
    expect(runningOf(dispatchFacts({ changeRequests: [cr] }), REPO)).toEqual([cr]);
  });

  it('frees a released pre-build claim when it is stuck or a person paused it after the stop', () => {
    const cr = waiting();
    if (cr.stop === null) throw new Error('missing stop');
    cr.stop.releasedAt = NOW.toISOString();
    cr.ref.state = 'stuck';
    expect(placeOf(cr)).toBe('stuck');
    cr.ref.state = 'paused';
    cr.stop.stoppedAt = null;
    expect(placeOf(cr)).toBe('waiting');
    expect(runningOf(dispatchFacts({ changeRequests: [cr] }), REPO)).toEqual([]);
  });

  it('does not release behind a completed predecessor until its merge is seen', () => {
    const cr = waiting();
    cr.predecessors = [crId(16)];
    const predecessor = dcr(16, { started: true, station: 'done' });
    const facts = dispatchFacts({ changeRequests: [cr], unmerged: [predecessor] });
    expect(implementationGate(cr, facts)).toBe(false);
    expect(candidatesOf(facts)).toEqual([]);
    facts.unmerged = [];
    expect(implementationGate(cr, facts)).toBe(true);
    expect(candidatesOf(facts)).toEqual([cr]);
  });

  it('does not release while an earlier work item it waits on has no change request yet', () => {
    const cr = waiting();
    cr.waitsOnWorkItems = [wiId(4)];
    const facts = dispatchFacts({ changeRequests: [cr] });
    expect(implementationGate(cr, facts)).toBe(false);
    expect(candidatesOf(facts)).toEqual([]);
    const degree = {
      ...facts,
      repositorySettings: new Map([
        [
          REPO,
          {
            decision: 'degree' as const,
            stopAfter: 'release_planner' as const,
            maxImplementing: 0,
          },
        ],
      ]),
    };
    expect(releaseHold(cr, degree)).toMatchObject({ held: 'predecessor_wait', waitsFor: [] });
    cr.waitsOnWorkItems = [];
    expect(implementationGate(cr, facts)).toBe(true);
    expect(candidatesOf(facts)).toEqual([cr]);
  });

  it('keeps stepped-in code out of running and every candidate list', () => {
    const cr = dcr(18, { started: true });
    cr.stepped = true;
    const facts = dispatchFacts({ changeRequests: [cr] });
    expect(placeOf(cr)).toBe('waiting');
    expect(codeWindowOf(facts)).toEqual([cr]);
    expect(runningOf(facts, REPO)).toEqual([]);
    expect(candidatesOf(facts)).toEqual([]);
  });

  it('makes a revise back to build running again', () => {
    const cr = dcr(16, { started: true, station: 'final_review' });
    expect(placeOf(cr)).toBe('done');
    cr.ref.station = 'build';
    expect(placeOf(cr)).toBe('running');
  });
});
