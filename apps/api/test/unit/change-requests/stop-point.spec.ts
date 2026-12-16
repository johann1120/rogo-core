// The stop a change request runs with (one-cr-store 7.6): `stopFactsOf` — the one reading of it —
// reads the parameter its start set once in the CR store, from the start on, so a run on its way to
// its stop designs; the arrival the run recorded (`stopReached`, 7.5); the release as the row keeps
// it; none once its run went past the stop with no wait.

import type { CrViewStop } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { stopFactsOf, stopOf } from '../../../src/change-requests/core/domain/stop-point.js';

const stop = (over: Partial<CrViewStop> = {}): CrViewStop => ({
  after: 'detailed_design',
  state: 'before',
  stepIndex: null,
  epoch: 0,
  arrivedAt: null,
  leftAt: null,
  passedAt: null,
  ...over,
});
const none = { releasedBy: null, releasedAt: null };

describe('stopFactsOf', () => {
  it('reads the parameter before the run reaches its stop', () => {
    expect(stopFactsOf(stop(), none)).toEqual({
      stopAfter: 'detailed_design',
      source: { kind: 'unknown' },
      stoppedAt: null,
      releasedBy: null,
      releasedAt: null,
    });
  });

  it('reads the arrival while waiting, and the release after it', () => {
    const arrivedAt = '2026-11-09T10:00:00.000Z';
    expect(stopFactsOf(stop({ state: 'arrived', epoch: 1, arrivedAt }), none).stoppedAt).toEqual(
      new Date(arrivedAt),
    );
    const releasedAt = new Date('2026-11-09T11:00:00.000Z');
    expect(
      stopFactsOf(stop({ state: 'left', epoch: 1, arrivedAt }), { releasedBy: 'ann', releasedAt }),
    ).toEqual({
      stopAfter: 'detailed_design',
      source: { kind: 'unknown' },
      stoppedAt: null,
      releasedBy: 'ann',
      releasedAt,
    });
  });

  it('is none for a run that went past its stop with no wait', () => {
    expect(stopFactsOf(stop({ state: 'passed' }), none).stopAfter).toBeNull();
  });

  it('is none with no stop set, or the setting’s none', () => {
    expect(stopFactsOf(undefined, none).stopAfter).toBeNull();
    expect(stopFactsOf(stop({ after: null }), none).stopAfter).toBeNull();
    expect(stopFactsOf(stop({ after: 'none' }), none).stopAfter).toBeNull();
  });
});

describe('plan review stop', () => {
  it('accepts release_planner from the start, before its arrival', () => {
    expect(stopOf('release_planner')).toBe('release_planner');
    expect(stopFactsOf(stop({ after: 'release_planner' }), none).stopAfter).toBe('release_planner');
  });
});
