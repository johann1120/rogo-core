import { afterEach, expect, it } from 'vitest';
import { getBaseConflicts } from '../../src/change-requests/core/ports/BaseConflicts.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { createCrState } from '../../src/change-requests/core/state/create.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

it('settled-only proposal fixtures use validated canonical status instead of compatibility columns', async () => {
  const h = buildTestApp();
  const cr = await getChangeRequestService().create(
    { repositoryId: TEST_IDS.repositoryId, title: 'Canonical proposal', requirements: 'Brief' },
    null,
  );
  h.store.changeRequests.set(cr.id, { ...cr, status: 'blocked' });
  const conflicts = getBaseConflicts();
  const conflict = await conflicts.open(
    {
      changeRequestId: cr.id,
      source: 'check',
      redoRequestId: null,
      activityType: 'cr_reviewer',
      targetBranch: 'main',
      targetSha: 'a'.repeat(40),
      oursSha: 'b'.repeat(40),
      commits: [],
      commitsTotal: 0,
      files: ['src/app.ts'],
    },
    [],
    'record',
  );
  const claim = () => conflicts.claimProposal('worker', 60_000, { settledOnly: true });
  expect(await claim()).toBeNull();
  h.store.crProjections.delete(cr.id);
  expect(await claim()).toBeNull();
  const state = createCrState({ crId: cr.id });
  state.lifecycle = {
    kind: 'terminal',
    outcome: 'failed',
    at: new Date().toISOString(),
    evidenceRefs: [],
    retiredParkRef: null,
  };
  const projection = {
    state,
    generation: state.generation,
    seq: state.seq,
    updatedAt: new Date().toISOString(),
  };
  // The progress's identity is its state's own (one-cr-store 8.6): a state naming another CR.
  h.store.crProjections.set(cr.id, {
    ...projection,
    state: { ...state, crId: '00000000-0000-4000-8000-00000000beef' },
  });
  await expect(Promise.resolve().then(claim)).rejects.toThrow('identity');
  h.store.crProjections.set(cr.id, projection);
  h.store.changeRequests.set(cr.id, { ...cr, status: 'implementation' });
  expect(await claim()).toMatchObject({ id: conflict.id, leaseHolder: 'worker' });
});
