import type { StopPointSource } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import {
  type ParkState,
  parkPolicy,
  parkVersionOf,
} from '../../../src/change-requests/core/next-actions/park.js';
import { stopParkCause } from '../../../src/change-requests/core/next-actions/stop-park-cause.js';
import { stopPointExplanation } from '../../../src/change-requests/core/next-actions/stop-point.js';

const arrivedAt = '2026-11-12T12:00:00.000Z';
const repository: StopPointSource = {
  kind: 'repository_policy',
  repositoryId: 'repo-a',
  setting: 'dispatcher.stopAfter',
  selectedAt: arrivedAt,
};
const person: StopPointSource = { kind: 'person', by: 'auth0|operator', selectedAt: arrivedAt };
const facts = {
  arrivedAt,
  releasedAt: null,
  releaseClaimed: false,
  dispatcherActs: true,
  paused: false,
  personReleaseOffered: true,
};
describe('shared stop explanation', () => {
  it.each<[StopPointSource, string]>([
    [repository, 'Repository policy selected'],
    [person, 'A person selected'],
    [{ kind: 'unknown' }, 'does not record who'],
  ])('reports saved provenance %s independently of the live Dispatcher switch', (source, text) => {
    for (const dispatcherActs of [false, true]) {
      const result = stopPointExplanation({ ...facts, source, dispatcherActs });
      expect(result.source).toEqual(source);
      expect(result.explanation).toContain(text);
      expect(result.automation).toBe(dispatcherActs ? 'on' : 'off');
      expect(result.release).toBe('pending_checks');
      expect(result.explanation).not.toContain('once nothing overlaps');
      expect(result.next).toContain('Admission is checked again');
    }
  });
  it('keeps legacy unknown and explicitly unavailable automation separate from off', () => {
    expect(stopPointExplanation({ ...facts, dispatcherActs: null })).toMatchObject({
      source: { kind: 'unknown' },
      automation: 'unknown',
      release: 'pending_checks',
    });
  });
  it('reports pause, pending claim and current hold without promising release', () => {
    expect(stopPointExplanation({ ...facts, paused: true }).release).toBe('paused');
    expect(
      stopPointExplanation({ ...facts, releaseClaimed: true, releasedAt: arrivedAt }),
    ).toMatchObject({ release: 'claimed', next: 'Wait for the pending release to reach the run.' });
    expect(stopPointExplanation({ ...facts, admissionHold: 'no_score' }).explanation).toContain(
      'current overlap score',
    );
    expect(stopPointExplanation({ ...facts, admissionHold: null })).toMatchObject({
      release: 'available',
    });
    expect(stopPointExplanation({ ...facts, admissionHold: null }).explanation).toContain(
      'release rechecks',
    );
  });
  it('does not conflate a released arrival with a new stop that has not arrived', () => {
    expect(stopPointExplanation({ ...facts, arrivedAt: null }).release).toBe('not_arrived');
    expect(stopPointExplanation({ ...facts, arrivedAt: null, releasedAt: arrivedAt }).release).toBe(
      'released',
    );
  });
  it('the workflow cause uses only frozen source, with legacy unknown', () => {
    expect(stopParkCause(repository, 'detailed_design')).toEqual({
      kind: 'system',
      code: 'repository_stop_policy',
    });
    expect(stopParkCause(person, 'detailed_design')).toEqual({
      kind: 'person',
      code: 'detailed_design',
    });
    expect(stopParkCause(undefined, 'detailed_design')).toEqual({
      kind: 'unknown',
      code: 'stop_source_unknown',
    });
  });
  it('the shared park policy remains the release authority and pause changes its version fence', () => {
    const park: ParkState['park'] = {
      id: 'park-a',
      kind: 'stop_point',
      cause: { kind: 'system', code: 'repository_stop_policy' },
      stepKey: 'cr/implementation',
      cycle: 1,
      since: arrivedAt,
      allowedInputs: ['stop_release', 'redo'],
      sourceRef: null,
      reasonRef: null,
      recordIds: [],
    };
    const state: ParkState = {
      changeRequestId: 'cr-a',
      generation: 1,
      park,
      gate: null,
      redo: null,
      stepInId: null,
      paused: false,
    };
    const version = (paused: boolean) =>
      parkVersionOf({
        crId: 'cr-a',
        generation: 1,
        lifecycle: { kind: 'active' },
        position: {},
        park,
        paused,
      });
    expect(parkPolicy(state)).toEqual(['stop_release']);
    // A switch changes the explanation; admission still rechecks it at act-time.
    expect(stopPointExplanation({ ...facts, dispatcherActs: false }).automation).toBe('off');
    expect(stopPointExplanation({ ...facts, dispatcherActs: true }).automation).toBe('on');
    expect(version(false)).not.toBe(version(true));
  });
});
