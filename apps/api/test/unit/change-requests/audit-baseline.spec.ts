// The change request's own columns its progress keeps (one-cr-store 8.6, `progressColumns`, written
// by the CR store in the progress write's transaction) and the status transition its
// `cr.state.changed` event names (`crChangeEvent`), read from the progress before it.

import type { CrProgressState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { crChangeEvent } from '../../../src/change-requests/core/domain/cr-store/event.js';
import { createDraftState } from '../../../src/change-requests/core/state/index.js';
import { progressColumns } from '../../../src/change-requests/infrastructure/data/prisma/PrismaCrStore.js';

const CREATED = new Date('2026-10-01T08:00:00Z');
const NOW = new Date('2026-10-01T09:00:00Z');
const CR_ID = '00000000-0000-4000-8000-000000000001';
function active(): CrProgressState {
  const state = createDraftState({ crId: CR_ID });
  state.seq = 1;
  state.lifecycle = { kind: 'active' };
  state.steps['cr/work'] = {
    stepIndex: 0,
    kind: 'activity',
    activityType: 'developer',
    statusOnEntry: 'implementation',
    status: 'running',
    cycle: 1,
  };
  state.position = {
    ...state.position,
    crStepKey: 'cr/work',
    crStepIndex: 0,
    activityType: 'developer',
    cycle: 1,
  };
  return state;
}
const row = (
  over: Partial<{ startedAt: Date | null; completedAt: Date | null; pausedAt: Date | null }> = {},
) => ({ startedAt: CREATED, completedAt: null, pausedAt: null, ...over });

describe('the progress write’s compatibility columns', () => {
  it('derives the transition status from the prior progress, never from the row', () => {
    const event = crChangeEvent({
      crId: CR_ID,
      change: {
        kind: 'progressWritten',
        mode: 'project',
        state: active(),
        at: NOW.toISOString(),
        correlationId: 'corr',
      },
      version: 1,
      generation: 0,
      opId: 'op',
      at: NOW.toISOString(),
      prior: {
        progress: { state: createDraftState({ crId: CR_ID }), updatedAt: CREATED.toISOString() },
      },
      next: { progress: { state: active(), updatedAt: NOW.toISOString() } },
    });
    expect(event).toMatchObject({
      type: 'cr.state.changed',
      eventId: `cr:${CR_ID}:generation:0:seq:1`,
      data: { fromStatus: 'draft', toStatus: 'implementation' },
    });
  });

  it('stamps first active entry once', () => {
    expect(progressColumns(active(), row({ startedAt: null }), NOW)).toMatchObject({
      startedAt: NOW,
    });
    expect(progressColumns(active(), row(), NOW)).not.toHaveProperty('startedAt');
  });
  it('writes terminal checkpoint time rather than transaction time', () => {
    const state = createDraftState({ crId: CR_ID });
    state.seq = 1;
    state.lifecycle = {
      kind: 'terminal',
      outcome: 'completed',
      at: CREATED.toISOString(),
      evidenceRefs: [],
      retiredParkRef: null,
    };
    expect(progressColumns(state, row(), NOW)).toMatchObject({ completedAt: CREATED });
  });
  it('stamps and preserves pause compatibility time', () => {
    const state = active();
    state.control.paused = true;
    state.control.pausedSince = CREATED.toISOString();
    expect(progressColumns(state, row(), NOW)).toMatchObject({ pausedAt: NOW });
    expect(progressColumns(state, row({ pausedAt: CREATED }), NOW)).toMatchObject({
      pausedAt: CREATED,
    });
  });
  it('clears pause time on resumed checkpoints', () => {
    expect(progressColumns(active(), row({ pausedAt: CREATED }), NOW)).toMatchObject({
      pausedAt: null,
    });
  });
});
