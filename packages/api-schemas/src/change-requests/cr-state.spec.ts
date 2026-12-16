import { describe, expect, it } from 'vitest';

import { crRoundPathSchema, crStateSchema, phaseRoundStepKey, roundPathKey } from './cr-state.js';

// A state as a build before run history wrote it: no `run`, no `rounds`. Frozen here as JSON so a
// later change to the schema is checked against what older checkpoints actually hold.
const OLDER_STATE = JSON.parse(`{
  "crId": "cr-1",
  "schemaVersion": 1,
  "generation": 0,
  "executionEpoch": 0,
  "seq": 4,
  "correlationId": "corr-1",
  "definitionHash": "sha256:abc",
  "lifecycle": { "kind": "active" },
  "position": {
    "crStepKey": "cr/design",
    "crStepIndex": 0,
    "phaseId": null,
    "phaseIndex": -1,
    "phaseStepKey": null,
    "phaseStepIndex": -1,
    "activityType": "solution_architect",
    "cycle": 1,
    "gateAt": null
  },
  "steps": {
    "cr/design": {
      "stepIndex": 0,
      "kind": "activity",
      "statusOnEntry": "design",
      "activityType": "solution_architect",
      "status": "running",
      "cycle": 1,
      "recordIds": ["record-1"]
    }
  },
  "gates": {},
  "phases": [],
  "panels": {},
  "counters": {},
  "park": null,
  "inputs": [],
  "rejected": [],
  "control": {
    "paused": false,
    "pausedSince": null,
    "stop": { "at": null, "passed": false, "epoch": 0, "releaseRef": null }
  },
  "delivery": { "pr": null, "closeRecordRef": null, "mergeRecordRef": null }
}`) as Record<string, unknown>;

describe('crStateSchema run history fields', () => {
  it('parses an older state without run and rounds, and keeps them absent', () => {
    const parsed = crStateSchema.parse(OLDER_STATE);
    expect(parsed.run).toBeUndefined();
    expect(parsed.rounds).toBeUndefined();
  });

  it('parses a state with run and rounds on CR, phase and phase-step paths', () => {
    const rounds = {
      [roundPathKey({ stepId: 'design' })]: 3,
      [roundPathKey({ stepId: 'implementation' })]: 1,
      [roundPathKey({ stepId: 'implementation', phaseNumber: 1 })]: 1,
      [roundPathKey({ stepId: 'implementation', phaseNumber: 1, phaseStepId: 'developer' })]: 2,
    };
    const parsed = crStateSchema.parse({ ...OLDER_STATE, run: 2, rounds });
    expect(parsed.run).toBe(2);
    expect(parsed.rounds).toEqual({
      design: 3,
      implementation: 1,
      'implementation/phase-1': 1,
      'implementation/phase-1/developer': 2,
    });
  });

  it('parses an empty rounds map (a new run before its first step)', () => {
    expect(crStateSchema.safeParse({ ...OLDER_STATE, run: 1, rounds: {} }).success).toBe(true);
  });

  it.each([0, -1, 1.5, '1', null])('refuses a round counter of %j', (value) => {
    expect(crStateSchema.safeParse({ ...OLDER_STATE, rounds: { design: value } }).success).toBe(
      false,
    );
  });

  it.each([
    'cr/design',
    'phase:p1/developer',
    'impl/p1/developer',
    'impl/phase-0',
    'review~m1',
    '',
  ])('refuses a rounds key %j that is not a round path', (key) => {
    expect(crStateSchema.safeParse({ ...OLDER_STATE, rounds: { [key]: 1 } }).success).toBe(false);
  });

  it.each([0, -2, 1.5])('refuses a run of %j', (run) => {
    expect(crStateSchema.safeParse({ ...OLDER_STATE, run }).success).toBe(false);
  });
});

describe('roundPathKey', () => {
  it('keys a phase by its number, never its id', () => {
    expect(phaseRoundStepKey(2)).toBe('phase-2');
    expect(roundPathKey({ stepId: 'implementation', phaseNumber: 2, phaseStepId: 'review' })).toBe(
      'implementation/phase-2/review',
    );
  });

  it('refuses a phase step without its phase, and ids the path cannot hold', () => {
    expect(() => roundPathKey({ stepId: 'implementation', phaseStepId: 'developer' })).toThrow();
    expect(() => roundPathKey({ stepId: 'a/b' })).toThrow();
    expect(() => roundPathKey({ stepId: 'review~m1' })).toThrow();
    expect(() => roundPathKey({ stepId: 'implementation', phaseNumber: 0 })).toThrow();
    expect(crRoundPathSchema.safeParse('implementation/phase-1/developer').success).toBe(true);
  });
});
