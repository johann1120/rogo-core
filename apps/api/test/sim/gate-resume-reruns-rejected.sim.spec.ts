import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CrProgressState, FailedEntryRecord } from '@rogo/api-schemas';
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
import type { VerificationCheck } from '../../src/change-requests/core/ports/VerificationRunner.port.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { resumeSignal } from '../../src/change-requests/infrastructure/temporal/workflows/signals-queries.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { decide, ticketFor, untilTicket } from './_human.js';
import { untilWaiting } from './_parked.js';
import { bundleV9WorkflowCode, createV9Worker, seedV9Progress, signalV9 } from './_v9.js';

const WORKFLOWS_PATH = fileURLToPath(
  new URL('../../src/change-requests/infrastructure/temporal/workflows/index.ts', import.meta.url),
);
type Handle = Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>;

const PRODUCER = 'producer';
const CHECK = 'local_verification';
const OTHER = 'remote_ci';
const REVIEWER = 'cr_reviewer';
const TEST = 'src/SimulatorScreen.test.tsx > simulator > shows the screen';
const red: VerificationCheck = {
  name: 'check',
  command: 'npm run check',
  ok: false,
  exitCode: 1,
  outputTail: ` FAIL  ${TEST}`,
  failingTests: [TEST],
};

function evidenceMissing(): FailedEntryRecord[] {
  const check: VerificationCheck = {
    ...red,
    evidence: { repeat: red, base: { state: 'unavailable', reason: 'the base checkout is gone' } },
  };
  const result = { packageManager: 'npm', inputFingerprint: 'fingerprint-1', checks: [check] };
  const assessment = verificationCompletion({
    transition: 'approve_aggregate',
    targetAttempt: 'verify-1',
    level: 'developer',
    recordId: 'verify-1',
    requireBinding: true,
    result,
    interpretation: interpretVerification(result),
    permittedWork: ['src/Kiosk.tsx'],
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

type Validators = readonly [string, ...string[]];

function input(id: string, validators: Validators): CrWorkflowInput {
  const steps: WorkflowStepRow[] = [
    {
      id: PRODUCER,
      stepIndex: 0,
      kind: 'activity',
      activityType: PRODUCER,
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
        producerActivityType: PRODUCER,
        validatorActivityTypes: [...validators],
        validatorRoles: fixtureValidatorRoles(validators),
        maxCycles: 5,
        maxCheckFailures: 5,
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

type Answer = 'approved' | 'rejected' | 'evidence_missing' | 'crashed' | 'person';

function resultOf(answer: Exclude<Answer, 'person'>) {
  if (answer === 'crashed')
    return {
      activityRecordId: 'preallocated',
      result: {
        status: 'failed',
        outputData: null,
        artifacts: [],
        errorMessage: 'the reviewer’s session ended without a verdict',
      },
    };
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
        ...(answer === 'evidence_missing' ? { failedList: evidenceMissing() } : {}),
      },
      artifacts: [],
    },
  };
}

interface World {
  handle: Handle;
  input: CrWorkflowInput;
  calls: string[];
  states: CrProgressState[];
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
    if (Date.now() > deadline) throw new Error('the gate neither parked nor finished');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function resume(w: World): Promise<void> {
  expect((await signalV9(w.handle, resumeSignal)).accepted).toBe(true);
}

describe('Resume on a parked gate asks its checks again (sim)', () => {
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
    validators: Validators,
    script: Partial<Record<string, readonly Answer[]>>,
    then: (w: World) => Promise<void>,
  ): Promise<void> {
    const states: CrProgressState[] = [];
    const calls: string[] = [];
    const asked = new Map<string, number>();
    const worker = await createV9Worker({
      connection: env.nativeConnection,
      taskQueue: id,
      workflowBundle: bundle,
      activities: {
        projectCrStateFn: ({ state }: { state: CrProgressState }) => {
          states.push(structuredClone(state));
        },
        executeActivityFn: (call: ExecuteActivityFnInput) => {
          const nth = asked.get(call.activityType) ?? 0;
          asked.set(call.activityType, nth + 1);
          calls.push(`${call.activityType}:${String(call.cycle ?? 1)}`);
          const answer =
            new Map(Object.entries(script)).get(call.activityType)?.at(nth) ?? 'approved';
          return Promise.resolve(answer === 'person' ? ticketFor(call) : resultOf(answer));
        },
        publishEventFn: () => Promise.resolve(),
        resolvePanelsFn: () => Promise.resolve({}),
        cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
        cleanupCrWorktreeFn: () => Promise.resolve(),
      },
    });
    await worker.runUntil(async () => {
      const args = input(id, validators);
      const handle = await env.client.workflow.start(crWorkflow, {
        taskQueue: id,
        workflowId: `cr-${id}`,
        args: [args],
      });
      const w: World = { handle, input: args, calls, states };
      try {
        await then(w);
      } finally {
        const { status } = await w.handle.describe();
        if (status.name === 'RUNNING') await w.handle.terminate('spec finished');
      }
    });
  }

  it('entries of a check whose evidence is missing park the gate for a person', () => {
    expect(evidenceMissing()).toMatchObject([
      { completion: { action: { owner: { capability: 'environment_recovery' } } } },
    ]);
  });

  it('a rejected check is asked again, and the reviewer runs once it approves', async () => {
    await gate('resume-reasks', [CHECK, REVIEWER], { [CHECK]: ['evidence_missing'] }, async (w) => {
      const first = await nextStop(w, null);
      expect(first.park?.allowedInputs).toContain('resume');
      expect(w.calls).toEqual([`${PRODUCER}:1`, `${CHECK}:1`]);
      await resume(w);
      const after = await nextStop(w, first.park?.id ?? null);
      expect(w.calls).toEqual([`${PRODUCER}:1`, `${CHECK}:1`, `${CHECK}:1`, `${REVIEWER}:1`]);
      expect(after.lifecycle.kind).toBe('terminal');
      expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
    });
  }, 60_000);

  it('a check that approved beside the rejected one is asked again too', async () => {
    await gate(
      'resume-reasks-both',
      [OTHER, CHECK, REVIEWER],
      { [CHECK]: ['evidence_missing'] },
      async (w) => {
        const first = await nextStop(w, null);
        expect(new Set(w.calls)).toEqual(new Set([`${PRODUCER}:1`, `${OTHER}:1`, `${CHECK}:1`]));
        expect(w.calls).toHaveLength(3);
        await resume(w);
        await nextStop(w, first.park?.id ?? null);
        expect(new Set(w.calls.slice(3, 5))).toEqual(new Set([`${OTHER}:1`, `${CHECK}:1`]));
        expect(w.calls.slice(5)).toEqual([`${REVIEWER}:1`]);
        expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
  }, 60_000);

  it('a check rejected again parks again, and the next Resume asks it again', async () => {
    await gate(
      'resume-reparks',
      [CHECK, REVIEWER],
      { [CHECK]: ['evidence_missing', 'evidence_missing'] },
      async (w) => {
        const first = await nextStop(w, null);
        await resume(w);
        const second = await nextStop(w, first.park?.id ?? null);
        expect(second.park?.id).not.toBe(first.park?.id);
        expect(second.park?.allowedInputs).toContain('resume');
        const dir = process.env['ROGO_GATE_RESUME_CAPTURE_DIR'];
        if (dir !== undefined) {
          const history = await w.handle.fetchHistory();
          await Worker.runReplayHistory({ workflowBundle: bundle }, history, w.handle.workflowId);
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Explicit runner destination for replay-verified corpus.
          await mkdir(dir, { recursive: true });
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed name under explicit corpus destination.
          await writeFile(
            path.join(dir, 'gate-resume-reasks-checks.json'),
            encodeHistoryFixture(history, { workflowId: w.handle.workflowId }).text,
            'utf8',
          );
        }
        expect(w.calls).toEqual([`${PRODUCER}:1`, `${CHECK}:1`, `${CHECK}:1`]);
        await resume(w);
        await nextStop(w, second.park?.id ?? null);
        expect(w.calls).toEqual([
          `${PRODUCER}:1`,
          `${CHECK}:1`,
          `${CHECK}:1`,
          `${CHECK}:1`,
          `${REVIEWER}:1`,
        ]);
        expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
  }, 60_000);

  it('a park another run saved needs one Resume to ask its check again', async () => {
    await gate(
      'resume-saved-park',
      [CHECK, REVIEWER],
      { [CHECK]: ['evidence_missing'] },
      async (w) => {
        const saved = await nextStop(w, null);
        expect(saved.gates['cr/gate']?.decisions).toMatchObject({
          [CHECK]: { verdict: 'rejected' },
        });
        await w.handle.terminate('the run that saved the park is gone');
        seedV9Progress(env.nativeConnection, saved);
        w.handle = await env.client.workflow.start(crWorkflow, {
          taskQueue: 'resume-saved-park',
          workflowId: w.handle.workflowId,
          args: [{ ...w.input, continues: true }],
        });
        await untilWaiting(w.handle);
        expect(w.calls).toEqual([`${PRODUCER}:1`, `${CHECK}:1`]);
        await resume(w);
        await nextStop(w, saved.park?.id ?? null);
        expect(w.calls).toEqual([`${PRODUCER}:1`, `${CHECK}:1`, `${CHECK}:1`, `${REVIEWER}:1`]);
        expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
  }, 60_000);

  it('a resumed round another run carries on keeps its checks decided', async () => {
    await gate(
      'resume-carried',
      [CHECK, REVIEWER],
      { [CHECK]: ['evidence_missing'], [REVIEWER]: ['person', 'person', 'person'] },
      async (w) => {
        const carriedOn = async (saved: CrProgressState): Promise<void> => {
          await w.handle.terminate('another run carries the change request on');
          seedV9Progress(env.nativeConnection, saved);
          w.handle = await env.client.workflow.start(crWorkflow, {
            taskQueue: 'resume-carried',
            workflowId: w.handle.workflowId,
            args: [{ ...w.input, continues: true }],
          });
          await untilWaiting(w.handle);
        };
        const checks = () => w.calls.filter((call) => call.startsWith(CHECK)).length;
        const parked = await nextStop(w, null);
        expect(parked.park?.kind).not.toBe('verdict_wait');
        await carriedOn(parked);
        await resume(w);
        const waiting = await untilTicket(w.handle, REVIEWER);
        expect(checks()).toBe(2);
        await carriedOn(waiting.state);
        await untilTicket(w.handle, REVIEWER);
        expect(checks()).toBe(2);
        await decide(w.handle, REVIEWER, 'approved');
        expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
        expect(checks()).toBe(2);
      },
    );
  }, 60_000);

  it('a tree changed during a park is checked before it is reviewed', async () => {
    await gate(
      'resume-checks-tree',
      [CHECK, REVIEWER],
      { [CHECK]: ['approved', 'rejected'], [REVIEWER]: ['crashed'] },
      async (w) => {
        const first = await nextStop(w, null);
        expect(first.park?.allowedInputs).toContain('resume');
        expect(first.gates['cr/gate']?.decisions).toMatchObject({
          [CHECK]: { verdict: 'approved' },
        });
        expect(w.calls).toEqual([`${PRODUCER}:1`, `${CHECK}:1`, `${REVIEWER}:1`]);
        await resume(w);
        await nextStop(w, first.park?.id ?? null);
        expect(w.calls.slice(3)).toEqual([
          `${CHECK}:1`,
          `${PRODUCER}:2`,
          `${CHECK}:2`,
          `${REVIEWER}:2`,
        ]);
        expect(await w.handle.result()).toMatchObject({ finalStatus: 'completed' });
      },
    );
  }, 60_000);
});
