import type { CrProgressState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import {
  repairedParkInputs,
  repairParkPermissions,
} from '../../../scripts/repair-park-permissions.js';
import { createCrState } from '../../../src/change-requests/core/state/index.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { ensureCrRow } from '../../_helpers/store-facts.js';

function parked(code = 'gate_blocked'): CrProgressState {
  const state = createCrState({ crId: 'cr-repair', lifecycle: 'active' });
  state.park = {
    id: 'old-park',
    kind: 'gate_blocked',
    cause: { kind: 'work', code },
    stepKey: 'cr/review',
    cycle: 2,
    reasonRef: null,
    since: '2026-11-10T09:00:00.000Z',
    allowedInputs: ['resume', 'override', 'redo'],
    sourceRef: null,
  };
  return state;
}

describe('one-shot repair of stored override permissions', () => {
  it('an old crash park loses override; CR-21 keeps it without exhausting its budget', () => {
    expect(repairedParkInputs(parked())).toEqual(['resume', 'redo']);
    expect(repairedParkInputs(parked('not_converging'))).toBeNull();
  });

  it('lists without writing, applies through the store once, and leaves CR-21 alone', async () => {
    const memory = createInMemoryStore();
    const store = new FakeCrStore(memory);
    const state = parked();
    state.position.crStepKey = 'cr/review';
    state.position.crStepIndex = 3;
    state.position.cycle = 2;
    state.steps['cr/review'] = {
      stepIndex: 3,
      kind: 'gate_cycle',
      statusOnEntry: 'design_review',
      activityType: null,
      status: 'blocked',
      cycle: 2,
    };
    ensureCrRow(memory, state.crId);
    createFakeCrDocument(memory, state.crId, { generation: state.generation, status: 'blocked' });
    const row = memory.crDocuments.get(state.crId);
    if (row === undefined) throw new Error('no CR store document');
    row.view.progress = { state, updatedAt: '2026-11-10T09:00:00.000Z' };
    expect(await repairParkPermissions(store, [state.crId])).toEqual([
      { crId: state.crId, parkId: 'old-park', removed: false },
    ]);
    expect((await store.read(state.crId))?.view.progress?.state.park?.allowedInputs).toContain(
      'override',
    );
    await expect(
      repairParkPermissions(store, [state.crId], true, () => Promise.resolve(false)),
    ).rejects.toThrow('workflow must be closed');
    expect(
      await repairParkPermissions(store, [state.crId], true, () => Promise.resolve(true)),
    ).toEqual([{ crId: state.crId, parkId: 'old-park', removed: true }]);
    expect((await store.read(state.crId))?.view.progress?.state.park?.allowedInputs).toEqual([
      'resume',
      'redo',
    ]);
    expect(
      await repairParkPermissions(store, [state.crId], true, () => Promise.resolve(true)),
    ).toEqual([]);
  });
});
