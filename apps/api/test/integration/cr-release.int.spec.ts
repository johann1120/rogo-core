// The release from the stop point into implementation (_plans/mvp-rework/10-cr-orchestration.md,
// "Release and redo"), through `POST /api/change-requests/:id/release`, against the fakes: a change
// request its row and its run say waits at its stop point is released — the admission claims the
// release under the customer's lock and the run is sent `releaseStop` for its current arrival, with
// the `cr.release_requested` line. A person's release is a command: overlapping implementing work
// never refuses it — it is released and paused at once as the Dispatcher's pause, waiting for that
// work. Refused: 409 `NOT_AT_STOP_POINT` / `ALREADY_RELEASED`. A durable pending release keeps its claim; explicit refusal returns it.

import { crProgressStateSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { releaseChangeRequest } from '../../src/change-requests/core/pipeline/release-change-request.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { assertCrState } from '../../src/change-requests/core/state/index.js';
import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { DISPATCH_DECISION } from '../../src/platform/core/domain/settings/dispatcher.js';
import { SystemDownError } from '../../src/shared/core/domain/errors.js';
import {
  getWorkflowEngine,
  type WorkflowUpdateInput,
} from '../../src/shared/core/ports/WorkflowEngine.port.js';
import {
  installProjectedInputUpdates,
  projectedInputsOf,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import { CODE_MAP } from '../_helpers/dispatch.js';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { customerId, repositoryId } = TEST_IDS;
const auth = { 'x-test-user': 'auth0|ops' };
const STOPPED = new Date('2026-10-18T10:00:00.000Z');

describe('POST /api/change-requests/:id/release — the stop point (10)', () => {
  let h: TestHarness;

  // A change request of the test repository declaring these functional areas.
  async function cr(declared: string[], status = 'paused') {
    const seeded = await seedChangeRequest(h, { title: `Declares ${declared.join(', ')}`, status });
    const row = h.store.changeRequests.get(seeded.id);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(seeded.id, {
      ...row,
      startedBy: 'auth0|ops',
      metadata: {
        ...row.metadata,
        areas: declared.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
      },
    });
    setProjectedControlFixture(h.store, seeded.id, {
      status,
    });
    h.store.workflowRuns ??= new Map();
    h.store.workflowRuns.set(workflowIdFor(seeded.id), {
      runId: `run-${seeded.id}`,
      status: 'running',
      generation: 0,
      restartOf: null,
    });
    return seeded;
  }

  // Waiting at its stop point: on its row, and in its run (arrival `epoch`).
  async function waiting(declared: string[], epoch = 1) {
    const seeded = await cr(declared);
    const row = h.store.changeRequests.get(seeded.id);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(seeded.id, {
      ...row,
      stopAfter: 'detailed_design',
      stoppedAt: STOPPED,
      releasedBy: null,
      releasedAt: null,
    });
    const state = setProjectedControlFixture(h.store, seeded.id, {
      status: 'paused',
      isPaused: false,
      stepIndex: 4,
      park: { kind: 'stop_point', reason: 'detailed design accepted' },
    });
    state.control.stop = { at: state.position.crStepKey, passed: false, epoch, releaseRef: null };
    crProgressStateSchema.parse(state);
    assertCrState(state);
    return seeded;
  }

  const release = (id: string, body?: object) => {
    const req = request(h.app).post(`/api/change-requests/${id}/release`).set(auth);
    return body === undefined ? req : req.send(body);
  };

  const releaseInputs = () => projectedInputsOf(h.store, 'stop_release');

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
    const map = await getFunctionalAreaStore().get(repositoryId);
    if (map === null) throw new Error('no code map');
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('releases one waiting at its stop: 202, the claim, the signal for its arrival, the audit line', async () => {
    const id = (await waiting(['payments'], 2)).id;
    const row = h.store.changeRequests.get(id);
    if (row === undefined) throw new Error('missing release fixture');
    // Current v9 parks never populate the retired stop timestamp.
    h.store.changeRequests.set(id, { ...row, stoppedAt: null });
    const res = await release(id);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body).toEqual({ workflowId: workflowIdFor(id), paused: false, pausedFor: [] });
    expect(h.store.changeRequests.get(id)).toMatchObject({
      releasedBy: 'auth0|ops',
      releasedAt: expect.any(Date),
    });
    expect(releaseInputs()).toHaveLength(1);
    expect(releaseInputs()[0]).toMatchObject({
      workflowId: workflowIdFor(id),
      update: 'crInput',
      args: [{ kind: 'stop_release', epoch: 2 }],
    });
    expect(h.audit.ofType('cr.release_requested').map((e) => e.payload)).toEqual([
      { by: 'auth0|ops', acknowledged: false, epoch: 2 },
    ]);
  });

  it('409 NOT_AT_STOP_POINT for one not waiting, ALREADY_RELEASED for a second release', async () => {
    const running = await cr(['ledger'], 'design');
    const notWaiting = await release(running.id);
    expect(notWaiting.status).toBe(409);
    expect(notWaiting.body.error.code).toBe('NOT_AT_STOP_POINT');

    const id = (await waiting(['refunds'])).id;
    expect((await release(id)).status).toBe(202);
    const again = await release(id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_RELEASED');
    expect(releaseInputs()).toHaveLength(1);
  });

  it.each([
    ['switched off', false],
    ['switched on', true],
  ])('a person’s release meeting implementing work (%s) goes, paused as the Dispatcher’s pause for it', async (_label, acts) => {
    // The `hold` release policy; `degree` (the default) waits for an overlap score (below).
    await h.settings.override(DISPATCH_DECISION, 'hold');
    const implementing = await cr(['payments'], 'implementation');
    const id = (await waiting(['refunds'])).id;
    if (acts) await h.dispatchStore.setActs(customerId, true, 'auth0|ops');
    const res = await release(id);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const ref = `CR-${String(h.store.changeRequests.get(implementing.id)?.crNumber)}`;
    expect(res.body).toEqual({ workflowId: workflowIdFor(id), paused: true, pausedFor: [ref] });
    expect(h.store.changeRequests.get(id)).toMatchObject({ releasedBy: 'auth0|ops' });
    expect(releaseInputs()).toHaveLength(1);
    expect(projectedInputsOf(h.store, 'pause')).toHaveLength(1);
    expect(h.startAdmission.heldPauses).toEqual([
      { changeRequestId: id, waitsFor: [implementing.id] },
    ]);
    expect(h.audit.ofType('cr.release_requested').map((e) => e.payload)).toEqual([
      { by: 'auth0|ops', acknowledged: false, epoch: 1, heldBy: [ref] },
    ]);
  });

  it('under the degree policy, a release meeting implementing work is scored in sync and released within the allowance', async () => {
    await cr(['payments'], 'implementation');
    const id = (await waiting(['refunds'])).id;
    const res = await release(id);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(releaseInputs()).toHaveLength(1);
  });

  it('worker unavailability retains the exact claim for the durable pending release', async () => {
    const id = (await waiting(['ledger'])).id;
    h.store.updateShouldFail = new SystemDownError(['probe.temporal']);
    const down = await release(id);
    expect(down.status).toBeGreaterThanOrEqual(500);
    const claim = h.store.changeRequests.get(id)?.metadata?.['stopReleaseClaim'];
    expect(h.store.changeRequests.get(id)?.releasedAt).toBeInstanceOf(Date);
    expect(claim).toMatchObject({ generation: 0, epoch: 1, parkId: expect.any(String) });

    h.store.updateShouldFail = new Error('the call failed after Temporal was asked');
    await expect(
      releaseChangeRequest(id, { by: 'auth0|ops', acknowledged: false, resend: true }),
    ).rejects.toThrow('the call failed after Temporal was asked');
    expect(h.store.changeRequests.get(id)).toMatchObject({
      releasedBy: 'auth0|ops',
      releasedAt: expect.any(Date),
      stoppedAt: STOPPED,
      metadata: { stopReleaseClaim: claim },
    });
    expect(h.audit.ofType('cr.release_requested')).toEqual([]);
    delete h.store.updateShouldFail;
    await releaseChangeRequest(id, { by: 'auth0|ops', acknowledged: false, resend: true });
    expect(releaseInputs()).toHaveLength(1);
    expect(h.audit.ofType('cr.release_requested')[0]?.payload).toMatchObject({ resent: true });
  });

  it('returns a new claim on explicit refusal without relying on the retired stop column', async () => {
    const id = (await waiting(['ledger'])).id;
    const row = h.store.changeRequests.get(id);
    if (row === undefined) throw new Error('missing release fixture');
    h.store.changeRequests.set(id, { ...row, stoppedAt: null });
    vi.spyOn(getWorkflowEngine(), 'update').mockImplementationOnce(
      <T>(input: WorkflowUpdateInput): Promise<T> => {
        const envelope = input.args[0] as { id: string; generation: number };
        return Promise.resolve({
          accepted: false,
          inputId: envelope.id,
          generation: envelope.generation,
          seq: h.store.crProjections.get(id)?.seq ?? 0,
          reason: 'park_mismatch',
        } as T);
      },
    );
    expect((await release(id)).status).toBe(409);
    expect(h.store.changeRequests.get(id)?.releasedAt).toBeNull();
    expect(h.store.changeRequests.get(id)?.metadata).not.toHaveProperty('stopReleaseClaim');
  });

  it('a stale cleanup cannot give back another stop arrival or actor claim', async () => {
    const id = (await waiting(['ledger'])).id;
    expect((await release(id)).status).toBe(202);
    const row = h.store.changeRequests.get(id);
    const arrival = row?.metadata?.['stopReleaseClaim'] as {
      generation: number;
      epoch: number;
      parkId: string;
    };
    expect(arrival).toBeDefined();
    const crs = getChangeRequestService();
    await crs.giveBackRelease(id, 'auth0|ops', { ...arrival, epoch: arrival.epoch + 1 });
    await crs.giveBackRelease(id, 'auth0|someone-else', arrival);
    expect(h.store.changeRequests.get(id)?.releasedAt).toBeInstanceOf(Date);
    await crs.giveBackRelease(id, 'auth0|ops', arrival);
    expect(h.store.changeRequests.get(id)?.releasedAt).toBeNull();
    expect(h.store.changeRequests.get(id)?.metadata).not.toHaveProperty('stopReleaseClaim');
  });
});
