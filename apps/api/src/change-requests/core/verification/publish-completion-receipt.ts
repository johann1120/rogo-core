// Publish only a reference to a durably saved managed receipt, against the same CR generation.
import type { CompletionAssessment, CompletionDeclaration } from '@rogo/api-schemas';
import { CompletionAuthorizationStaleError } from '../doer-reviewer/completion-authorizations.js';
import { readCompletionSourceReceipt } from '../doer-reviewer/completion-source-receipts.js';
import { readDelivery, recordCompletion } from '../doer-reviewer/delivery.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import {
  CrAttemptWriteConflictError,
  CrGenerationMismatchError,
  CrStoreMissingError,
} from '../ports/CrStore.port.js';
import { deliveryProofMatches } from './delivery-proof-identity.js';
import { ownsManagedExecutionReceipt } from './execution-receipt.js';

export async function publishManagedCompletionReceipt(
  store: ICrStore,
  input: {
    changeRequestId: string;
    activityRecordId: string;
    generation?: number;
    completionPolicy?: CompletionDeclaration;
  },
): Promise<void> {
  if (input.generation === undefined || input.completionPolicy === undefined) return;
  const record = await store.attempts.get(input.activityRecordId);
  const receipt = readCompletionSourceReceipt(record?.outputData, 'verification');
  if (
    receipt.outcome !== 'saved' ||
    !ownsManagedExecutionReceipt(receipt.assessment, input.activityRecordId)
  )
    return;
  const current = await store.read(input.changeRequestId);
  if (current === null) throw new CrStoreMissingError(input.changeRequestId);
  if (current.generation !== input.generation)
    throw new CrGenerationMismatchError(
      input.changeRequestId,
      input.generation,
      current.generation,
    );
  if (record?.changeRequestId !== input.changeRequestId)
    throw new CompletionAuthorizationStaleError();
  if (!['success', 'failed', 'blocked'].includes(record.status) || record.completedAt === null)
    throw new CompletionAuthorizationStaleError();
  const assessment = receipt.assessment;
  if (
    assessment.targetAttempt !== input.activityRecordId ||
    assessment.binding.generation !== input.generation ||
    assessment.binding.conditionSetRevision !== input.completionPolicy.revision
  )
    throw new CompletionAuthorizationStaleError();
  for (const source of assessment.binding.deliveryDigests ?? []) {
    const producer = await store.attempts.get(source.recordId);
    if (
      producer?.changeRequestId !== input.changeRequestId ||
      !deliveryProofMatches(producer.outputData, source.digest)
    )
      throw new CompletionAuthorizationStaleError();
  }
  const level = assessment.conditions?.[0]?.owner.level;
  if (level === undefined) return;
  const producers = assessment.binding.deliveries.filter((ref) => ref.level === level);
  for (const producer of producers) {
    // A self-owned final-fix verifier already saves its receipt locally; never form a cycle.
    if (producer.recordId === record.id) continue;
    await publishReference(store, input, assessment, producer.recordId);
  }
}

async function publishReference(
  store: ICrStore,
  input: { changeRequestId: string; activityRecordId: string; generation?: number },
  assessment: CompletionAssessment,
  producerId: string,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const producer = await store.attempts.get(producerId);
    const expected = assessment.binding.deliveryDigests?.find(
      (source) => source.recordId === producerId,
    )?.digest;
    if (
      producer?.changeRequestId !== input.changeRequestId ||
      producer.outputData === null ||
      expected === undefined ||
      !deliveryProofMatches(producer.outputData, expected) ||
      input.generation === undefined
    )
      throw new CompletionAuthorizationStaleError();
    const part = readDelivery(producer.outputData).completion;
    const existing = part?.externalSourceAssessments?.find(
      (source) => source.source === 'verification',
    );
    if (
      existing?.recordId === input.activityRecordId &&
      existing.inputDigest === assessment.inputDigest
    )
      return;
    const output = recordCompletion(producer.outputData, {
      assessments: [],
      ...(part?.handoff === undefined ? {} : { handoff: part.handoff }),
      externalSourceAssessments: [
        {
          source: 'verification',
          recordId: input.activityRecordId,
          inputDigest: assessment.inputDigest,
        },
      ],
    });
    try {
      await store.attempts.update(
        producerId,
        { outputData: output },
        {
          crId: input.changeRequestId,
          generation: input.generation,
          outputData: producer.outputData,
        },
      );
      return;
    } catch (error) {
      if (!(error instanceof CrAttemptWriteConflictError) || attempt === 2) throw error;
    }
  }
}
