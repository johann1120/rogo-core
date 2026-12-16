import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CR_PARK_KINDS,
  type CrProgressPark,
  type CrProgressState,
  type CrStateInputKind,
} from '@rogo/api-schemas';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker, type WorkflowBundleWithSourceMap } from '@temporalio/worker';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import type { WorkflowDefinitionRow } from '../../src/change-requests/core/domain/workflow.js';
import {
  assertCrState,
  createCrState,
  crStateBytes,
} from '../../src/change-requests/core/state/index.js';
import { encodeHistoryFixture } from '../../src/change-requests/infrastructure/temporal/history-fixture.js';
import { crWorkflow } from '../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js';
import { fixtureValidatorRoles } from '../_helpers/gate-validator-roles.js';
import { untilWaiting } from './_parked.js';
import {
  bundleV9WorkflowCode,
  createV9Worker,
  readV9Evidence,
  seedV9Progress,
  signalV9,
} from './_v9.js';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('required matrix fixture missing');
  return value;
}
let env: TestWorkflowEnvironment;
let bundle: WorkflowBundleWithSourceMap;
beforeAll(async () => {
  env = await TestWorkflowEnvironment.createLocal();
  bundle = await bundleV9WorkflowCode({
    workflowsPath: fileURLToPath(
      new URL(
        '../../src/change-requests/infrastructure/temporal/workflows/index.ts',
        import.meta.url,
      ),
    ),
  });
}, 120_000);
afterAll(async () => {
  await env.teardown();
});

function definitionFor(suffix: boolean, activityType: string | undefined): WorkflowDefinitionRow {
  return {
    id: 'matrix',
    name: 'matrix',
    kind: 'cr',
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: [
      {
        id: 'producer',
        stepIndex: 0,
        nextStepIndex: null,
        kind: 'activity',
        activityType: 'producer',
        config: { statusOnEntry: 'design' },
      },
      {
        id: 'gate',
        stepIndex: 1,
        nextStepIndex: null,
        kind: 'gate_cycle',
        activityType: null,
        config: {
          producerActivityType: 'producer',
          validatorActivityTypes: ['review_a', 'review_b'],
          validatorRoles: fixtureValidatorRoles(['review_a', 'review_b']),
          maxCycles: 5,
          approvalPolicy: 'all',
          onBlock: 'notify_human',
          statusOnEntry: 'design_review',
        },
      },
      ...(suffix
        ? [
            {
              id: 'after',
              stepIndex: 2,
              nextStepIndex: null,
              kind: 'activity' as const,
              activityType: activityType ?? 'unused',
              config: { statusOnEntry: 'design' as const },
            },
          ]
        : []),
    ],
  };
}

function defineSeedSteps(
  state: CrProgressState,
  definition: WorkflowDefinitionRow,
  suffix: boolean,
  cycle: number,
): void {
  for (const row of definition.steps)
    state.steps[`cr/${row.id}`] = {
      stepIndex: row.stepIndex,
      kind: row.kind,
      statusOnEntry: row.config.statusOnEntry ?? 'design',
      activityType: row.activityType,
      status: row.id === 'producer' || (suffix && row.id === 'gate') ? 'success' : 'blocked',
      cycle: row.id === 'producer' ? 1 : cycle,
      assuranceLevel: 3,
      oneWayDoor: true,
    };
  required(state.steps['cr/producer']).cycle = cycle;
}

function fixture(kind: CrProgressPark['kind'], cycle: number) {
  const activityType = new Map([
    ['closer', 'phase_closer'],
    ['stop_point', 'detailed_design'],
    ['preview_wait', 'preview_deploy'],
  ]).get(kind);
  const suffix = activityType !== undefined;
  const crId = `matrix-${kind}-${String(cycle)}`;
  const definition = definitionFor(suffix, activityType);
  const state = createCrState({ crId, correlationId: crId });
  state.seq = 10;
  defineSeedSteps(state, definition, suffix, cycle);
  const ref = { kind: 'failed_list' as const, id: `memory-${crId}` };
  const approved = {
    activityRecordId: 'approved-review-a',
    status: 'success',
    outputData: { decision: 'approved', comments: 'retained review' },
    errorMessage: null,
  };
  const memory = {
    accumulated: ['[cycle 1][review_a] exact retained finding'],
    failedList: [],
    reviseOutputs: [{ assuranceLevel: 3, oneWayDoor: true }],
    escalationPublished: true,
    mustFixOutstanding: false,
    noVerdictOutstanding: null,
    producerPanel: { last: { memberRecordIds: ['member-original'], panelKeys: ['m1'] } },
  };
  state.gates['cr/gate'] = {
    cycle,
    at: suffix ? 'done' : 'validators',
    reviewRounds: cycle,
    reviewReservedCycle: 0,
    reviewStartedCycle: cycle,
    checkFailures: Math.min(cycle, 2),
    roundAllowance: 5,
    baseRoundAllowance: 5,
    checkAllowance: 5,
    decisions: {
      review_a: { recordId: 'approved-review-a', status: 'success', verdict: 'approved' },
    },
    failedListRef: ref,
    escalationPublished: true,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [{ key: 'm1', agentId: 'agent-original', recordId: 'member-original' }],
    outcome: suffix ? 'passed' : 'open',
    overrideRef: null,
  };
  const key = suffix ? 'cr/after' : 'cr/gate';
  state.position = {
    ...state.position,
    crStepKey: key,
    crStepIndex: suffix ? 2 : 1,
    activityType: suffix
      ? required(new Map(Object.entries(state.steps)).get(key)).activityType
      : null,
    cycle,
    gateAt: suffix ? null : 'validators',
  };
  const release: CrStateInputKind =
    new Map<CrProgressPark['kind'], CrStateInputKind>([
      ['exhausted', 'override'],
      ['stepped_in', 'carry_on'],
      ['verdict_wait', 'verdict'],
      ['ask_wait', 'ask_answer'],
      ['stop_point', 'stop_release'],
      ['preview_wait', 'preview_available'],
    ]).get(kind) ?? 'resume';
  if (kind === 'exhausted') {
    required(state.gates['cr/gate']).outcome = 'exhausted';
    required(state.gates['cr/gate']).at = 'exhausted';
    required(state.gates['cr/gate']).exhaustedBudget = 'review';
    required(state.gates['cr/gate']).exhaustedResumeAt = 'validators';
    state.position.gateAt = 'exhausted';
  }
  const sourceRef =
    new Map<CrProgressPark['kind'], CrProgressPark['sourceRef']>([
      ['stepped_in', { kind: 'step_in', id: 'step-in' }],
      ['verdict_wait', { kind: 'ticket', id: 'ticket-review_b' }],
      ['ask_wait', { kind: 'ask', id: 'ask-matrix' }],
    ]).get(kind) ?? null;
  state.park = {
    id: `park-${crId}`,
    kind,
    cause: { kind: 'system', code: kind },
    reasonRef: { kind: 'event', id: `reason-${crId}` },
    stepKey: key,
    cycle,
    since: '2026-10-23T10:00:00.000Z',
    allowedInputs: [release, 'redo'],
    sourceRef,
    ...(kind === 'exhausted' ? { exhaustedBudget: 'review' as const } : {}),
  };
  if (kind === 'stop_point')
    state.control.stop = { at: key, passed: false, epoch: 1, releaseRef: null };
  assertCrState(state);
  const input: CrWorkflowInput = {
    changeRequestId: crId,
    correlationId: crId,
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
    // The retained checkpoint is the store's (`seedV9Progress`); the run reads it first.
    continues: true,
    scopeContext: {
      changeRequestId: crId,
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'p',
      projectName: 'p',
      productId: 'p',
      productName: 'p',
      customerId: 'p',
      customerName: 'p',
      clientId: 'p',
      clientName: 'p',
    },
  };
  return { input, state, ref, memory, approved, release };
}

for (const kind of CR_PARK_KINDS)
  for (const cycle of [1, 2, 3])
    it(`${kind} in round ${String(cycle)} retains its checkpoint and resumes only the outstanding work`, async () => {
      const f = fixture(kind, cycle);
      const states: CrProgressState[] = [];
      const calls: { activityType: string; cycle?: number }[] = [];
      let attempts = 0;
      let leaseAttempts = 0;
      const events: { type: string }[] = [];
      const worker = await createV9Worker({
        connection: env.nativeConnection,
        taskQueue: f.state.crId,
        workflowBundle: bundle,
        activities: {
          projectCrStateFn: ({ state }: { state: CrProgressState }) => {
            assertCrState(state);
            states.push(structuredClone(state));
            return Promise.resolve();
          },
          loadCrEvidenceFn: ({ id }: { id: string }) =>
            Promise.resolve(
              id === f.ref.id
                ? {
                    memory: f.memory,
                    decided: [['review_a', f.approved]],
                  }
                : { reason: 'exact retained reason' },
            ),
          loadStepOutputsFn: ({ steps }: { steps: { key: string }[] }) =>
            Promise.resolve(
              steps.map((step) => ({
                key: step.key,
                outputData: { assuranceLevel: 3, oneWayDoor: true },
              })),
            ),
          executeActivityFn: (call: { activityType: string; cycle?: number }) => {
            calls.push(call);
            attempts++;
            if ((kind === 'verdict_wait' || kind === 'ask_wait') && attempts === 1)
              return Promise.resolve({
                activityRecordId: 'waiting-record',
                result: {
                  status: 'waiting',
                  outputData: null,
                  artifacts: [],
                  waiting: {
                    ticketId: 'ticket-review_b',
                    slot: {
                      changeRequestId: f.state.crId,
                      phaseId: null,
                      activityType: 'review_b',
                      stepKey: `gate/cycle-${String(cycle)}`,
                    },
                    ...(kind === 'ask_wait' ? { ask: { askId: 'ask-matrix' } } : {}),
                  },
                },
              });
            return Promise.resolve({
              activityRecordId: 'finished-record',
              result: {
                status: 'success',
                outputData: { decision: 'approved', assuranceLevel: 3, oneWayDoor: true },
                artifacts: [],
              },
            });
          },
          acquirePreviewLeaseFn: () =>
            Promise.resolve(
              ++leaseAttempts === 1 ? { kind: 'waiting', holders: [], max: 1 } : { kind: 'taken' },
            ),
          resolvePanelsFn: () => Promise.resolve([]),
          leavePreviewWaitFn: () => Promise.resolve(),
          publishEventFn: (event: { type: string }) => {
            events.push(event);
            return Promise.resolve();
          },
          cleanupCrWorktreeFn: () => Promise.resolve(),
          cancelOpenTicketsFn: () => Promise.resolve({ cancelled: 0 }),
        },
      });
      seedV9Progress(env.nativeConnection, f.state);
      await worker.runUntil(async () => {
        const handle = await env.client.workflow.start(crWorkflow, {
          workflowId: f.state.crId,
          taskQueue: f.state.crId,
          args: [f.input],
        });
        const deadline = Date.now() + 10_000;
        // The run reads the retained checkpoint from the store and writes nothing until it moves
        // (one-cr-store 8.3): a park that waits on an input writes no checkpoint of its own.
        while (
          ((kind === 'verdict_wait' || kind === 'ask_wait') && attempts === 0) ||
          (kind === 'preview_wait' && leaseAttempts === 0)
        ) {
          if (Date.now() > deadline) {
            const terminal = states.at(-1)?.lifecycle;
            const reason =
              terminal?.kind === 'terminal'
                ? terminal.evidenceRefs.map((ref) => readV9Evidence(env.nativeConnection, ref.id))
                : [];
            throw new Error(`did not reach seeded wait: ${JSON.stringify(reason)}`);
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        await untilWaiting(handle);
        const queried = await handle.query<{ state: CrProgressState }>('getState');
        expect(queried.state).toEqual(states.at(-1) ?? f.state);
        const expected = required(f.state.gates['cr/gate']);
        const current = required(queried.state.gates['cr/gate']);
        expect(current).toMatchObject({
          cycle,
          reviewRounds: cycle,
          checkFailures: expected.checkFailures,
          decisions: expected.decisions,
          escalationPublished: true,
          producerPanelSeats: expected.producerPanelSeats,
        });
        // The progress names no attempt (one-cr-store 8.4).
        expect(current).not.toHaveProperty('recordIds');
        const memory =
          current.failedListRef?.id === f.ref.id
            ? f.memory
            : readV9Evidence(env.nativeConnection, required(current.failedListRef?.id))['memory'];
        expect(memory).toMatchObject(f.memory);
        expect(queried.state.park?.cycle).toBe(cycle);
        if (kind === 'exhausted') expect((await signalV9(handle, 'resume')).accepted).toBe(false);
        const name = {
          verdict: 'submitHumanVerdict',
          ask_answer: 'answerAsk',
          carry_on: 'carryOn',
          stop_release: 'releaseStop',
          preview_available: 'previewLeaseFreed',
          override: 'overrideGate',
          resume: 'resume',
        }[f.release as 'resume'];
        const receipt = await signalV9(handle, name, {
          activityType: 'review_b',
          outcome: 'approved',
          askId: 'ask-matrix',
          stepInId: 'step-in',
          epoch: 1,
          by: 'person',
          reason: 'approved retained result',
        });
        expect(receipt.accepted).toBe(true);
        const result = await handle.result();
        const terminal = states.at(-1)?.lifecycle;
        const reason =
          terminal?.kind === 'terminal'
            ? terminal.evidenceRefs.map((ref) => readV9Evidence(env.nativeConnection, ref.id))
            : [];
        expect(result.finalStatus, JSON.stringify(reason)).toBe('completed');
        if (cycle === 2 && process.env['ROGO_PARK_CAPTURE_DIR'] !== undefined) {
          const history = await handle.fetchHistory();
          await Worker.runReplayHistory({ workflowBundle: bundle }, history, handle.workflowId);
          const dir = process.env['ROGO_PARK_CAPTURE_DIR'];
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Explicit runner destination for replay-verified corpus.
          await mkdir(dir, { recursive: true });
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- Fixed name under explicit corpus destination.
          await writeFile(
            path.join(dir, `park-${kind.replaceAll('_', '-')}-round2.json`),
            encodeHistoryFixture(history, { workflowId: handle.workflowId }).text,
            'utf8',
          );
        }
      });
      const last = required(states.at(-1));
      expect(required(last.gates['cr/gate']).cycle).toBe(cycle);
      expect(required(last.gates['cr/gate']).checkFailures).toBe(
        required(f.state.gates['cr/gate']).checkFailures,
      );
      expect(required(last.gates['cr/gate']).escalationPublished).toBe(true);
      expect(required(last.steps['cr/producer']).assuranceLevel).toBe(3);
      expect(required(last.steps['cr/producer'])).not.toHaveProperty('recordIds');
      expect(
        calls.some((call) => call.activityType === 'producer' || call.activityType === 'review_a'),
      ).toBe(false);
      expect(events.filter((e) => e.type === 'cr.gate.escalated')).toHaveLength(0);
      expect(crStateBytes(last)).toBeLessThan(65_536);
    }, 30_000);
