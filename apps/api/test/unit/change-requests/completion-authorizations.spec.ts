import type {
  CompletionAssessment,
  CompletionAssessmentInput,
  CompletionBinding,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { assessCompletion } from '../../../src/change-requests/core/doer-reviewer/completion-assessment.js';
import {
  authorizationForAssessment,
  authorizationsForRecords,
  CompletionAuthorizationStaleError,
  completionAuthorizationsIn,
} from '../../../src/change-requests/core/doer-reviewer/completion-authorizations.js';
import {
  completionBindingOf,
  planStepCompletion,
} from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { settledCompletion } from '../../../src/change-requests/core/doer-reviewer/completion-settlements.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDelivery,
  readDoerDelivery,
  recordCompletion,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import {
  CHECK_FINGERPRINT_EXCLUSION,
  fingerprintDigests,
} from '../../../src/change-requests/core/domain/check-fingerprint.js';
import type {
  IVerificationRunner,
  RunnerFingerprintInputs,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { captureCheckFingerprint } from '../../../src/change-requests/core/verification/check-fingerprint.js';
import {
  assertCompletionBindingCurrent,
  revalidateCompletionAssessment,
} from '../../../src/change-requests/core/verification/completion-binding.js';

const declaration = deliveryContract({
  contractId: 'acceptance_fixture@1',
  side: 'doer',
  payloadSchema: z.object({ note: z.string() }),
});
const source = writeDoerDelivery(
  declaration,
  { summary: 'blocked work', payload: { note: 'Hardware unavailable' } },
  { identity: { recordId: 'developer-1' } },
);
const binding = completionBindingOf({
  conditionSetRevision: 'completion-v1',
  generation: 0,
  deliveries: [{ level: 'fixture', recordId: 'developer-1' }],
  deliveryDigests: [
    { recordId: 'developer-1', digest: readDoerDelivery(source).delivered.payloadDigest ?? '' },
  ],
  planRevision: 'plan-1',
});

function blocked(over: Partial<CompletionBinding> = {}): CompletionAssessment {
  return planStepCompletion({
    transition: 'close_phase',
    targetAttempt: 'closer-1',
    level: 'fixture',
    recordId: 'developer-1',
    sourceRevision: 'plan-1',
    steps: [{ step: 'S1', status: 'blocked', note: 'Hardware unavailable' }],
    permittedWork: [],
    requireBinding: true,
    binding: { ...binding, ...over },
  });
}

function inputOf(assessment: CompletionAssessment): CompletionAssessmentInput {
  if (assessment.conditions === undefined || assessment.evidence === undefined)
    throw new Error('current facts absent');
  return {
    transition: assessment.transition,
    targetAttempt: assessment.targetAttempt,
    binding: assessment.binding,
    conditions: assessment.conditions,
    evidence: assessment.evidence,
    authorizations: [],
  };
}

const grantFields = {
  id: 'acceptance-1',
  actor: 'ada',
  reason: 'Accept this unavailable hardware',
  kind: 'closer_acceptance' as const,
  generation: 0,
  recordId: 'closer-1',
};

describe('bound completion acceptance', () => {
  it('binds an explicitly named source receipt alongside the current assessment, excluding unpointed history', () => {
    const current = blocked();
    const input = inputOf(current);
    const scope = assessCompletion({
      ...input,
      conditions: input.conditions.map((condition) => ({
        ...condition,
        source: { ...condition.source, kind: 'scope' },
      })),
    });
    const history = blocked({ planRevision: 'unpointed-history' });
    const closer = recordCompletion(
      { shape: 'system_result', summary: 'multiple sources' },
      {
        assessments: [current, scope, history],
        current: current.inputDigest,
        sourceAssessments: [{ source: 'scope', inputDigest: scope.inputDigest }],
      },
    );
    const grants = authorizationsForRecords({
      ...grantFields,
      records: [{ id: 'developer-1', outputData: source }],
      targets: [{ id: 'closer-1', outputData: closer }],
    });
    expect(grants.map((grant) => grant.subjectDigest)).toEqual([
      current.subjectDigest,
      scope.subjectDigest,
    ]);
  });
  it('advances the current pointer on revalidation while retaining the previous assessment', () => {
    const before = blocked({ planRevision: 'before' });
    const after = blocked({ planRevision: 'after' });
    const saved = recordCompletion(
      { shape: 'system_result', summary: 'blocked' },
      { assessments: [before], current: before.inputDigest },
    );
    const refreshed = recordCompletion(saved, { assessments: [after], current: after.inputDigest });
    expect(readDelivery(refreshed).completion).toMatchObject({
      current: after.inputDigest,
      assessments: [after, before],
    });
  });
  it('accepts one transition and retains failed facts without turning acceptance into proof', () => {
    const assessment = blocked();
    const grant = authorizationForAssessment({ ...grantFields, assessment });
    if (grant === null) throw new Error('bound acceptance absent');
    const input = { ...inputOf(assessment), authorizations: [grant] };
    expect(assessCompletion(input)).toMatchObject({ eligible: true, authorizations: [grant] });
    expect(assessment.evidence?.[0]?.state).toBe('failed');
    expect(assessCompletion(input)).toEqual(assessCompletion(input));
    expect(assessCompletion({ ...input, transition: 'approve_aggregate' }).eligible).toBe(false);
    expect(assessCompletion({ ...input, targetAttempt: 'closer-2' }).eligible).toBe(false);
  });

  it('rejects changed evidence under the same record and binding', () => {
    const assessment = blocked();
    const grant = authorizationForAssessment({ ...grantFields, assessment });
    if (grant === null) throw new Error('acceptance absent');
    const input = inputOf(assessment);
    const evidence = input.evidence.map((fact) => ({
      ...fact,
      reason: 'A different blocker now holds',
    }));
    expect(assessCompletion({ ...input, evidence, authorizations: [grant] }).eligible).toBe(false);
    expect(() => authorizationForAssessment({ ...grantFields, generation: 1, assessment })).toThrow(
      'inputs changed',
    );
  });

  it('permits explicit acceptance of unavailable evidence only for its exact subject', () => {
    const assessment = blocked({ deliveries: [], deliveryDigests: [] });
    expect(assessment).toMatchObject({
      eligible: false,
      unresolved: [{ reasonId: 'plan.evidence_unavailable' }],
    });
    const grant = authorizationForAssessment({ ...grantFields, assessment });
    if (grant === null) throw new Error('explicit unavailable acceptance absent');
    expect(assessCompletion({ ...inputOf(assessment), authorizations: [grant] }).eligible).toBe(
      true,
    );
    expect(assessment.unresolved[0]?.evidence).toBeNull();
  });

  it('selects the declared current assessment rather than a history position', () => {
    const current = blocked();
    const historical = blocked({ planRevision: 'old-plan' });
    const closer = recordCompletion(
      { shape: 'system_result', summary: 'blocked' },
      { assessments: [current, historical], current: current.inputDigest },
    );
    const grants = authorizationsForRecords({
      ...grantFields,
      records: [
        { id: 'developer-1', outputData: source },
        { id: 'closer-1', outputData: closer },
      ],
      targets: [{ id: 'closer-1', outputData: closer }],
    });
    expect(grants).toHaveLength(1);
    expect(grants[0]?.subjectDigest).toBe(current.subjectDigest);
    expect(readDelivery(closer).completion?.current).toBe(current.inputDigest);
  });

  it('rejects mutated accepted payloads and refuses unreadable authorization evidence', () => {
    const current = blocked();
    const closer = recordCompletion(
      { shape: 'system_result', summary: 'blocked' },
      { assessments: [current], current: current.inputDigest },
    );
    const changed = writeDoerDelivery(
      declaration,
      { summary: 'different', payload: { note: 'Different requirement' } },
      { identity: { recordId: 'developer-1' } },
    );
    expect(() =>
      authorizationsForRecords({
        ...grantFields,
        records: [{ id: 'developer-1', outputData: changed }],
        targets: [{ id: 'closer-1', outputData: closer }],
      }),
    ).toThrow('inputs changed');
    expect(() =>
      completionAuthorizationsIn({ completionAuthorizations: [{ kind: 'check_waiver' }] }),
    ).toThrow('unreadable');
    expect(completionAuthorizationsIn({ by: 'legacy', reason: 'old accepted block' })).toEqual([]);
  });

  it('does not fabricate identity or choose a legacy assessment by recency', () => {
    expect(
      authorizationForAssessment({ ...grantFields, assessment: blocked({ generation: null }) }),
    ).toBeNull();
    const legacy = recordCompletion(
      { shape: 'system_result', summary: 'old' },
      { assessments: [blocked()] },
    );
    expect(
      authorizationsForRecords({
        ...grantFields,
        records: [],
        targets: [{ id: 'closer-1', outputData: legacy }],
      }),
    ).toEqual([]);
  });
});

describe('current verification input binding', () => {
  const target = {
    worktreePath: '/fixture',
    crDocsDir: '/fixture/_rogo/cr',
    changeRequestId: 'cr-1',
    settings: { verification: { commands: ['pnpm check'] } },
  };
  const original: RunnerFingerprintInputs = {
    packageManager: 'pnpm',
    quickCommands: ['pnpm check'],
    install: true,
    env: 'env-1',
    declared: '',
    worktree: 'worktree-1',
  };

  it('refreshes the authoritative fingerprint without running a verification command', async () => {
    let environment = original;
    let tree = 'tree-1';
    let runs = 0;
    const runner: IVerificationRunner = {
      verify: () => {
        runs++;
        throw new Error('no command belongs in acceptance');
      },
      fingerprintInputs: () => Promise.resolve(environment),
    };
    const git = { snapshotWorkingTree: () => Promise.resolve(tree) };
    const runtime = { node: 'node-1', platform: 'test' };
    const before = await captureCheckFingerprint({
      target,
      options: { commands: ['pnpm check'] },
      runner,
      git,
      ...runtime,
    });
    if (before === null) throw new Error('capture absent');
    const bound = {
      ...binding,
      verificationProfile: 'managed',
      verificationFingerprint: before.key,
      treeExclusion: CHECK_FINGERPRINT_EXCLUSION,
    };
    const ports = {
      runner,
      git,
      trees: { underReview: () => Promise.resolve(null) },
      settings: target.settings,
      ...runtime,
    };
    await expect(assertCompletionBindingCurrent(bound, target, ports)).resolves.toBeUndefined();
    environment = { ...original, env: 'env-2' };
    await expect(assertCompletionBindingCurrent(bound, target, ports)).rejects.toMatchObject({
      drift: { kind: 'unknown', fields: [] },
    });
    if (before.parts === undefined) throw new Error('missing fingerprint parts');
    const detailed = { ...bound, verificationDigests: fingerprintDigests(before.parts) };
    const input = inputOf(blocked(detailed));
    const assessment = assessCompletion({
      ...input,
      conditions: input.conditions.map((condition) => ({
        ...condition,
        source: { ...condition.source, kind: 'verification' },
      })),
    });
    const authorization = authorizationForAssessment({ ...grantFields, assessment });
    if (authorization === null) throw new Error('missing acceptance');
    const stale = await revalidateCompletionAssessment(assessment, () =>
      assertCompletionBindingCurrent(detailed, target, ports),
    );
    expect(stale.unresolved).toMatchObject([
      {
        owner: { capability: 'environment_recovery' },
        evidence: {
          state: 'unavailable',
          verificationDrift: { kind: 'environment', fields: ['env'], before: before.key },
        },
      },
    ]);
    expect(JSON.stringify(stale)).not.toContain('env-2');
    expect(settledCompletion(stale, [{ assessment, authorization }]).eligible).toBe(false);
    const superseded = await revalidateCompletionAssessment(stale, () => {
      throw new CompletionAuthorizationStaleError('The generation changed');
    });
    expect(superseded.evidence?.[0]?.verificationDrift).toBeUndefined();
    expect(superseded.evidence?.[0]?.reason).toBe('The generation changed');
    tree = 'tree-2';
    await expect(assertCompletionBindingCurrent(detailed, target, ports)).rejects.toMatchObject({
      drift: { kind: 'content', fields: ['tree', 'env'] },
    });
    environment = original;
    await expect(assertCompletionBindingCurrent(bound, target, ports)).rejects.toThrow(
      'inputs changed',
    );
    expect(runs).toBe(0);
  });
});
