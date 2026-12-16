// The exact accepted fix retains the failed-list authority its producer was given.
import {
  DEVELOPER_DELIVERY,
  documentConformanceSchema,
  failedEntrySchema,
} from '@rogo/api-schemas';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';
import type { UpstreamReads } from '../../domain/prior-output.js';
import { findCrStore } from '../../ports/CrStore.port.js';
import { failedBoundsOf, failedListIn } from '../../review-protocol/revise-run.js';
import { deliveryProofMatches } from '../../verification/delivery-proof-identity.js';
import { developerProtocol } from './review-protocol.js';
import { storedFileChangesSchema } from './schema.js';

export async function acceptedFinalFixWork(input: {
  readonly changeRequestId: string;
  readonly upstreamRead?: UpstreamReads;
}): Promise<string[]> {
  const aggregate = input.upstreamRead?.aggregate;
  const fix = aggregate?.fix;
  const store = findCrStore();
  if (fix == null || store === undefined) return [];
  const record = await store.attempts.get(fix.recordId);
  if (
    record?.changeRequestId !== input.changeRequestId ||
    record.phaseId !== null ||
    record.activityType !== aggregate?.producer ||
    record.status !== 'success' ||
    record.completedAt === null
  )
    return [];
  const handed = readDoerDelivery(fix.output, { extension: DEVELOPER_DELIVERY });
  const saved = readDoerDelivery(record.outputData, { extension: DEVELOPER_DELIVERY });
  if (
    !deliveryProofMatches(fix.output, handed.delivered.payloadDigest) ||
    !deliveryProofMatches(record.outputData, handed.delivered.payloadDigest) ||
    saved.identity.levelId !== aggregate.level ||
    !DEVELOPER_DELIVERY.contractIds.includes(saved.contractId ?? '')
  )
    return [];
  const payload = storedFileChangesSchema.safeParse(saved.payload);
  const answers = documentConformanceSchema.array().safeParse(saved.documentConformance);
  const failed = failedEntrySchema.array().safeParse(failedListIn(record.inputData));
  if (!payload.success || !answers.success || !failed.success) return [];
  return failedBoundsOf(developerProtocol, failed.data, payload.data, answers.data).work;
}
