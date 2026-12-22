import { describe, expect, it, vi } from 'vitest';
import type { CrWorkflowInput } from '../../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { activityState } from '../../../src/change-requests/infrastructure/temporal/workflows/state-gate.js';
import {
  type EvidenceActivities,
  StateRuntime,
} from '../../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';
import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
import { fixtureValidatorRoles } from '../../_helpers/gate-validator-roles.js';
import { memoryProgress } from '../../_helpers/memory-progress.js';

type Execute = Parameters<typeof runGateCycle>[2];
type Answer = 'approved' | 'crashed';

const CHECK = 'local_verification';
const OTHER = 'remote_ci';

function fixture(validators: readonly [string, ...string[]]) {
  const gate: Extract<WorkflowStepRow, { kind: 'gate_cycle' }> = {
    id: 'gate',
    stepIndex: 2,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: [...validators],
      validatorRoles: fixtureValidatorRoles(validators),
      maxCycles: 3,
      maxCheckFailures: 3,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
    },
  };
  const definition = {
    id: 'def',
    name: 'test',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [gate],
  };
  const input: CrWorkflowInput = {
    changeRequestId: 'cr',
    correlationId: 'corr',
    definition,
    phaseDefinition: { ...definition, id: 'phase', kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: 'cr',
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'test',
      projectName: 'test',
      productId: 'test',
      productName: 'test',
      customerId: 'test',
      customerName: 'test',
      clientId: 'test',
      clientName: 'test',
    },
  };
  const evidence = new Map<string, Record<string, unknown>>();
  const activities: EvidenceActivities = {
    ...memoryProgress(),
    saveCrEvidenceFn: ({ key, payload }) => {
      evidence.set(key, structuredClone(payload));
      return Promise.resolve({ id: key });
    },
    loadCrEvidenceFn: ({ id }) => Promise.resolve(structuredClone(evidence.get(id) ?? {})),
    loadStepOutputsFn: () => Promise.resolve([]),
    loadCrInputFn: () => Promise.resolve({ data: {}, disposition: 'pending', receipt: null }),
    markCrInputAppliedFn: () => Promise.resolve(),
  };
  const runtime = new StateRuntime(input, activities);
  runtime.change((state) => {
    state.position = {
      crStepKey: 'cr/gate',
      crStepIndex: 2,
      phaseId: null,
      phaseIndex: -1,
      phaseStepKey: null,
      phaseStepIndex: -1,
      activityType: null,
      cycle: 1,
      gateAt: null,
    };
    const step = state.steps['cr/gate'];
    if (step !== undefined) {
      step.status = 'running';
      step.cycle = 1;
    }
  });
  const asked = new Map<string, number>();
  const calls: string[] = [];
  const script = new Map<string, readonly Answer[]>();
  const execute: Execute = (call) => {
    const nth = asked.get(call.activityType) ?? 0;
    asked.set(call.activityType, nth + 1);
    calls.push(call.activityType);
    const answer = script.get(call.activityType)?.at(nth) ?? 'approved';
    return Promise.resolve({
      activityRecordId: `${call.activityType}-${String(nth + 1)}`,
      result:
        answer === 'crashed'
          ? {
              status: 'failed',
              outputData: null,
              artifacts: [],
              errorMessage: 'the session ended without a verdict',
            }
          : {
              status: 'success',
              outputData: { shape: 'system_result', summary: 'fixture', decision: 'approved' },
              artifacts: [],
            },
    });
  };
  const human = {
    awaitVerdict: () => Promise.reject(new Error('unexpected person')),
    clearVerdicts: () => {
      /* Fixture runs no human seats. */
    },
  };
  const enter = (reasksChecks?: () => boolean) =>
    runGateCycle(
      {
        ...activityState(runtime, gate),
        ...(reasksChecks === undefined ? {} : { resumedPark: { reasksChecks } }),
      },
      gate,
      execute,
      () => Promise.resolve(),
      human,
      () => true,
    );
  return { runtime, script, calls, enter };
}

async function parkedBeforeItsReviewer(validators: readonly [string, ...string[]]) {
  const f = fixture(validators);
  const reviewer = validators.at(-1) ?? '';
  f.script.set(reviewer, ['crashed']);
  const first = await f.enter();
  expect(first.status).not.toBe('success');
  expect(f.calls).toEqual([...validators]);
  expect(Object.keys(f.runtime.state.gates['cr/gate']?.decisions ?? {})).toEqual(
    validators.slice(0, -1),
  );
  f.calls.length = 0;
  return { ...f, reviewer };
}

describe('a gate entered again after a park', () => {
  it('forgets every check it had decided and asks each again before its reviewer', async () => {
    const f = await parkedBeforeItsReviewer([OTHER, CHECK, 'reviewer']);
    const reasks = vi.fn(() => true);
    const result = await f.enter(reasks);
    expect(reasks).toHaveBeenCalledTimes(1);
    expect(new Set(f.calls.slice(0, 2))).toEqual(new Set([OTHER, CHECK]));
    expect(f.calls.slice(2)).toEqual(['reviewer']);
    expect(result.status).toBe('success');
  });

  it('keeps the checks decided in a history recorded before the marker', async () => {
    const f = await parkedBeforeItsReviewer([CHECK, 'reviewer']);
    const reasks = vi.fn(() => false);
    const result = await f.enter(reasks);
    expect(reasks).toHaveBeenCalledTimes(1);
    expect(f.calls).toEqual(['reviewer']);
    expect(result.status).toBe('success');
  });

  it('carries the round on when no park came before this entry', async () => {
    const f = await parkedBeforeItsReviewer([CHECK, 'reviewer']);
    const result = await f.enter();
    expect(f.calls).toEqual(['reviewer']);
    expect(result.status).toBe('success');
  });

  it('never asks the marker when only reviewers are decided, and their decisions stand', async () => {
    const f = await parkedBeforeItsReviewer(['first_reviewer', 'second_reviewer']);
    const reasks = vi.fn(() => true);
    const result = await f.enter(reasks);
    expect(reasks).not.toHaveBeenCalled();
    expect(f.calls).toEqual(['second_reviewer']);
    expect(result.status).toBe('success');
  });

  it('never asks the marker on a first entry', async () => {
    const f = fixture([CHECK, 'reviewer']);
    const reasks = vi.fn(() => true);
    const result = await f.enter(reasks);
    expect(reasks).not.toHaveBeenCalled();
    expect(f.calls).toEqual([CHECK, 'reviewer']);
    expect(result.status).toBe('success');
  });
});
