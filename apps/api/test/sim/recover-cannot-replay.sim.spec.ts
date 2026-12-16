import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// `recover_cr` on a REAL `cannot_replay` (_plans/change-request-agent-interface.md 4.4, 4.10): a
// local Temporal dev server (@temporalio/testing), a run under `cr-<id>` whose every workflow task
// fails (`_workflows/cannot-replay.ts`), so its pending workflow task's attempt climbs past 1 —
// exactly what the in-flight view's `cannotReplay` rule reads. The real `TemporalWorkflowEngine`
// answers `health`, `describeRun` and `terminate`; the real `CoreCrRecovery` decides, over the
// harness's in-memory change request. Cancel: the named run TERMINATED in Temporal and the change
// request cancelled. Restart: the named run terminated and a new run started under the same id as
// generation 1, naming the run it replaced. A request naming another run is STALE and terminates
// nothing.

import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { TestWorkflowEnvironment } from '@temporalio/testing';
import { bundleWorkflowCode, Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { workflowIdFor } from '../../src/change-requests/core/domain/workflow-id.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrRecovery } from '../../src/change-requests/core/ports/CrRecovery.port.js';
import { getWorkflowDefinitionService } from '../../src/change-requests/core/ports/WorkflowDefinitionService.port.js';
import { person } from '../../src/shared/core/domain/actor.js';
import { worktreeKey } from '../../src/shared/core/ports/__fakes__/store.js';
import {
  getWorkflowEngine,
  registerWorkflowEngine,
} from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { TemporalWorkflowEngine } from '../../src/shared/infrastructure/temporal/TemporalWorkflowEngine.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  type TestHarness,
} from '../integration/_setup.js';

const WORKFLOWS_PATH = fileURLToPath(new URL('_workflows/cannot-replay.ts', import.meta.url));
// The stranded run's queue, with a worker whose every task fails.
const STUCK_QUEUE = 'recover-sim-stuck';
// The engine's queue, where a restart starts the next generation; no worker polls it here.
const CR_QUEUE = 'recover-sim-cr';
const OPERATOR = person('auth0|operator');

// The definition a started change request froze, as `startChangeRequest` records it.
async function recordDefinition(crId: string): Promise<void> {
  const definitions = getWorkflowDefinitionService();
  const snapshot = {
    cr: await definitions.resolveDefault('cr'),
    phase: await definitions.resolveDefault('phase'),
  };
  await getChangeRequestService().recordDefinition(crId, {
    ...snapshot,
    hash: hashDefinitions(snapshot),
  });
}

// The approved act's context.
function audit(executionId: string) {
  return {
    tool: 'recover_cr',
    decision: 'approval' as const,
    reason: 'Its workflow cannot replay.',
    requestedBy: 'system:ops-bot',
    approvedBy: 'auth0|operator',
    requestId: randomUUID(),
    executionId,
  };
}

describe('recover_cr on a real cannot_replay (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  let env: TestWorkflowEnvironment;
  let h: TestHarness;

  beforeAll(async () => {
    bundle = await bundleWorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  beforeEach(async () => {
    env = await TestWorkflowEnvironment.createLocal();
    h = buildTestApp();
    registerWorkflowEngine(
      new TemporalWorkflowEngine(
        // @temporalio/testing carries its own copy of the client: the same Connection at runtime.
        env.connection as unknown as ConstructorParameters<typeof TemporalWorkflowEngine>[0],
        { namespace: 'default', taskQueue: CR_QUEUE },
      ),
    );
  });

  afterEach(async () => {
    resetAllPorts();
    await env.teardown();
  });

  // A running change request whose workflow cannot replay: its run, once Temporal says its
  // workflow task failed past the first attempt.
  async function strandedRun(crId: string): Promise<string> {
    const workflowId = workflowIdFor(crId);
    const handle = await env.client.workflow.start('cannotReplayWorkflow', {
      workflowId,
      taskQueue: STUCK_QUEUE,
      args: [],
    });
    for (let i = 0; i < 300; i++) {
      const health = await getWorkflowEngine().health(workflowId);
      if (health.stuck && health.attempt > 1) return handle.firstExecutionRunId;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('the workflow task never failed past its first attempt');
  }

  async function runningCr(): Promise<string> {
    const crs = getChangeRequestService();
    const created = await seedChangeRequest(h, { title: 'Cannot replay' });
    await crs.cutBranch(created.id);
    // A worktree with a commit on it: what a started change request has (a restart resets it).
    const worktree = h.store.worktrees.get(worktreeKey(created.repositoryId, created.id));
    if (worktree === undefined) throw new Error('missing worktree fixture');
    worktree.headSha = 'c'.repeat(40);
    await setCrFixtureStatus(h.store, created.id, 'design');
    return created.id;
  }

  async function withStuckWorker(fn: () => Promise<void>): Promise<void> {
    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: STUCK_QUEUE,
      workflowBundle: bundle,
    });
    await worker.runUntil(fn);
  }

  it('cancel: the check sees it; the named run is terminated in Temporal and the CR cancelled', async () => {
    const crId = await runningCr();
    await withStuckWorker(async () => {
      const runId = await strandedRun(crId);
      const recovery = getCrRecovery();
      expect(await recovery.check(crId)).toEqual({
        changeRequestId: crId,
        cause: 'cannot_replay',
        runId,
        prerequisites: { ok: true, reasons: [] },
      });

      const executionId = randomUUID();
      const outcome = await recovery.recover(crId, {
        cause: 'cannot_replay',
        action: 'cancel',
        expectedRunId: runId,
        by: OPERATOR,
        audit: audit(executionId),
      });
      expect(outcome, JSON.stringify(outcome)).toMatchObject({
        status: 'done',
        kind: 'terminate_and_cancel',
        runId,
        effects: { terminated: true, cancelled: true },
      });
      expect(await getWorkflowEngine().describeRun(workflowIdFor(crId))).toMatchObject({
        runId,
        status: 'terminated',
      });
      expect((await getChangeRequestService().findById(crId))?.status).toBe('cancelled');
      await expect(
        recovery.effectOf(crId, { cause: 'cannot_replay', expectedRunId: runId, executionId }),
      ).resolves.toBe('done');

      // A repeat finds its outcome; nothing is terminated again.
      await expect(
        recovery.recover(crId, {
          cause: 'cannot_replay',
          action: 'cancel',
          expectedRunId: runId,
          by: OPERATOR,
          audit: audit(executionId),
        }),
      ).resolves.toMatchObject({ status: 'reused', effects: { terminated: false } });
    });
  });

  it('restart: the named run terminated and generation 1 started under the same id', async () => {
    const crId = await runningCr();
    await recordDefinition(crId);
    await withStuckWorker(async () => {
      const runId = await strandedRun(crId);
      const outcome = await getCrRecovery().recover(crId, {
        cause: 'cannot_replay',
        action: 'restart',
        expectedRunId: runId,
        by: OPERATOR,
        audit: audit(randomUUID()),
      });
      expect(outcome, JSON.stringify(outcome)).toMatchObject({
        status: 'done',
        kind: 'terminate_and_restart',
        runId,
        effects: { terminated: true, restarted: { generation: 1 } },
      });
      const now = await getWorkflowEngine().describeRun(workflowIdFor(crId));
      expect(now).toMatchObject({ status: 'running', generation: 1, restartOf: runId });
      expect(now?.runId).not.toBe(runId);
      // The old run, by its id: terminated.
      const old = await env.client.workflow.getHandle(workflowIdFor(crId), runId).describe();
      expect(old.status.name).toBe('TERMINATED');
    });
  });

  it('a request naming another run is STALE and terminates nothing', async () => {
    const crId = await runningCr();
    await withStuckWorker(async () => {
      const runId = await strandedRun(crId);
      const outcome = await getCrRecovery().recover(crId, {
        cause: 'cannot_replay',
        action: 'cancel',
        expectedRunId: 'some-earlier-run',
        by: OPERATOR,
      });
      expect(outcome).toMatchObject({ status: 'refused', code: 'STALE', runId });
      expect(await getWorkflowEngine().describeRun(workflowIdFor(crId))).toMatchObject({
        runId,
        status: 'running',
      });
      expect((await getChangeRequestService().findById(crId))?.status).toBe('design');
    });
  });
});
