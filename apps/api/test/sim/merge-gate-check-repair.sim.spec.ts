import { fileURLToPath } from 'node:url';
import type { CrProgressState, FailedEntryRecord } from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import type { WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { beforeAll, describe, expect, it } from 'vitest';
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
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { bundleV9WorkflowCode, createV9Worker } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

const TEST = 'src/SimulatorScreen.test.tsx > simulator > shows the screen';
const PLAN_WORK = ['src/Kiosk.tsx', 'src/Kiosk.test.tsx'];
const BASE = 'd734e29'.padEnd(40, '0');
const again = {
  name: 'check',
  command: 'npm run check',
  ok: false,
  exitCode: 1,
  outputTail: ` FAIL  ${TEST}`,
  failingTests: [TEST],
};

function mergeGateEntries(evidence: VerificationEvidence): FailedEntryRecord[] {
  const check: VerificationCheck = { ...again, evidence };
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
  return completionFailedEntries('local_verification', completionReviewReasons([assessment]));
}

function input(id: string): CrWorkflowInput {
  const steps: WorkflowStepRow[] = [
    {
      id: 'producer',
      stepIndex: 0,
      kind: 'activity',
      activityType: 'producer',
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
        producerActivityType: 'producer',
        validatorActivityTypes: ['local_verification'],
        validatorRoles: fixtureValidatorRoles(['local_verification']),
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
        onExhausted: 'block',
      },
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

function approved() {
  return {
    activityRecordId: 'preallocated',
    result: { status: 'success', outputData: { decision: 'approved' }, artifacts: [] },
  };
}

function rejected(failedList: FailedEntryRecord[]) {
  return {
    activityRecordId: 'preallocated',
    result: {
      status: 'success',
      outputData: {
        shape: 'system_result',
        summary: 'verification failed',
        decision: 'rejected',
        comments: `$ npm run check (exit 1)\n FAIL  ${TEST}`,
        failedList,
      },
      artifacts: [],
    },
  };
}

async function parked(handle: Handle, states: CrProgressState[]): Promise<CrProgressState> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const live = await handle.query<{ state: CrProgressState; read?: boolean }>('getState');
    if (live.read !== false && live.state.park !== null && states.at(-1)?.seq === live.state.seq)
      return live.state;
    if (Date.now() > deadline) throw new Error('the merge gate did not park');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('a failed check at the merge gate (sim)', () => {
  let bundle: WorkflowBundleWithSourceMap;
  beforeAll(async () => {
    bundle = await bundleV9WorkflowCode({ workflowsPath: WORKFLOWS_PATH });
  }, 120_000);

  async function runGate(
    id: string,
    entries: FailedEntryRecord[],
    then: (
      handle: Handle,
      calls: ExecuteActivityFnInput[],
      states: CrProgressState[],
    ) => Promise<void>,
  ): Promise<void> {
    const env = await TestWorkflowEnvironment.createLocal();
    const states: CrProgressState[] = [];
    const calls: ExecuteActivityFnInput[] = [];
    try {
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: id,
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            states.push(structuredClone(state));
          },
          executeActivityFn: (call: ExecuteActivityFnInput) => {
            calls.push(structuredClone(call));
            return Promise.resolve(
              call.activityType === 'local_verification' && (call.cycle ?? 1) === 1
                ? rejected(entries)
                : approved(),
            );
          },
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
        await then(handle, calls, states);
      });
    } finally {
      await env.teardown();
    }
  }

  it('a check that failed twice and passes on the base reaches the developer’s next turn with the plan’s work as its scope', async () => {
    const entries = mergeGateEntries({
      repeat: again,
      base: { state: 'passed', baseSha: BASE, source: 'run' },
    });
    expect(entries).toMatchObject([
      { completion: { action: { owner: { capability: 'repair_here' } } } },
    ]);
    await runGate('merge-gate-repair', entries, async (handle, calls) => {
      expect(await handle.result()).toMatchObject({ finalStatus: 'completed' });
      expect(calls.map((call) => `${call.activityType}:${String(call.cycle ?? 1)}`)).toEqual([
        'producer:1',
        'local_verification:1',
        'producer:2',
        'local_verification:2',
      ]);
      const turn = calls.find((call) => call.activityType === 'producer' && call.cycle === 2);
      expect(turn?.failedList).toMatchObject([
        {
          source: 'verifier',
          files: PLAN_WORK,
          completion: { action: { owner: { capability: 'repair_here' } } },
        },
      ]);
      expect(turn?.failedList?.[0]?.output).toContain('verification.change_failed');
    });
  }, 60_000);

  it('a check the base fails too parks before the developer gets another turn', async () => {
    const entries = mergeGateEntries({
      repeat: again,
      base: { state: 'red', baseSha: BASE, source: 'run', failingTests: [TEST] },
    });
    await runGate('merge-gate-red-base', entries, async (handle, calls, states) => {
      const state = await parked(handle, states);
      expect(state.park?.allowedInputs).toContain('resume');
      expect(calls.map((call) => `${call.activityType}:${String(call.cycle ?? 1)}`)).toEqual([
        'producer:1',
        'local_verification:1',
      ]);
      await handle.terminate('spec finished');
    });
  }, 60_000);
});
