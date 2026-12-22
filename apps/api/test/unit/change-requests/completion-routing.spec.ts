// Completion-policy6.3: prepared remedies use the real gate and existing recovery controls.
import type { CompletionAssessment, CompletionRoute, FailedEntryRecord } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import { codeReviewContract } from '../../../src/change-requests/core/activities/code-review/contract.js';
import type { CodeReviewGateContext } from '../../../src/change-requests/core/activities/code-review/gate.js';
import { nullCodeReviewPayload } from '../../../src/change-requests/core/activities/code-review/null-payload.js';
import { assessCompletion } from '../../../src/change-requests/core/doer-reviewer/completion-assessment.js';
import {
  completionBindingOf,
  verificationCompletion,
} from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import {
  completionFailedEntries,
  completionReviewReasons,
} from '../../../src/change-requests/core/doer-reviewer/completion-review-reasons.js';
import { readReviewerVerdict } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import type { ActivityOutput } from '../../../src/change-requests/core/domain/activity-output.js';
import {
  completionGateHandoffOf,
  completionRoutePark,
} from '../../../src/change-requests/core/domain/completion-action-routing.js';
import { parkOfStepOutcome } from '../../../src/change-requests/core/domain/step-park-outcome.js';
import { interpretVerification } from '../../../src/change-requests/core/domain/verification-policy.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import type { VerificationCheck } from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  judgeGate,
  outputOf,
} from '../../../src/change-requests/core/structured-contract/obligations.js';
import {
  COMPLETION_REASON_ROUTING_PATCH,
  type ExecuteFn,
  type HumanStepResolver,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';

function assessmentOf(route: CompletionRoute, files: string[] = []): CompletionAssessment {
  const binding = completionBindingOf({
    generation: 0,
    conditionSetRevision: 'completion-v1',
    deliveries: [{ level: 'fixture', recordId: 'accepted' }],
    deliveryDigests: [{ recordId: 'accepted', digest: 'exact-payload' }],
  });
  const id = `requirement:R1@accepted:${route}`;
  return assessCompletion({
    transition: 'approve_delivery',
    targetAttempt: 'review-1',
    binding,
    conditions: [
      {
        id,
        source: { kind: 'requirement', id: 'R1', revision: 'intake-revision-7' },
        owner: { level: 'fixture', recordId: 'accepted', capability: route },
        transitions: ['approve_delivery'],
        proof: 'analysis',
        enforcement: 'mandatory',
        admission: 'existing',
        unknown: 'block',
        permittedWork: files,
      },
    ],
    evidence: [
      {
        conditionId: id,
        sourceRecordId: 'accepted',
        receiptId: null,
        state: 'failed',
        attribution: 'candidate',
        reason: 'The accepted requirement is unresolved; src/unrelated.ts is diagnostic text only',
        binding,
      },
    ],
    authorizations: [],
  });
}

function entries(route: CompletionRoute, files: string[] = []): FailedEntryRecord[] {
  return completionFailedEntries('reviewer', completionReviewReasons([assessmentOf(route, files)]));
}
const human: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    /* no hosted session in this fake-backed gate */
  },
};
const step: Extract<WorkflowStepRow, { kind: 'gate_cycle' }> = {
  id: 'fixture-gate',
  kind: 'gate_cycle',
  activityType: null,
  stepIndex: 3,
  nextStepIndex: null,
  config: {
    producerActivityType: 'fixture_doer',
    validatorActivityTypes: ['reviewer'],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
    onExhausted: 'block',
  },
};
async function run(
  list: FailedEntryRecord[],
  options: {
    phase?: string;
    legacy?: boolean;
    settled?: boolean;
    onRejected?: () => Promise<void>;
    reviewOutput?: ActivityOutput;
  } = {},
) {
  const calls: { activityType: string; failedList?: FailedEntryRecord[] }[] = [];
  const markers: string[] = [];
  let reviews = 0;
  const execute: ExecuteFn = (input) => {
    calls.push(structuredClone(input));
    let outputData: ActivityOutput | null = null;
    if (input.activityType === 'reviewer') {
      reviews++;
      outputData =
        reviews === 1 && options.settled !== true
          ? (options.reviewOutput ?? {
              shape: 'system_result',
              summary: 'Completion remains blocked',
              decision: 'rejected',
              comments: 'Completion remains blocked',
              failedList: list,
            })
          : {
              shape: 'system_result',
              summary: 'Resolved',
              decision: 'approved',
              comments: 'Resolved against the accepted inputs',
            };
    }
    return Promise.resolve({
      activityRecordId: `${input.activityType}-${calls.length}`,
      result: { status: 'success', outputData, artifacts: [] },
    });
  };
  const context = {
    correlationId: 'corr',
    changeRequestId: 'cr-routing',
    currentPhaseId: options.phase ?? null,
    cyclesUsedByStep: new Map<number, number>(),
    ...(options.onRejected === undefined ? {} : { rejectedDesignRound: options.onRejected }),
  };
  const result = await runGateCycle(
    context,
    step,
    execute,
    () => Promise.resolve(),
    human,
    (id) => {
      markers.push(id);
      return !(options.legacy === true && id === COMPLETION_REASON_ROUTING_PATCH);
    },
  );
  return { result, calls, markers };
}

describe('completion remedies through the actual gate', () => {
  it.each([
    'repair_here',
    'scoped_revise',
  ] as const)('%s retains only explicitly permitted repair files and can resume to approval', async (route) => {
    const list = entries(route, ['README.md']);
    const before = structuredClone(list);
    const out = await run(list);
    expect(out.result.status).toBe('success');
    expect(out.calls.map((call) => call.activityType)).toEqual([
      'reviewer',
      'fixture_doer',
      'reviewer',
    ]);
    expect(out.calls[1]?.failedList).toEqual(before);
    expect(out.calls[1]?.failedList?.flatMap((entry) => entry.files ?? [])).toEqual(['README.md']);
    expect(out.markers).toContain(COMPLETION_REASON_ROUTING_PATCH);
    expect(list).toEqual(before);
  });
  it('empty repair bounds grant no diagnostic-path scope', async () => {
    const out = await run(entries('scoped_revise'));
    expect(out.calls[1]?.failedList).toMatchObject([
      { files: [], completion: { action: { permittedWork: [] } } },
    ]);
    expect(
      JSON.stringify(out.calls[1]?.failedList?.flatMap((entry) => entry.files ?? [])),
    ).not.toContain('unrelated');
  });
  it.each([
    'design_correction',
    'person_correction',
    'final_fix_design_change',
    'environment_recovery',
    'person_acceptance',
  ] as const)('%s parks before any producer retry with a concrete supported person action', async (route) => {
    const list = entries(route);
    const out = await run(list, { phase: 'phase-1' });
    expect(out.calls.map((call) => call.activityType)).toEqual(['reviewer']);
    expect(out.result.status).toBe('blocked');
    expect(out.markers).toContain(COMPLETION_REASON_ROUTING_PATCH);
    expect(out.result.outputData).toMatchObject({
      completionPark: {
        assessmentDigest:
          list[0]?.source === 'verifier' ? list[0].completion?.assessmentDigest : '',
        conditionIds: [expect.stringContaining('R1@accepted')],
        assessmentDigests: [expect.any(String)],
      },
    });
    if (out.result.parkOutcome === undefined) throw new Error('no owning park');
    const allowed = new Map<CompletionRoute, string[]>([
      ['environment_recovery', ['resume', 'redo']],
      ['person_acceptance', ['resume', 'override', 'redo']],
    ]).get(route) ?? ['redo'];
    expect(parkOfStepOutcome(out.result.parkOutcome).allowedInputs).toEqual(allowed);
    expect(out.result.errorMessage).toContain('src/unrelated.ts is diagnostic text only');
  });
  it('root requirement correction retains exact source facts, offers redo and succeeds only after a fresh resolved review', async () => {
    const list = entries('person_correction');
    const blocked = await run(list);
    expect(blocked.result.parkOutcome).toEqual({ kind: 'failure', reason: 'design_correction' });
    expect(blocked.result.errorMessage).toContain('owning flow');
    expect(blocked.result.errorMessage).toContain(
      'source requirement R1, revision intake-revision-7',
    );
    expect(list[0]).toMatchObject({
      source: 'verifier',
      recordId: 'review-1',
      completion: { action: { owner: { recordId: 'accepted' } } },
    });
    expect((await run(list, { settled: true })).result.status).toBe('success');
  });
  it('external environment repair revalidates the same accepted work before the gate can resume', async () => {
    const list = entries('environment_recovery');
    const first = await run(list);
    expect(first.calls).toHaveLength(1);
    expect((await run(list, { settled: true })).result.status).toBe('success');
    expect(list[0]).toHaveProperty('completion.action.owner.capability', 'environment_recovery');
  });
  it('takes a real contract send-back through failed-list transport, owning park and a freshly resolved review', async () => {
    const assessment = assessmentOf('person_correction');
    const ctx: CodeReviewGateContext = {
      cycle: 1,
      assuranceLevel: 1,
      pathExists: null,
      documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
      attestation: { producers: [], pathExists: null },
      completion: assessment,
      completionReasons: completionReviewReasons([assessment]),
    };
    const payload = { ...nullCodeReviewPayload('minimal'), verdict: 'revise' as const };
    expect(judgeGate(codeReviewContract, payload, ctx)).toBeNull();
    const saved = outputOf(codeReviewContract, payload, ctx, undefined, {
      activityType: 'reviewer',
    });
    const reasons = [...(readReviewerVerdict(saved).failedList ?? [])];
    expect(reasons).toMatchObject([
      { source: 'verifier', completion: { assessmentDigest: assessment.inputDigest } },
    ]);
    const stopped = await run(reasons, { reviewOutput: saved });
    expect(stopped.result.status).toBe('blocked');
    expect(stopped.calls.map((call) => call.activityType)).toEqual(['reviewer']);
    const proof = assessCompletion({
      ...assessment,
      conditions: assessment.conditions ?? [],
      evidence: (assessment.evidence ?? []).map((fact) => ({ ...fact, state: 'proved' as const })),
      authorizations: [],
    });
    const resolved = {
      ...ctx,
      completion: proof,
      completionReasons: completionReviewReasons([proof]),
    };
    const approve = nullCodeReviewPayload('minimal');
    expect(judgeGate(codeReviewContract, approve, resolved)).toBeNull();
    const next = outputOf(codeReviewContract, approve, resolved);
    expect(readReviewerVerdict(next).failedList).toEqual([]);
    expect((await run([], { settled: true, reviewOutput: next })).result.status).toBe('success');
    expect(assessment.evidence?.[0]?.state).toBe('failed');
  });

  it('offers no override merely because an unfinished attempt requests acceptance', () => {
    expect(parkOfStepOutcome(completionRoutePark('person_acceptance')).allowedInputs).toEqual([
      'resume',
      'redo',
    ]);
    expect(
      parkOfStepOutcome(completionRoutePark('person_acceptance', 'review_rejection')).allowedInputs,
    ).toContain('override');
  });
  it('keeps every condition/digest when an environment handoff accompanies an in-scope regression', () => {
    const list = [...entries('repair_here', ['README.md']), ...entries('environment_recovery')];
    const handoff = completionGateHandoffOf(list);
    expect(handoff?.conditionIds).toHaveLength(2);
    expect(handoff?.assessmentDigests).toHaveLength(2);
    expect(handoff?.parkOutcome).toEqual({ kind: 'failure', reason: 'environment' });
    expect(list[0]).toHaveProperty('completion.action.permittedWork', ['README.md']);
  });
  it('preserves pre-marker producer routing for histories that already recorded typed reasons', async () => {
    const out = await run(entries('person_correction'), { legacy: true });
    expect(out.result.status).toBe('success');
    expect(out.calls.map((call) => call.activityType)).toEqual([
      'reviewer',
      'fixture_doer',
      'reviewer',
    ]);
    expect(out.calls[1]?.failedList).toBeUndefined();
  });
  it('a person-acceptance condition cannot grant override to a separate design-owned correction', () => {
    const handoff = completionGateHandoffOf([
      ...entries('person_acceptance'),
      ...entries('design_correction'),
    ]);
    expect(handoff?.parkOutcome).toEqual({ kind: 'failure', reason: 'design_correction' });
  });
  it('a mixed person-owned requirement blocks before automatic upstream work can spend a correction attempt', async () => {
    const automatic = vi.fn(() => Promise.resolve());
    const list: FailedEntryRecord[] = [
      ...entries('design_correction'),
      ...entries('person_correction'),
      {
        source: 'reviewer',
        reviewer: 'reviewer',
        producer: 'fixture',
        obligationId: 'design#1',
        ledgerDigest: 'accepted-ledger',
        deliveryRecordId: 'accepted',
        reason: 'Fix accepted design',
        toHold: null,
        anchor: 'overview',
        findingId: 'F1',
      },
    ];
    const stopped = await run(list, { onRejected: automatic });
    expect(stopped.result.status).toBe('blocked');
    expect(automatic).not.toHaveBeenCalled();
    expect(stopped.calls).toHaveLength(1);
    expect(stopped.result.outputData).toHaveProperty('completionPark.conditionIds', [
      expect.any(String),
      expect.any(String),
    ]);
  });
  it('gives the existing frozen-capability correction owner first refusal, without creating its ledger evidence', async () => {
    const automatic = vi.fn(() => Promise.reject(new Error('existing correction owns the rewind')));
    const rejected = entries('design_correction');
    rejected.push({
      source: 'reviewer',
      reviewer: 'reviewer',
      producer: 'fixture',
      obligationId: 'design#1',
      ledgerDigest: 'accepted-ledger',
      deliveryRecordId: 'accepted',
      reason: 'Fix accepted design',
      toHold: null,
      anchor: 'overview',
      findingId: 'F1',
    });
    await expect(run(rejected, { onRejected: automatic })).rejects.toThrow(
      'existing correction owns the rewind',
    );
    expect(automatic).toHaveBeenCalledTimes(1);
  });
});

function verifierEntries(
  check: Partial<VerificationCheck>,
  permittedWork: string[],
  transition: 'approve_delivery' | 'approve_aggregate' = 'approve_delivery',
): FailedEntryRecord[] {
  const result = {
    packageManager: 'pnpm',
    inputFingerprint: 'fingerprint-1',
    checks: [
      {
        name: 'check',
        command: 'pnpm check',
        ok: false,
        exitCode: 1,
        outputTail: ' FAIL  src/a.test.ts > a > fails',
        ...check,
      },
    ],
  };
  const assessment = verificationCompletion({
    transition,
    targetAttempt: 'verify-1',
    level: 'fixture',
    recordId: 'verify-1',
    requireBinding: true,
    result,
    interpretation: interpretVerification(result),
    permittedWork,
    binding: completionBindingOf({
      generation: 0,
      conditionSetRevision: 'completion-v1',
      deliveries: [{ level: 'fixture', recordId: 'accepted' }],
      deliveryDigests: [{ recordId: 'accepted', digest: 'exact-payload' }],
      verificationFingerprint: 'fingerprint-1',
    }),
  });
  return completionFailedEntries('local_verification', completionReviewReasons([assessment]));
}

describe('a failed check through the gate, as recorded before attribution evidence', () => {
  it('a plain failed test is attribution unknown and parks for the environment owner', async () => {
    const list = verifierEntries({}, ['src/a.ts']);
    expect(list).toMatchObject([
      { files: [], completion: { action: { owner: { capability: 'environment_recovery' } } } },
    ]);
    expect(list[0]?.output).toContain('verification.attribution_unknown');
    expect(completionGateHandoffOf(list)?.parkOutcome).toEqual({
      kind: 'failure',
      reason: 'environment',
    });
    const out = await run(list, { phase: 'phase-1' });
    expect(out.calls.map((call) => call.activityType)).toEqual(['reviewer']);
    expect(out.result.status).toBe('blocked');
  });

  it('a lockfile mismatch at a phase gate goes to the developer with the phase work as its scope', async () => {
    const list = verifierEntries(
      { name: 'install', command: 'pnpm install', outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE' },
      ['package.json', 'pnpm-lock.yaml'],
    );
    expect(list).toMatchObject([
      {
        files: ['package.json', 'pnpm-lock.yaml'],
        completion: { action: { owner: { capability: 'repair_here' } } },
      },
    ]);
    expect(completionGateHandoffOf(list)).toBeNull();
    const out = await run(list, { phase: 'phase-1' });
    expect(out.calls.map((call) => call.activityType)).toEqual([
      'reviewer',
      'fixture_doer',
      'reviewer',
    ]);
  });
});

describe('a failed check through the gate, attributed from its evidence', () => {
  const again = {
    name: 'check',
    command: 'pnpm check',
    ok: false,
    exitCode: 1,
    outputTail: ' FAIL  src/a.test.ts > a > fails',
    failingTests: ['src/a.test.ts > a > fails'],
  };
  const base = 'b'.repeat(40);

  it.each([
    ['a phase gate', 'approve_delivery', 'phase-1'],
    ['the merge gate', 'approve_aggregate', undefined],
  ] as const)('at %s a check that failed twice and passes on the base goes to the developer inside the permitted work', async (_name, transition, phase) => {
    const list = verifierEntries(
      {
        failingTests: again.failingTests,
        evidence: { repeat: again, base: { state: 'passed', baseSha: base, source: 'run' } },
      },
      ['src/a.ts', 'src/a.test.ts'],
      transition,
    );
    expect(list).toMatchObject([
      {
        files: ['src/a.ts', 'src/a.test.ts'],
        completion: { action: { owner: { capability: 'repair_here' } } },
      },
    ]);
    expect(list[0]?.output).toContain('verification.change_failed');
    expect(completionGateHandoffOf(list)).toBeNull();
    const out = await run(list, phase === undefined ? {} : { phase });
    expect(out.calls.map((call) => call.activityType)).toEqual([
      'reviewer',
      'fixture_doer',
      'reviewer',
    ]);
    expect(out.calls[1]?.failedList?.flatMap((entry) => entry.files ?? [])).toEqual([
      'src/a.ts',
      'src/a.test.ts',
    ]);
    expect(out.result.status).toBe('success');
  });

  it.each([
    [
      'a red base',
      {
        repeat: again,
        base: {
          state: 'red' as const,
          baseSha: base,
          source: 'run' as const,
          failingTests: again.failingTests,
        },
      },
      'verification.baseline_failed',
    ],
    [
      'an unavailable base',
      { repeat: again, base: { state: 'unavailable' as const, reason: 'the install timed out' } },
      'verification.attribution_unknown',
    ],
  ])('%s parks before the developer gets a turn', async (_name, evidence, reasonId) => {
    const list = verifierEntries({ failingTests: again.failingTests, evidence }, ['src/a.ts']);
    expect(list[0]?.output).toContain(reasonId);
    expect(list).toMatchObject([
      { files: [], completion: { action: { owner: { capability: 'environment_recovery' } } } },
    ]);
    const out = await run(list, { phase: 'phase-1' });
    expect(out.calls.map((call) => call.activityType)).toEqual(['reviewer']);
    expect(out.result.parkOutcome).toEqual({ kind: 'failure', reason: 'environment' });
  });
});
