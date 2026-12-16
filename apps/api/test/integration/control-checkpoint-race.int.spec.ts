import { crStateInputSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { acceptInput } from '../../src/change-requests/core/state/index.js';
import {
  assertControllable,
  sendControlSignal,
  stopWorkflowForDelete,
} from '../../src/change-requests/features/control.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import {
  controlPark,
  installProjectedInputUpdates,
  projectControlState,
} from '../_helpers/cr-state-controls.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

let harness: TestHarness;
let crId: string;
function spyOnUpdate() {
  return vi.spyOn(getWorkflowEngine(), 'update');
}
let update: ReturnType<typeof spyOnUpdate>;
beforeEach(async () => {
  harness = buildTestApp();
  installProjectedInputUpdates(harness.store);
  update = spyOnUpdate();
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'checkpoint race',
      requirements: '# requirements',
    },
    'operator',
  );
  crId = cr.id;
  harness.store.workflowRuns = new Map([
    [`cr-${crId}`, { runId: 'run-1', status: 'running', generation: 0, restartOf: null }],
  ]);
  await projectControlState(harness.store, crId, controlPark('error', 'park-before'));
});
afterEach(() => {
  resetAllPorts();
});

function moveParkDuringDelivery(): void {
  update.mockImplementationOnce(async <T>(request: { args: unknown[] }): Promise<T> => {
    const input = crStateInputSchema.parse(request.args[0]);
    const projection = harness.store.crProjections.get(crId);
    if (projection === undefined) throw new Error('Missing declared projection');
    const park = projection.state.park;
    if (park === null) throw new Error('Missing declared park');
    const live = structuredClone(projection.state);
    live.park = { ...park, id: 'park-after' };
    const result = acceptInput(live, input);
    await getCrStateProjection().project(result.state, 'checkpoint-race');
    return result.receipt as T;
  });
}

describe('CR-wide control at a newly projected park', () => {
  it.each([
    'pause',
    'cancel',
  ] as const)('refreshes %s once after an acknowledged stale envelope', async (signal) => {
    moveParkDuringDelivery();
    await expect(sendControlSignal(crId, signal, 'operator')).resolves.toMatchObject({ signal });
    const sent = update.mock.calls.map(([call]) => crStateInputSchema.parse(call.args[0]));
    expect(sent).toHaveLength(2);
    expect(sent[0]?.parkId).not.toBe(sent[1]?.parkId);
    expect(sent[1]?.parkId).toBe('park-after');
    const state = harness.store.crProjections.get(crId)?.state;
    expect(state?.rejected.at(-1)?.reason).toBe('park_mismatch');
    expect(state?.inputs.at(-1)?.id).toBe(sent[1]?.id);
  });

  it('uses the checkpoint when the compatibility status claims the CR already ended', async () => {
    const row = harness.store.changeRequests.get(crId);
    if (row === undefined) throw new Error('Missing declared CR');
    row.status = 'completed';
    await expect(assertControllable(crId)).resolves.toBeUndefined();
    const cancel = vi.spyOn(getWorkflowEngine(), 'cancel');
    await stopWorkflowForDelete(crId);
    expect(cancel).toHaveBeenCalledWith(`cr-${crId}`);
  });

  it('never retargets a park-specific Resume to a different park', async () => {
    moveParkDuringDelivery();
    await expect(sendControlSignal(crId, 'resume', 'operator')).rejects.toThrow('park_mismatch');
    expect(update).toHaveBeenCalledTimes(1);
    expect(harness.store.crProjections.get(crId)?.state.inputs).toEqual([]);
  });
});
