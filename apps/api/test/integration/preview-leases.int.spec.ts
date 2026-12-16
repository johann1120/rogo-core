import {
  installProjectedInputUpdates,
  projectedInputsOf,
  setProjectedControlFixture,
} from '../_helpers/cr-state-controls.js';
import { seedChangeRequest } from './_setup.js';
// Preview leases through the api (_plans/rogo-preview-cap-and-build.md, 3.4–3.5):
// a CR delete takes its preview down before its worktree goes and wakes the
// waiters; the operator's DELETE /api/preview-leases/:changeRequestId clears a
// stuck lease without SQL.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  registerPreviewDeployer,
  resetPreviewDeployer,
} from '../../src/change-requests/core/ports/PreviewDeployer.port.js';
import {
  getPreviewLeaseStore,
  type IPreviewLeaseStore,
} from '../../src/change-requests/core/ports/PreviewLeaseStore.port.js';
import { FakePreviewDeployer } from '../../src/shared/core/ports/__fakes__/FakePreviewDeployer.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const STOPPING = 'command:\n  - scripts/up.sh\nstop:\n  - scripts/down.sh\n';
let otherCr: string;

async function worktreeWith(deployYaml: string | null): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'preview-lease-delete-'));
  if (deployYaml !== null) {
    await mkdir(path.join(root, '_rogo'), { recursive: true });
    await writeFile(path.join(root, '_rogo', 'deploy.yaml'), deployYaml, 'utf8');
  }
  return root;
}

describe('preview leases', () => {
  let harness: TestHarness;
  let leases: IPreviewLeaseStore;
  let deployer: FakePreviewDeployer;
  beforeEach(async () => {
    harness = buildTestApp();
    installProjectedInputUpdates(harness.store);
    otherCr = (
      await seedChangeRequest(harness, { title: 'Waiting preview', status: 'final_review' })
    ).id;
    setProjectedControlFixture(harness.store, otherCr, {
      status: 'final_review',
      stepIndex: 10,
      activityType: 'preview_deploy',
      park: { kind: 'preview_wait' },
    });
    leases = getPreviewLeaseStore();
    deployer = new FakePreviewDeployer();
    registerPreviewDeployer(deployer);
  });
  afterEach(() => {
    resetPreviewDeployer();
    resetAllPorts();
  });

  // A started CR (a worktree in the fake git) whose row records `worktree` —
  // a real directory, so the repo's `deploy.yaml` can be read from it.
  async function startedCr(deployYaml: string | null): Promise<string> {
    const created = await request(harness.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Preview me',
      requirements: 'r',
      start: true,
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const row = harness.store.changeRequests.get(id);
    if (row === undefined) throw new Error('no row');
    harness.store.changeRequests.set(id, { ...row, worktreePath: await worktreeWith(deployYaml) });
    return id;
  }

  // The CR holds the one lease; otherCr waits for it.
  async function holdWithWaiter(crId: string): Promise<void> {
    await leases.tryAcquire({
      changeRequestId: crId,
      repositoryId: TEST_IDS.repositoryId,
      workflowId: `wf-${crId}`,
      max: 1,
    });
    await leases.tryAcquire({
      changeRequestId: otherCr,
      repositoryId: TEST_IDS.repositoryId,
      workflowId: `cr-${otherCr}`,
      max: 1,
    });
  }

  const freedSignals = () => projectedInputsOf(harness.store, 'preview_available');

  describe('DELETE /api/change-requests/:id', () => {
    it('runs the repo’s stop before the worktree goes, then releases the lease and wakes the waiters', async () => {
      const id = await startedCr(STOPPING);
      await holdWithWaiter(id);
      const worktreesAtStop: number[] = [];
      deployer.stopResult = (opts) => {
        worktreesAtStop.push(harness.store.worktrees.size);
        return { command: opts.command.join(' '), exitCode: 0, outputTail: '' };
      };

      const res = await request(harness.app).delete(`/api/change-requests/${id}`).set(auth);

      expect(res.status).toBe(204);
      expect(deployer.stops).toHaveLength(1);
      expect(deployer.stops[0]?.opts.command).toEqual(['scripts/down.sh']);
      expect(worktreesAtStop).toEqual([1]);
      expect(harness.store.worktrees.size).toBe(0);
      expect(harness.store.changeRequests.has(id)).toBe(false);
      expect(await leases.find(id)).toBeNull();
      expect(freedSignals()).toEqual([
        expect.objectContaining({ workflowId: `cr-${otherCr}`, update: 'crInput' }),
      ]);
    });

    it('a stop that fails still deletes the CR, and its lease goes with the row', async () => {
      const id = await startedCr(STOPPING);
      await holdWithWaiter(id);
      deployer.stopResult = () => {
        throw new Error('docker gone');
      };

      const res = await request(harness.app).delete(`/api/change-requests/${id}`).set(auth);

      expect(res.status).toBe(204);
      expect(harness.store.changeRequests.has(id)).toBe(false);
      expect(await leases.find(id)).toBeNull();
      expect(freedSignals().map((s) => s.workflowId)).toEqual([`cr-${otherCr}`]);
    });

    it('a repo with no deploy.yaml runs no stop', async () => {
      const id = await startedCr(null);

      const res = await request(harness.app).delete(`/api/change-requests/${id}`).set(auth);

      expect(res.status).toBe(204);
      expect(deployer.stops).toEqual([]);
      expect(harness.store.worktrees.size).toBe(0);
    });
  });

  describe('DELETE /api/preview-leases/:changeRequestId', () => {
    it('releases a held lease and signals every waiter', async () => {
      const id = await startedCr(null);
      await holdWithWaiter(id);

      const res = await request(harness.app).delete(`/api/preview-leases/${id}`).set(auth);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        data: { released: true, state: 'held', signalled: [`cr-${otherCr}`] },
      });
      expect(await leases.find(id)).toBeNull();
      expect((await leases.find(otherCr))?.state).toBe('waiting');
      expect(freedSignals()).toEqual([
        expect.objectContaining({ workflowId: `cr-${otherCr}`, update: 'crInput' }),
      ]);
    });

    it('releases a waiting lease too', async () => {
      const id = await startedCr(null);
      await holdWithWaiter(id);

      const res = await request(harness.app).delete(`/api/preview-leases/${otherCr}`).set(auth);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ released: true, state: 'waiting', signalled: [] });
      expect(await leases.find(otherCr)).toBeNull();
      expect((await leases.find(id))?.state).toBe('held');
    });

    it('404 when the CR holds no lease', async () => {
      const res = await request(harness.app).delete(`/api/preview-leases/${otherCr}`).set(auth);

      expect(res.status).toBe(404);
      expect(freedSignals()).toEqual([]);
    });

    it('400 on an id that is not a uuid', async () => {
      const res = await request(harness.app).delete('/api/preview-leases/not-a-uuid').set(auth);

      expect(res.status).toBe(400);
    });
  });
});
