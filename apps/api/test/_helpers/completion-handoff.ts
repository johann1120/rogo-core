import type { CompletionHandoff } from '@rogo/api-schemas';
import { assessCompletion } from '../../src/change-requests/core/doer-reviewer/completion-assessment.js';
import {
  completionBindingOf,
  planStepCompletion,
} from '../../src/change-requests/core/doer-reviewer/completion-facts.js';
import { completionReviewReasons } from '../../src/change-requests/core/doer-reviewer/completion-review-reasons.js';
import { payloadDigest } from '../../src/shared/core/domain/content-digest.js';

export function completionHandoffFor(recordId: string, payload: unknown): CompletionHandoff {
  const binding = completionBindingOf({
    generation: 0,
    conditionSetRevision: 'completion-v1',
    deliveries: [{ level: 'architect', recordId }],
    deliveryDigests: [{ recordId, digest: payloadDigest(payload) }],
  });
  return {
    kind: 'handoff_incomplete',
    assessment: assessCompletion({
      transition: 'finish_attempt',
      targetAttempt: recordId,
      binding,
      conditions: [
        {
          id: 'verification:fixture',
          source: { kind: 'verification', id: 'fixture', revision: 'execution-1' },
          owner: { level: 'architect', recordId, capability: 'environment_recovery' },
          transitions: ['finish_attempt'],
          proof: 'execution',
          enforcement: 'mandatory',
          admission: 'existing',
          unknown: 'block',
          permittedWork: [],
        },
      ],
      evidence: [
        {
          conditionId: 'verification:fixture',
          sourceRecordId: recordId,
          receiptId: 'execution-1',
          state: 'failed',
          attribution: 'environment',
          reason: 'The immutable base lacks the executable',
          binding,
        },
      ],
      authorizations: [],
    }),
  };
}

/** An actual prepared mandatory status condition, separate from model domain findings. */
export function blockedReviewCompletionReasons() {
  return completionReviewReasons([
    planStepCompletion({
      transition: 'approve_delivery',
      targetAttempt: 'review-1',
      binding: completionBindingOf({
        generation: 0,
        conditionSetRevision: 'completion-v1',
        deliveries: [{ level: 'developer', recordId: 'developer-1' }],
        deliveryDigests: [{ recordId: 'developer-1', digest: 'accepted-payload' }],
        planRevision: 'plan-1',
      }),
      level: 'developer',
      recordId: 'developer-1',
      sourceRevision: 'plan-1',
      steps: [{ step: 'S1', status: 'blocked', note: 'Requested hardware unavailable' }],
      permittedWork: [],
    }),
  ]);
}
