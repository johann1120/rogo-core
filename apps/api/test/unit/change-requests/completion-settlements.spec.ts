import type { CompletionBinding } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { authorizationForAssessment } from '../../../src/change-requests/core/doer-reviewer/completion-authorizations.js';
import {
  completionBindingOf,
  planStepCompletion,
} from '../../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { settledCompletion } from '../../../src/change-requests/core/doer-reviewer/completion-settlements.js';
import { appliedCompletionEvidenceRefs } from '../../../src/change-requests/core/review-protocol/completion-acceptance.js';
import { legacyAcceptedCompletions } from '../../../src/change-requests/core/review-protocol/legacy-completion-acceptance.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';

const binding = completionBindingOf({
  conditionSetRevision: 'completion-v1',
  generation: 0,
  deliveries: [{ level: 'developer', recordId: 'dev-1' }],
  deliveryDigests: [{ recordId: 'dev-1', digest: 'saved-payload' }],
  planRevision: 'plan-1',
  tree: 'phase-tree',
});
function blocked(
  transition: 'close_phase' | 'approve_aggregate',
  over: Partial<CompletionBinding> = {},
) {
  return planStepCompletion({
    transition,
    targetAttempt: transition === 'close_phase' ? 'closer-1' : 'aggregate-1',
    binding: { ...binding, ...over },
    level: 'developer',
    recordId: 'dev-1',
    sourceRevision: 'plan-1',
    steps: [{ step: 'S1', status: 'blocked', note: 'Hardware unavailable' }],
    permittedWork: [],
    requireBinding: true,
  });
}
function acceptance() {
  const assessment = blocked('close_phase');
  const authorization = authorizationForAssessment({
    id: 'acceptance-1',
    actor: 'ada',
    reason: 'Accept hardware gap',
    kind: 'closer_acceptance',
    generation: 0,
    recordId: 'closer-1',
    assessment,
  });
  if (authorization === null) throw new Error('fixture grant absent');
  return { assessment, authorization };
}

describe('applied source acceptance, separate from new transition authority', () => {
  it('settles an unchanged historical phase and retains original failed evidence and authorization', () => {
    const receipt = acceptance();
    const current = blocked('approve_aggregate', { tree: 'resulting-whole-tree' });
    const result = settledCompletion(current, [receipt]);
    expect(result).toMatchObject({
      eligible: true,
      authorizations: [],
      evidence: [{ state: 'not_applicable' }],
      settlements: [
        {
          authorization: receipt.authorization,
          originalEvidence: { state: 'failed', reason: 'Hardware unavailable' },
        },
      ],
    });
    expect(receipt.assessment.evidence?.[0]?.state).toBe('failed');
    expect(settledCompletion(result, [receipt])).toEqual(result);
  });
  it.each([
    { generation: 1 },
    { conditionSetRevision: 'changed-policy' },
    { deliveryDigests: [{ recordId: 'dev-1', digest: 'different-payload' }] },
  ])('cannot inherit acceptance after an input changes: %j', (over) => {
    expect(settledCompletion(blocked('approve_aggregate', over), [acceptance()]).eligible).toBe(
      false,
    );
  });
  it('does not treat an unrelated target or a submission waiver as a closer acceptance', () => {
    const receipt = acceptance();
    const current = blocked('approve_aggregate');
    expect(
      settledCompletion(current, [
        {
          ...receipt,
          authorization: { ...receipt.authorization, targetAttempt: 'another-attempt' },
        },
      ]).eligible,
    ).toBe(false);
    expect(
      settledCompletion(current, [
        { ...receipt, authorization: { ...receipt.authorization, kind: 'check_waiver' } },
      ]).eligible,
    ).toBe(false);
  });
  it('recognizes only an applied legacy closer control over the same active accepted phase', () => {
    const state = createCrState({
      crId: 'cr-1',
      phases: [
        { id: 'phase-1', number: 1, name: 'Phase one', description: null, status: 'completed' },
      ],
      steps: {
        'cr/implementation': {
          stepIndex: 0,
          kind: 'child_workflow',
          statusOnEntry: 'implementation',
          activityType: null,
          status: 'success',
          cycle: 1,
        },
        'phase:phase-1/close': {
          stepIndex: 0,
          kind: 'activity',
          statusOnEntry: 'implementation',
          activityType: 'legacy_closer',
          status: 'success',
          cycle: 1,
          overrideRef: { kind: 'produced_document', id: 'old-control' },
        },
      },
    });
    const old = {
      recordId: 'dev-1',
      phaseId: 'phase-1',
      output: {
        shape: 'structured',
        contractId: 'developer@1',
        payload: { steps: [{ step: 'S1', status: 'blocked', note: 'Hardware unavailable' }] },
      },
    };
    const reads = {
      levelDoers: new Set(['developer']),
      deliveries: new Map(),
      aggregate: { level: 'developer', producer: 'developer', phases: [old], fix: null },
    };
    const accepted = legacyAcceptedCompletions(
      state,
      'old-control',
      { by: 'ada', reason: 'Carry on' },
      reads,
    );
    expect(accepted).toHaveLength(1);
    expect(appliedCompletionEvidenceRefs(state)).toEqual([
      { kind: 'produced_document', id: 'old-control' },
    ]);
    const result = settledCompletion(
      blocked('approve_aggregate', { deliveries: [], deliveryDigests: [] }),
      accepted,
    );
    expect(result).toMatchObject({
      eligible: true,
      settlements: [
        {
          authorization: null,
          sourceAssessmentDigest: null,
          legacyControl: { targetAttempt: null },
        },
      ],
    });
    const step = state.steps['phase:phase-1/close'];
    if (step === undefined) throw new Error('fixture step');
    delete step.overrideRef;
    expect(
      legacyAcceptedCompletions(state, 'old-control', { by: 'ada', reason: 'Carry on' }, reads),
    ).toEqual([]);
  });
});
