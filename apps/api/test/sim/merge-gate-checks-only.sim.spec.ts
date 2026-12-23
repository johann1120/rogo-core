import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState, FailedEntryRecord } from '@rogo/api-schemas';
import { ApplicationFailure } from '@temporalio/common';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  completionBindingOf,
  verificationCompletion,
} from '../../src/change-requests/core/doer-reviewer/completion-facts.js';
import {
  completionFailedEntries,
  completionReviewReasons,
} from '../../src/change-requests/core/doer-reviewer/completion-review-reasons.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { interpretVerification } from '../../src/change-requests/core/domain/verification-policy.js';
import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import type {
  VerificationCheck,
  VerificationEvidence,
} from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { resumeSignal } from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { untilWaiting } from './_parked.js';
import { bundleV9WorkflowCode, createV9Worker, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

const DEVELOPER = 'developer';
const CHECK = 'local_verification';
const NEXT = 'preview_deploy';
const TEST = 'src/SimulatorScreen.test.tsx > simulator > shows the screen';
const PLAN_WORK = ['src/Kiosk.tsx', 'src/Kiosk.test.tsx'];
const BASE = 'd734e29'.padEnd(40, '0');
const CHECK_ALLOWANCE = 2;
const red: VerificationCheck = {
  name: 'check',
  command: 'npm run check',
  ok: false,
  exitCode: 1,
  outputTail: ` FAIL  ${TEST}`,
  failingTests: [TEST],
};

function entriesOf(evidence: VerificationEvidence): FailedEntryRecord[] {
  const check: VerificationCheck = { ...red, evidence };
  const result = { packageManager: 'npm', inputFingerprint: 'fingerprint-1', checks: [check] };
  const assessment = verificationCompletion({
    transition: 'approve_aggregate',
    targetAttempt: 'verify-1',
    level: 'developer',
    recordId: 'verify-1',
    requireBinding: true,
    result,
    interpretation: interpretVerification(result),
    permittedWork: PLAN_WORK,
    binding: completionBindingOf({
      generation: 0,
      conditionSetRevision: 'completion-v1',
      deliveries: [{ level: 'developer', recordId: 'dev-1' }],
      deliveryDigests: [{ recordId: 'dev-1', digest: 'exact-payload' }],
      verificationFingerprint: 'fingerprint-1',
    }),
  });
  return completionFailedEntries(CHECK, completionReviewReasons([assessment]));
}

const theChanges = (): FailedEntryRecord[] =>
  entriesOf({ repeat: red, base: { state: 'passed', baseSha: BASE, source: 'run' } });
const evidenceMissing = (): FailedEntryRecord[] =>
  entriesOf({ repeat: red, base: { state: 'unavailable', reason: 'the base checkout is gone' } });

function input(id: string): CrWorkflowInput {
  const steps: WorkflowStepRow[] = [
    {
      id: DEVELOPER,
      stepIndex: 0,
      kind: 'activity',
      activityType: DEVELOPER,
      nextStepIndex: null,
      config: {},
    },
    {
      id: 'gate',
      stepIndex: 1,
      kind: 'gate_cycle',
      activityType: null,
      nextStepIndex: null,
      config: {
        producerActivityType: DEVELOPER,
        validatorActivityTypes: [CHECK],
        validatorRoles: fixtureValidatorRoles([CHECK]),
        maxCycles: 4,
        maxCheckFailures: CHECK_ALLOWANCE,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
        onExhausted: 'block',
      },
    },
    {
      id: NEXT,
      stepIndex: 2,
      kind: 'activity',
      activityType: NEXT,
      nextStepIndex: null,
      config: {},
    },
  ];
  const definition = {
    id,
    name: id,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    kind: 'cr' as const,
    steps,
  };
  return {
    changeRequestId: id,
    correlationId: `corr-${id}`,
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: id,
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'project',
      projectName: 'project',
      productId: 'product',
      productName: 'product',
      customerId: 'customer',
      customerName: 'customer',
      clientId: 'client',
      clientName: 'client',
    },
  };
}

type Answer = 'approved' | 'the_changes' | 'evidence_missing' | 'conflict';

function resultOf(answer: Exclude<Answer, 'conflict'>) {
  if (answer === 'approved')
    return {
      activityRecordId: 'preallocated',
      result: { status: 'success', outputData: { decision: 'approved' }, artifacts: [] },
    };
  return {
    activityRecordId: 'preallocated',
    result: {
      status: 'success',
      outputData: {
        shape: 'system_result',
        summary: 'verification failed',
        decision: 'rejected',
        comments: `$ npm run check (exit 1)\n FAIL  ${TEST}`,
        failedList: answer === 'the_changes' ? theChanges() : evidenceMissing(),
      },
      artifacts: [],
    },
  };
}

interface World {
  handle: Handle;
  calls: string[];
  failedLists: Map<string, FailedEntryRecord[] | undefined>;
}

async function nextStop(w: World, after: string | null): Promise<CrProgressState> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const live = await w.handle.query<{ state: CrProgressState; read?: boolean }>('getState');
    const { state } = live;
    if (live.read !== false && state.lifecycle.kind === 'terminal') return state;
    if (live.read !== false && state.park !== null && state.park.id !== after) {
      await untilWaiting(w.handle);
      const settled = (await w.handle.query<{ state: CrProgressState }>('getState')).state;
      if (settled.park !== null && settled.park.id !== after) return settled;
    }
    if (Date.now() > deadline) throw new Error('the merge gate neither parked nor finished');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('a merge gate that runs the checks alone (sim)', () => {
  let env: TestWorkflowEnvironment;
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    env = await TestWorkflowEnvironment.createLocal();
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);
  afterAll(async () => {
    await env.teardown();
  });

  async function gate(
    id: string,
    script: readonly Answer[],
    then: (w: World) => Promise<void>,
  ): Promise<void> {
    const calls: string[] = [];
    const failedLists = new Map<string, FailedEntryRecord[] | undefined>();
    let asked = 0;
    const worker = await createV9Worker({
      connection: env.nativeConnection,
      taskQueue: id,
      workflowBundle: bundle,
      activities: {
        projectCrStateFn: () => Promise.resolve(),
        executeActivityFn: (call: ExecuteActivityFnInput) => {
          const key = `${call.activityType}:${String(call.cycle ?? 1)}`;
          calls.push(key);
          failedLists.set(key, structuredClone(call.failedList));
          if (call.activityType !== CHECK) return Promise.resolve(resultOf('approved'));
          const answer = script.at(asked) ?? 'approved';
          asked += 1;
          if (answer === 'conflict')
            throw ApplicationFailure.nonRetryable(
              'origin/develop does not merge into this change request: src/Kiosk.tsx',
              'BaseConflictError',
            );
          return Promise.resolve(resultOf(answer));
        },
        acquirePreviewLeaseFn: () => Promise.resolve({ kind: 'taken' }),
        publishEventFn: () => Promise.resolve(),
        resolvePanelsFn: () => Promise.resolve({}),
        cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
        cleanupCrWorktreeFn: () => Promise.resolve(),
      },
    });
    await worker.runUntil(async () => {
      const handle = await env.client.workflow.start(crWorkflow, {
        taskQueue: id,
        workflowId: `cr-${id}`,
        args: [input(id)],
      });
      const w: World = { handle, calls, failedLists };
      try {
        await then(w);
      } finally {
        const { status } = await w.handle.describe();
        if (status.name === 'RUNNING') await w.handle.terminate('spec finished');
      }
    });
  }

  it('the check approves: the gate passes, no reviewer runs and the next step follows', async () => {
    await gate('checks-only-green', [], async (w) => {
      expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
      expect(w.calls).toEqual([`${DEVELOPER}:1`, `${CHECK}:1`, `${NEXT}:1`]);
      const dir = process.env['ROGO_MERGE_GATE_CAPTURE_DIR'];
      if (dir !== undefined) {
        const history = await w.handle.fetchHistory();
        await Worker.runReplayHistory({ workflowBundle: bundle }, history, w.handle.workflowId);
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Explicit runner destination for replay-verified corpus.
        await mkdir(dir, { recursive: true });
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed name under explicit corpus destination.
        await writeFile(
          path.join(dir, 'merge-gate-checks-only.json'),
          encodeHistoryFixture(history, { workflowId: w.handle.workflowId }).text,
          'utf8',
        );
      }
    });
  }, 60_000);

  it('a check red on the change goes to the developer, runs again and passes the gate', async () => {
    await gate('checks-only-repair', ['the_changes'], async (w) => {
      expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
      expect(w.calls).toEqual([
        `${DEVELOPER}:1`,
        `${CHECK}:1`,
        `${DEVELOPER}:2`,
        `${CHECK}:2`,
        `${NEXT}:1`,
      ]);
      expect(w.failedLists.get(`${DEVELOPER}:2`)).toMatchObject([
        { source: 'verifier', files: PLAN_WORK },
      ]);
    });
  }, 60_000);

  it('a check that keeps failing ends the gate on the check allowance, not on review rounds', async () => {
    await gate(
      'checks-only-allowance',
      ['the_changes', 'the_changes', 'the_changes'],
      async (w) => {
        const state = await nextStop(w, null);
        expect(state.lifecycle.kind).not.toBe('terminal');
        expect(w.calls.filter((call) => call.startsWith(CHECK))).toHaveLength(CHECK_ALLOWANCE);
        expect(w.calls).not.toContain(`${NEXT}:1`);
        expect(state.park).toMatchObject({
          kind: 'exhausted',
          cause: { kind: 'validation', code: 'checks_exhausted' },
        });
        expect(state.park?.allowedInputs).toEqual(['grant_rounds', 'redo']);
      },
    );
  }, 60_000);

  it('a target that does not merge parks the gate as a merge conflict, with no turn for the developer', async () => {
    await gate('checks-only-conflict', ['conflict'], async (w) => {
      const state = await nextStop(w, null);
      expect(state.park).toMatchObject({ kind: 'error', cause: { code: 'base_conflict' } });
      expect(state.park?.allowedInputs).toEqual(expect.arrayContaining(['resume', 'redo']));
      expect(w.calls).toEqual([`${DEVELOPER}:1`, `${CHECK}:1`]);
    });
  }, 60_000);

  it('a park and a Resume ask the check again', async () => {
    await gate('checks-only-resume', ['evidence_missing'], async (w) => {
      const first = await nextStop(w, null);
      expect(first.park?.allowedInputs).toContain('resume');
      expect(w.calls).toEqual([`${DEVELOPER}:1`, `${CHECK}:1`]);
      expect((await signalV9(w.handle, resumeSignal)).accepted).toBe(true);
      await nextStop(w, first.park?.id ?? null);
      expect(w.calls).toEqual([`${DEVELOPER}:1`, `${CHECK}:1`, `${CHECK}:1`, `${NEXT}:1`]);
      expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
    });
  }, 60_000);
});
