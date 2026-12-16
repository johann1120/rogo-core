// The status of a change request's progress as read from its CR store document (one-cr-store 8.6):
// its identity and its state are the progress's own, so a reader refuses only a progress that is
// missing, belongs to another change request or is no valid state.

import { describe, expect, it } from 'vitest';
import { statusOfCrProjection } from '../../../src/change-requests/core/ports/CrStateReader.port.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import { projectionOfProgress } from '../../../src/change-requests/infrastructure/data/prisma/stored-cr-projections.js';

function stored() {
  const state = createCrState({ crId: 'cr-a', lifecycle: 'draft' });
  return { state, updatedAt: new Date(0).toISOString() };
}

describe('the persisted CR progress boundary', () => {
  it('reads an exact progress and derives its canonical status', () => {
    const progress = stored();
    const projection = projectionOfProgress(progress);
    expect(projection).toEqual({
      state: progress.state,
      generation: progress.state.generation,
      seq: progress.state.seq,
      updatedAt: new Date(0).toISOString(),
    });
    expect(statusOfCrProjection('cr-a', projection)).toBe('draft');
  });

  it('refuses a progress belonging to another requested CR', () => {
    expect(() => statusOfCrProjection('cr-b', projectionOfProgress(stored()))).toThrow('identity');
  });

  it.each([null, undefined])('refuses an unavailable progress: %s', (row) => {
    expect(() => statusOfCrProjection('cr-a', row)).toThrow('no durable state');
  });

  it('refuses schema-valid state with an invalid current position', () => {
    const progress = stored();
    progress.state.lifecycle = { kind: 'active' };
    progress.state.position.crStepKey = 'cr/foreign';
    progress.state.position.crStepIndex = 1;
    expect(() => projectionOfProgress(progress)).toThrow('not in its definition');
  });
});
