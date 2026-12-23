import { describe, expect, it, vi } from 'vitest';
import {
  completionBindingOf,
  verificationCompletion,
} from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { recordCompletion } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import type { CrWorkflowInput } from '../../../src/change-requests/core/domain/inputs.js';
import { interpretVerification } from '../../../src/change-requests/core/domain/verification-policy.js';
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
type Answer = 'approved' | 'crashed' | Awaited<ReturnType<Execute>>['result'];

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
  const inputs: Parameters<Execute>[0][] = [];
  const script = new Map<string, readonly Answer[]>();
  const execute: Execute = (call) => {
    const nth = asked.get(call.activityType) ?? 0;
    asked.set(call.activityType, nth + 1);
    calls.push(call.activityType);
    inputs.push(structuredClone(call));
    const answer = script.get(call.activityType)?.at(nth) ?? 'approved';
    const activityRecordId = `${call.activityType}-${String(nth + 1)}`;
    if (typeof answer === 'object') return Promise.resolve({ activityRecordId, result: answer });
    return Promise.resolve({
      activityRecordId,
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
  const context = activityState(runtime, gate);
  const enter = (reasksChecks?: () => boolean, refresh = true) =>
    runGateCycle(
      {
        ...context,
        ...(reasksChecks === undefined ? {} : { resumedPark: { reasksChecks } }),
      },
      gate,
      execute,
      () => Promise.resolve(),
      human,
      (id) => refresh || id !== 'verification-drift-refresh-v1',
    );
  return { runtime, script, calls, enter, inputs, context };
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

const drift = { kind: 'environment', fields: ['worktree'], before: 'original', after: 'current' };

function checkResult(change?: typeof drift) {
  return {
    status: change === undefined ? ('success' as const) : ('blocked' as const),
    outputData: {
      shape: 'system_result' as const,
      summary: 'check',
      inputFingerprint: change?.before ?? 'original',
      inputFingerprintParts: { tree: 'tree', declared: '' },
      ...(change === undefined
        ? { decision: 'approved' }
        : { verificationDrift: change, environmentFailure: true }),
    },
    artifacts: [],
  };
}

function staleReview(withFinding: boolean, checkId = `${CHECK}-1`): Answer {
  return {
    status: 'success',
    outputData: {
      shape: 'system_result',
      decision: 'rejected',
      summary: 'review',
      failedList: [
        {
          source: 'verifier',
          reviewer: 'reviewer',
          recordId: 'reviewer-1',
          output: 'stale check',
          files: [],
          completion: {
            assessmentDigest: 'digest',
            action: {
              owner: { level: 'developer', recordId: checkId, capability: 'environment_recovery' },
              conditionId: 'verification.command:0',
              reasonId: 'verification.evidence_unavailable',
              permittedWork: [],
              verificationDrift: drift,
            },
          },
        },
        ...(withFinding
          ? [
              {
                source: 'reviewer',
                reviewer: 'reviewer',
                producer: 'producer',
                obligationId: 'voice',
                ledgerDigest: null,
                deliveryRecordId: null,
                reason: 'Wrong answer',
                toHold: null,
                anchor: null,
                findingId: 'c1',
              },
            ]
          : []),
      ],
    },
    artifacts: [],
  };
}

describe('a verification refresh stays inside the same delivery', () => {
  it('parks without dispatch when the current checkpoint cannot be read', async () => {
    const f = fixture([CHECK, 'reviewer']);
    const owner = f.context.durableGate;
    if (owner === undefined) throw new Error('missing test owner');
    vi.spyOn(owner, 'read').mockResolvedValue(null);
    f.script.set(CHECK, [checkResult(drift)]);
    expect((await f.enter()).status).toBe('blocked');
    expect(f.calls).toEqual([CHECK]);
  });
  it('pins a refreshed check to the exact producer and all bound delivery digests', async () => {
    const f = fixture([CHECK, 'reviewer']);
    const recordId = `${CHECK}-1`;
    const deliveryDigests = [
      { recordId: 'producer-1', digest: 'payload' },
      { recordId: 'plan-1', digest: 'plan' },
    ];
    const result = {
      packageManager: 'npm',
      checks: [{ name: 'check', command: 'npm run check', ok: true, exitCode: 0, outputTail: '' }],
    };
    const assessment = verificationCompletion({
      binding: completionBindingOf({
        generation: 1,
        conditionSetRevision: 'revision',
        verificationProfile: 'phase',
        deliveries: [
          { level: 'developer', recordId: 'producer-1' },
          { level: 'plan', recordId: 'plan-1' },
        ],
        deliveryDigests,
        verificationFingerprint: 'original',
        tree: 'tree',
      }),
      level: 'developer',
      recordId,
      targetAttempt: recordId,
      transition: 'approve_delivery',
      result,
      interpretation: interpretVerification(result),
      permittedWork: [],
    });
    const original = checkResult();
    const outputData = recordCompletion(original.outputData, {
      assessments: [assessment],
      current: assessment.inputDigest,
      sourceAssessments: [{ source: 'verification', inputDigest: assessment.inputDigest }],
    });
    f.script.set(CHECK, [{ ...original, outputData }, checkResult()]);
    f.script.set('reviewer', [staleReview(false)]);
    expect((await f.enter()).status).toBe('success');
    expect(f.inputs[2]?.parameters?.['verificationRefresh']).toMatchObject({
      deliveryRecordId: 'producer-1',
      deliveryDigests,
    });
  });

  it('retains an independent approval when rechecking a stale review', async () => {
    const f = fixture([CHECK, 'reviewer', 'independent']);
    f.script.set(CHECK, [checkResult(), checkResult()]);
    f.script.set('reviewer', [staleReview(false)]);
    expect((await f.enter()).status).toBe('success');
    expect(f.calls.filter((name) => name === 'independent')).toHaveLength(1);
  });

  it('keeps prior review findings beside a real check rejection on the refreshed run', async () => {
    const f = fixture([CHECK, 'reviewer']);
    f.script.set(CHECK, [
      checkResult(),
      {
        status: 'success',
        artifacts: [],
        outputData: {
          shape: 'system_result',
          summary: 'bad',
          decision: 'rejected',
          comments: 'Fix the test',
        },
      },
    ]);
    f.script.set('reviewer', [staleReview(true)]);
    expect((await f.enter()).status).toBe('success');
    expect(f.calls).toEqual([CHECK, 'reviewer', CHECK, 'producer', CHECK, 'reviewer']);
    expect(f.inputs[3]?.failedList).toMatchObject([
      { source: 'verifier' },
      { source: 'reviewer', findingId: 'c1' },
    ]);
  });
  it.each([
    drift,
    { ...drift, kind: 'policy', fields: ['settings'] },
  ])('runs fresh once for $kind', async (change) => {
    const f = fixture([CHECK, OTHER, 'reviewer']);
    f.script.set(CHECK, [checkResult(change), checkResult()]);
    const result = await f.enter();
    expect(result.status).toBe('success');
    expect(f.calls).toEqual([CHECK, OTHER, CHECK, 'reviewer']);
    expect(f.inputs[2]).toMatchObject({
      cycle: 1,
      parameters: {
        forceFreshVerification: true,
        verificationRefresh: { tree: 'tree', declared: '', drift: change },
      },
    });
    expect(f.runtime.state.gates['cr/gate']).toMatchObject({ reviewRounds: 1, checkFailures: 0 });
  });

  it('keeps old scheduling before the marker', async () => {
    const f = fixture([CHECK, 'reviewer']);
    f.script.set(CHECK, [checkResult(drift)]);
    expect((await f.enter(undefined, false)).status).toBe('blocked');
    expect(f.calls).toEqual([CHECK]);
  });

  it.each(['content', 'unknown'])('does not automatically recover %s changes', async (kind) => {
    const f = fixture([CHECK, 'reviewer']);
    f.script.set(CHECK, [checkResult({ ...drift, kind, fields: ['worktree', 'tree'] })]);
    expect((await f.enter()).status).toBe('blocked');
    expect(f.calls).toEqual([CHECK]);
  });

  it('keeps both observations and does not reset its allowance on resume', async () => {
    const f = fixture([CHECK, 'reviewer']);
    const second = { ...drift, before: 'current', after: 'next', fields: ['node'] };
    f.script.set(CHECK, [checkResult(drift), checkResult(second), checkResult(second)]);
    const result = await f.enter();
    expect(result.errorMessage).toContain('worktree; then node');
    expect(result.outputData).toMatchObject({
      previousVerificationDrift: drift,
      verificationDrift: second,
    });
    expect(f.calls).toEqual([CHECK, CHECK]);
    expect((await f.enter(() => true)).status).toBe('blocked');
    expect(f.calls).toEqual([CHECK, CHECK, CHECK]);
  });

  it('asks for a fresh verdict when only a stale check stopped review, without charging twice', async () => {
    const f = fixture([CHECK, 'reviewer']);
    f.script.set(CHECK, [checkResult(), checkResult()]);
    f.script.set('reviewer', [staleReview(false)]);
    expect((await f.enter()).status).toBe('success');
    expect(f.calls).toEqual([CHECK, 'reviewer', CHECK, 'reviewer']);
    expect(f.runtime.state.gates['cr/gate']?.reviewRounds).toBe(1);
  });

  it('sends remaining findings back exactly once, without stale evidence', async () => {
    const f = fixture([CHECK, 'reviewer']);
    f.script.set(CHECK, [checkResult(), checkResult()]);
    f.script.set('reviewer', [staleReview(true)]);
    expect((await f.enter()).status).toBe('success');
    expect(f.calls).toEqual([CHECK, 'reviewer', CHECK, 'producer', CHECK, 'reviewer']);
    expect(f.inputs[3]?.failedList).toMatchObject([{ source: 'reviewer', findingId: 'c1' }]);
    expect(f.inputs[4]?.parameters?.['forceFreshVerification']).toBeUndefined();
  });

  it('does not retry a stale reason for another check', async () => {
    const f = fixture([CHECK, 'reviewer']);
    f.script.set(CHECK, [checkResult()]);
    f.script.set('reviewer', [staleReview(false, 'different')]);
    expect((await f.enter()).status).toBe('blocked');
    expect(f.calls).toEqual([CHECK, 'reviewer']);
  });
});
