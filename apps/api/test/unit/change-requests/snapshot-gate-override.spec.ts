// The snapshot's two readers for a review override (_plans/review-override.md):
// the gate a CR is parked on, and the gates an operator overrode.

import { describe, expect, it } from 'vitest';
import { lastParkFromEvents } from '../../../src/change-requests/core/domain/park.js';
import { readPhaseCloserBlock } from '../../../src/change-requests/core/domain/phase-closer-block.js';
import { gateOverridesFromEvents } from '../../../src/change-requests/core/domain/snapshot.js';
import type { WorkflowEventType } from '../../../src/change-requests/core/domain/workflow.js';
import type { EventLogRow } from '../../../src/shared/core/domain/event-log.js';
import { problemOf } from '../../../src/shared/core/domain/problem.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

const CR = 'cr-1';

function row(
  eventType: WorkflowEventType,
  at: string,
  eventData: Record<string, unknown>,
  entityId: string | null = CR,
): EventLogRow {
  return {
    id: `${eventType}-${at}`,
    eventType,
    changeRequestId: CR,
    correlationId: 'corr',
    occurredAt: new Date(at),
    entityType: 'change_request',
    entityId,
    eventData,
    createdAt: new Date(at),
  };
}

function fixtureView(status: string, events: EventLogRow[]) {
  return materializeCrFixture({ crId: CR, status, events }).view;
}
function projectedGate(status: string, events: EventLogRow[]) {
  const gate = fixtureView(status, events).parkedGate;
  if (gate === null) return null;
  return {
    stepIndex: gate.stepIndex,
    phaseId: gate.phaseId,
    producer: gate.producer,
    reason: gate.reason,
    ...(gate.closer === undefined ? {} : { closer: gate.closer }),
  };
}
const gatePark = row('cr.blocked', '2026-09-26T02:26:40Z', {
  stepIndex: 10,
  activityType: null,
  blockKind: 'error',
  reason: 'gate cycle: 1 cycles exhausted',
  gate: { phaseId: null, producer: 'developer' },
});

describe('projectedGate', () => {
  it('names the gate of the last park while the CR is blocked', () => {
    expect(projectedGate('blocked', [gatePark])).toEqual({
      stepIndex: 10,
      phaseId: null,
      // The final review's producer (final-review-sends-fixes-to-developer 3.1).
      producer: 'developer',
      reason: 'gate cycle: 1 cycles exhausted',
    });
  });

  it('is null once the CR has left blocked', () => {
    expect(projectedGate('final_review', [gatePark])).toBeNull();
  });

  it('is null when the last park was not a gate', () => {
    const later = row('cr.blocked', '2026-09-26T03:00:00Z', {
      stepIndex: 11,
      activityType: 'preview_deploy',
      blockKind: 'error',
      reason: 'deploy failed',
    });
    expect(projectedGate('blocked', [later, gatePark])).toBeNull();
  });
});

describe('gateOverridesFromEvents', () => {
  it('reads each override, its phase from the envelope, oldest first', () => {
    const phase = row(
      'cr.gate.overridden',
      '2026-09-26T03:00:00Z',
      { stepIndex: 2, producer: 'developer', by: 'u-1', reason: 'b', blockedReason: null },
      'phase-1',
    );
    const cr = row('cr.gate.overridden', '2026-09-26T02:00:00Z', {
      stepIndex: 8,
      producer: 'cr_reviewer',
      by: 'u-1',
      reason: 'a',
      blockedReason: 'gate cycle: 1 cycles exhausted',
    });
    expect(gateOverridesFromEvents(CR, [phase, cr])).toEqual([
      {
        phaseId: null,
        stepIndex: 8,
        producer: 'cr_reviewer',
        by: 'u-1',
        reason: 'a',
        blockedReason: 'gate cycle: 1 cycles exhausted',
        occurredAt: '2026-09-26T02:00:00.000Z',
      },
      {
        phaseId: 'phase-1',
        stepIndex: 2,
        producer: 'developer',
        by: 'u-1',
        reason: 'b',
        blockedReason: null,
        occurredAt: '2026-09-26T03:00:00.000Z',
      },
    ]);
  });

  it('refuses a payload that is not the published shape', () => {
    const bad = row('cr.gate.overridden', '2026-09-26T02:00:00Z', { stepIndex: 8 });
    expect(() => gateOverridesFromEvents(CR, [bad])).toThrow(/not the published shape/);
  });
});

const closer = {
  activityRecordId: 'closer-1',
  statusesReadable: true,
  steps: [{ step: 'S7', status: 'blocked', note: 'owner sign-off unavailable' }],
};

describe('phase completion acceptance metadata', () => {
  it('preserves blocked-step identity and notes in the park, problem and acceptance history', () => {
    const blocked = row('cr.blocked', '2026-09-26T03:00:00Z', {
      stepIndex: 5,
      activityType: 'phase_closer',
      blockKind: 'error',
      reason: 'steps blocked: S7',
      gate: { phaseId: 'phase-1', producer: 'developer', closer },
    });
    expect(projectedGate('blocked', [blocked])?.closer).toEqual(closer);
    expect(lastParkFromEvents(CR, [blocked])?.gate?.closer).toEqual(closer);
    expect(
      problemOf({
        view: fixtureView('blocked', [blocked]),
        records: [],
        baseConflict: null,
      })?.overridable,
    ).toBe(true);
    const accepted = row(
      'cr.gate.overridden',
      '2026-09-26T04:00:00Z',
      {
        stepIndex: 5,
        producer: 'developer',
        by: 'person',
        reason: 'accepted',
        closer,
      },
      'phase-1',
    );
    expect(gateOverridesFromEvents(CR, [accepted])[0]?.closer).toEqual(closer);
  });

  it('accepts explicitly unreadable statuses, but refuses malformed or unreasoned statuses', () => {
    expect(readPhaseCloserBlock({ ...closer, statusesReadable: false, steps: [] })).toEqual({
      ...closer,
      statusesReadable: false,
      steps: [],
    });
    for (const invalid of [
      { ...closer, activityRecordId: '' },
      { ...closer, steps: [] },
      { ...closer, statusesReadable: false },
      { ...closer, steps: [...closer.steps, ...closer.steps] },
      { ...closer, steps: [{ step: 'S7', status: 'done', note: 'why' }] },
      { ...closer, steps: [{ step: 'S7', status: 'blocked', note: ' ' }] },
    ])
      expect(readPhaseCloserBlock(invalid)).toBeNull();
  });

  it('malformed acceptance metadata never makes an ordinary closer failure overridable', () => {
    const failed = row('cr.blocked', '2026-09-26T03:00:00Z', {
      stepIndex: 5,
      activityType: 'phase_closer',
      blockKind: 'error',
      reason: 'process crashed',
      gate: { phaseId: 'phase-1', producer: 'developer', closer: { ...closer, steps: [] } },
    });
    expect(projectedGate('blocked', [failed])?.closer).toBeUndefined();
    // The park as the workflow writes a crashed closer (`v9-workflow.ts` parkKind: an activity
    // step with no readable statuses is an `error`, released by Resume or Redo).
    const view = fixtureView('blocked', [failed]);
    const park = view.state.park;
    if (park === null) throw new Error('no park');
    view.state.park = { ...park, kind: 'error', allowedInputs: ['resume', 'redo'] };
    expect(problemOf({ view, records: [], baseConflict: null })?.overridable).toBe(false);
    // And even a gate park that allows Override never takes a malformed closer for a readable one:
    // a closer park needs its readable record to offer it.
    view.state.park = { ...park, kind: 'closer', allowedInputs: ['resume', 'override', 'redo'] };
    expect(problemOf({ view, records: [], baseConflict: null })?.overridable).toBe(false);
  });
});
