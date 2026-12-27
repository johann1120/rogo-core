import { readDeliveryPayloads } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { StepOutputRecord } from '../domain/activity-output.js';

export function reviewRevisionOf(submitted: unknown): Record<string, unknown> | undefined {
  if (!isRecord(submitted) || submitted['reviewAndDo'] !== true) return undefined;
  const revision = submitted['revision'];
  return isRecord(revision) ? revision : undefined;
}

export function submittedRevisionOf(revision: Record<string, unknown>): Record<string, unknown> {
  return { reviewAndDo: true, revision };
}

export function reviewRevisionRecord(
  contractId: string,
  revision: Record<string, unknown>,
): StepOutputRecord {
  return {
    shape: 'structured',
    summary: 'Revised for independent review',
    contractId,
    payload: revision,
    documents: [],
    reviewAndDo: true,
  };
}

export function isReviewRevision(output: unknown): boolean {
  return isRecord(output) && output['reviewAndDo'] === true;
}

export function readReviewRevision(output: unknown): Record<string, unknown> | undefined {
  if (!isReviewRevision(output)) return undefined;
  const payload = readDeliveryPayloads(output, 'reviewer').payloads.stored;
  return isRecord(payload) ? payload : undefined;
}
