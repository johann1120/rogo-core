// A reviewer consumes prepared source facts. Changed dependencies make the saved receipt unknown.
import type { CompletionAssessment, CompletionAssessmentInput } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { developerLevel } from '../activities/developer/level.js';
import {
  assessCompletion,
  reassessCompletion,
  sameCompletionBinding,
} from '../doer-reviewer/completion-assessment.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
} from '../doer-reviewer/completion-facts.js';
import { completionSourceReceipt } from '../doer-reviewer/completion-source-receipts.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import { scopeCompletion } from '../doer-reviewer/scope-completion.js';
import { currentFunctionalAreaList } from '../domain/functional-area-list.js';
import { exactPhaseOutputs, type UpstreamDelivery } from '../domain/prior-output.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import type { GateContextInput } from '../structured-contract/contract.js';
import { changeBaseOf } from './change-tree-facts.js';
import { scopeAuthorityRevision } from './scope-authority.js';

export type ScopeReviewInput = Pick<
  GateContextInput,
  | 'changeRequestId'
  | 'worktreePath'
  | 'crDocsDir'
  | 'activityRecordId'
  | 'phaseId'
  | 'planPhaseId'
  | 'upstream'
  | 'generation'
  | 'completionPolicy'
>;

export async function scopeCompletionForReview(
  input: ScopeReviewInput,
  aggregate = false,
): Promise<CompletionAssessment | null> {
  if (input.completionPolicy?.sources.includes('scope') !== true) return null;
  const transition = aggregate ? 'approve_aggregate' : 'approve_delivery';
  let source: UpstreamDelivery | undefined;
  try {
    source = await sourceOf(input, aggregate);
    if (source === undefined) throw new Error('The accepted scope delivery is unavailable');
    const receipt = completionSourceReceipt(source.output, 'scope');
    if (receipt === null) throw new Error('The accepted delivery has no saved scope receipt');
    const assessment = reassessCompletion(receipt, {
      transition,
      targetAttempt: input.activityRecordId,
    });
    if (assessment === null)
      throw new Error('The saved scope receipt has no readable source facts');
    const current = await scopeReceiptCurrent(input, source, assessment);
    return current
      ? assessment
      : unavailable(
          assessment,
          'The scope authority or delivered inputs changed after this receipt',
        );
  } catch (error) {
    return missingReceipt(input, source, transition, errorMessage(error));
  }
}

async function sourceOf(
  input: ScopeReviewInput,
  aggregate: boolean,
): Promise<UpstreamDelivery | undefined> {
  if (!aggregate) return input.upstream?.deliveries.get(developerLevel.doer);
  const sources = input.upstream?.aggregate;
  if (sources === undefined) return undefined;
  if (sources.fix !== null) return sources.fix;
  const phases = await getPhaseService().findByCrId(input.changeRequestId);
  const outputs = exactPhaseOutputs(
    sources,
    phases.map((phase) => ({ phaseId: phase.id, phaseNumber: phase.phaseNumber })),
  );
  return outputs.toSorted((a, b) => b.phaseNumber - a.phaseNumber)[0];
}

async function scopeReceiptCurrent(
  input: ScopeReviewInput,
  source: UpstreamDelivery,
  receipt: CompletionAssessment,
): Promise<boolean> {
  const delivery = readDoerDelivery(source.output);
  if (!receipt.binding.deliveries.some((ref) => ref.recordId === source.recordId)) return false;
  const currentDigests = new Map(
    completionDeliveryDigests(input.upstream).map((entry) => [entry.recordId, entry.digest]),
  );
  currentDigests.set(source.recordId, delivery.delivered.payloadDigest ?? 'unreadable');
  const currentBinding = {
    ...receipt.binding,
    generation: input.generation ?? null,
    conditionSetRevision: input.completionPolicy?.revision ?? null,
    tree: delivery.delivered.deliveredTree,
    treeExclusion: delivery.delivered.treeExclusion,
    deliveryDigests: (receipt.binding.deliveryDigests ?? []).map((entry) => ({
      ...entry,
      digest: currentDigests.get(entry.recordId) ?? 'unreadable',
    })),
  };
  if (!sameCompletionBinding(receipt.binding, currentBinding)) return false;
  const cr = await getChangeRequestService().findById(input.changeRequestId);
  if (cr === null) return false;
  const [list, base] = await Promise.all([
    currentFunctionalAreaList(cr.id),
    changeBaseOf(cr, getGitService()),
  ]);
  const revision = scopeAuthorityRevision(list, base);
  return (receipt.conditions ?? [])
    .filter((condition) => condition.id.startsWith('scope.functional_area:'))
    .every((condition) => condition.source.revision === revision);
}

function unavailable(receipt: CompletionAssessment, reason: string): CompletionAssessment {
  return assessCompletion({
    transition: receipt.transition,
    targetAttempt: receipt.targetAttempt,
    binding: receipt.binding,
    conditions: receipt.conditions ?? [],
    evidence: (receipt.evidence ?? []).map((fact) => ({ ...fact, state: 'unavailable', reason })),
    authorizations: [],
  });
}

function missingReceipt(
  input: ScopeReviewInput,
  source: UpstreamDelivery | undefined,
  transition: CompletionAssessmentInput['transition'],
  reason: string,
): CompletionAssessment {
  const delivery = source === undefined ? null : readDoerDelivery(source.output);
  const recordId = source?.recordId ?? input.activityRecordId;
  return scopeCompletion({
    transition,
    targetAttempt: input.activityRecordId,
    level: developerLevel.id,
    recordId,
    binding: completionBindingOf({
      generation: input.generation ?? null,
      conditionSetRevision: input.completionPolicy?.revision ?? null,
      deliveries: [...(delivery?.upstream ?? []), { level: developerLevel.id, recordId }],
      deliveryDigests: completionDeliveryDigests(input.upstream),
      planRevision: null,
    }),
    plannedPaths: null,
    phasePaths: null,
    planRevision: null,
    areaRevision: 'unavailable',
    areaEntries: [],
    aggregate: transition === 'approve_aggregate',
    functionalAreas: { kind: 'failed', reason },
  });
}
