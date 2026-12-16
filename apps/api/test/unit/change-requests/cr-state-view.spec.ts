import { describe, expect, it } from 'vitest';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import { projectionStatus } from '../../../src/change-requests/core/state/view.js';
import { snapshotOf } from '../../_helpers/snapshot-of.js';

describe('projected park interruption cause', () => {
  it.each([
    'heartbeat',
    'worker_shutdown',
    'heartbeat_timeout',
    'interrupted',
  ])('classifies %s as interrupted for automatic resume', (code) => {
    const progress = createCrState({ crId: 'cr-1' });
    progress.park = {
      id: 'park-1',
      kind: 'error',
      cause: { kind: 'system', code },
      stepKey: 'cr/developer',
      cycle: 1,
      since: '2026-10-23T00:00:00.000Z',
      reasonRef: null,
      sourceRef: null,
      allowedInputs: ['resume'],
    };
    // The snapshot names the attempt it parked on, as the store derives it (one-cr-store 8.4).
    const state = snapshotOf(progress, { park: ['record-1'] });
    const view = projectionStatus(
      { state, generation: 0, seq: 0, updatedAt: '2026-10-23T00:00:00.000Z' },
      null,
    );
    expect(view.park?.cause).toBe('interrupted');
    expect(view.currentRecordIds).toEqual(['record-1']);
  });
});
