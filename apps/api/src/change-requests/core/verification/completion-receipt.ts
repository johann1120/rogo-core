// Current receipt selection and staleness are shared by phase and final consumers.
import type { CompletionAssessment, CompletionTransition } from '@rogo/api-schemas';
import { assessCompletion, reassessCompletion } from '../doer-reviewer/completion-assessment.js';
import { CompletionAuthorizationStaleError } from '../doer-reviewer/completion-authorizations.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
} from '../doer-reviewer/completion-facts.js';
import {
  type CompletionSourceRead,
  readCompletionSourceReceipt,
} from '../doer-reviewer/completion-source-receipts.js';
import { readDelivery, readDoerDelivery } from '../doer-reviewer/delivery.js';
import type { UpstreamDelivery, UpstreamReads } from '../domain/prior-output.js';
import { findCrStore } from '../ports/CrStore.port.js';
import type { DeliveredTreeTarget } from '../review-protocol/delivered-tree.js';
import { revalidateCompletionAssessment, revalidateRunCompletion } from './completion-binding.js';
import { deliveryProofMatches } from './delivery-proof-identity.js';
import { ownsManagedExecutionReceipt } from './execution-receipt.js';

export async function currentVerificationCompletion(input: {
  target?: DeliveredTreeTarget;
  changeRequestId?: string;
  source: UpstreamDelivery | undefined;
  upstream: UpstreamReads | undefined;
  generation: number | null;
  revision: string;
  transition: CompletionTransition;
  targetAttempt: string;
}): Promise<CompletionAssessment | null> {
  const read = readCompletionSourceReceipt(input.source?.output, 'verification');
  const external = read.outcome === 'external' ? await externalReceipt(input, read) : null;
  if (external !== null && 'reason' in external)
    return missingCurrentReceipt(input, external.reason);
  const saved = read.outcome === 'saved' ? read.assessment : (external?.assessment ?? null);
  // Compatibility: before current receipts, only an explicit retained handoff represented this proof.
  const retained = readDelivery(input.source?.output).completion?.handoff?.assessment;
  const selected =
    saved ??
    (retained?.conditions?.some((condition) => condition.source.kind === 'verification') === true
      ? retained
      : null);
  if (selected === null) {
    const part = readDelivery(input.source?.output).completion;
    // Named compatibility: a delivery predating the common part recorded no current execution receipt.
    if (part === undefined) return null;
    return missingCurrentReceipt(
      input,
      part === null
        ? 'The current execution receipt is unreadable'
        : 'The current delivery has no execution receipt',
    );
  }
  if (
    input.source !== undefined &&
    !deliveryProofMatches(
      input.source.output,
      readDoerDelivery(input.source.output).delivered.payloadDigest,
    )
  )
    return missingCurrentReceipt(
      input,
      'The execution receipt producer payload no longer matches its saved identity',
    );
  const assessment = reassessCompletion(selected, {
    transition: input.transition,
    targetAttempt: input.targetAttempt,
  });
  if (assessment === null)
    return missingCurrentReceipt(
      input,
      'The selected execution receipt has no source facts to revalidate',
    );
  const digests = new Map(
    completionDeliveryDigests(input.upstream).map((entry) => [entry.recordId, entry.digest]),
  );
  if (input.source !== undefined)
    digests.set(
      input.source.recordId,
      readDoerDelivery(input.source.output).delivered.payloadDigest ?? 'unreadable',
    );
  const current = await revalidateCompletionAssessment(assessment, () => {
    if (assessment.binding.generation !== input.generation)
      throw new CompletionAuthorizationStaleError('The change request generation changed');
    if (assessment.binding.conditionSetRevision !== input.revision)
      throw new CompletionAuthorizationStaleError('The completion conditions changed');
    if (
      (assessment.binding.deliveryDigests ?? []).some(
        (entry) => digests.get(entry.recordId) !== entry.digest,
      )
    )
      throw new CompletionAuthorizationStaleError('The delivery or its upstream inputs changed');
    return Promise.resolve();
  });
  return input.target === undefined || current !== assessment
    ? current
    : revalidateRunCompletion(current, input.target);
}

async function externalReceipt(
  input: Parameters<typeof currentVerificationCompletion>[0],
  read: Extract<CompletionSourceRead, { outcome: 'external' }>,
): Promise<{ assessment: CompletionAssessment } | { reason: string }> {
  const crId = input.changeRequestId ?? input.target?.changeRequestId;
  const store = findCrStore();
  if (crId === undefined || store === undefined)
    return { reason: 'The exact managed execution receipt cannot be read' };
  const reference = read.reference;
  if (reference.recordId === input.source?.recordId)
    return { reason: 'An execution receipt cannot reference itself' };
  const [current, record] = await Promise.all([
    store.read(crId),
    store.attempts.get(reference.recordId),
  ]);
  if (current === null || input.generation === null || current.generation !== input.generation)
    return { reason: 'The managed receipt belongs to another CR generation' };
  if (
    record?.changeRequestId !== crId ||
    !['success', 'failed', 'blocked'].includes(record.status) ||
    record.completedAt === null
  )
    return { reason: 'The exact managed execution receipt is missing, foreign or unfinished' };
  const selected = readCompletionSourceReceipt(record.outputData, 'verification');
  if (
    selected.outcome !== 'saved' ||
    selected.assessment.inputDigest !== reference.inputDigest ||
    !ownsManagedExecutionReceipt(selected.assessment, reference.recordId)
  )
    return { reason: 'The referenced managed execution receipt is no longer the selected proof' };
  const source = input.source;
  if (
    source === undefined ||
    !(selected.assessment.binding.deliveryDigests ?? []).some(
      (entry) =>
        entry.recordId === source.recordId &&
        entry.digest === readDoerDelivery(source.output).delivered.payloadDigest,
    )
  )
    return { reason: 'The managed execution receipt belongs to another delivered candidate' };
  return { assessment: selected.assessment };
}

function missingCurrentReceipt(
  input: Parameters<typeof currentVerificationCompletion>[0],
  reason: string,
): CompletionAssessment {
  const delivery = readDoerDelivery(input.source?.output);
  const recordId = input.source?.recordId ?? null;
  const level = delivery.identity.levelId ?? 'unavailable';
  const id = `verification.source@${recordId ?? 'unbound'}`;
  const binding = completionBindingOf({
    generation: input.generation,
    conditionSetRevision: input.revision,
    deliveries: [...delivery.upstream, ...(recordId === null ? [] : [{ level, recordId }])],
    deliveryDigests: completionDeliveryDigests(input.upstream),
    tree: delivery.delivered.deliveredTree,
    treeExclusion: delivery.delivered.treeExclusion,
  });
  return assessCompletion({
    transition: input.transition,
    targetAttempt: input.targetAttempt,
    binding,
    authorizations: [],
    conditions: [
      {
        id,
        source: { kind: 'verification', id: 'current_execution_receipt', revision: 'unavailable' },
        owner: { level, recordId, capability: 'environment_recovery' },
        transitions: ['finish_attempt', 'approve_delivery', 'close_phase', 'approve_aggregate'],
        proof: 'execution',
        enforcement: 'mandatory',
        admission: 'existing',
        unknown: 'block',
        permittedWork: [],
        requiresInputIdentity: true,
      },
    ],
    evidence: [
      {
        conditionId: id,
        sourceRecordId: recordId,
        receiptId: null,
        state: 'unavailable',
        attribution: 'unknown',
        reason,
        binding,
      },
    ],
  });
}
