import { randomUUID } from 'node:crypto';
import { isRecord } from '@rogo/api-schemas/primitives';
import { getCrEvidence, type ICrEvidence } from '../../ports/CrEvidence.port.js';
import { CrProjectionConflictError } from '../../ports/CrStateProjection.port.js';
import { getCrStore } from '../../ports/CrStore.port.js';

const CLAIM_KIND = 'review_evidence_claim';
const BODY_KIND = 'review_evidence';

export interface ReviewEvidenceHeld {
  claimed: boolean;
  evidenceId: string | null;
  body: Record<string, unknown> | null;
}

export interface ReviewEvidenceStore {
  held(deliveryId: string): Promise<ReviewEvidenceHeld>;
  claim(deliveryId: string, attemptId: string): Promise<string | null>;
  save(deliveryId: string, claimId: string, body: Record<string, unknown>): Promise<string>;
}

function claimKey(deliveryId: string) {
  return `review-evidence-claim:${deliveryId}`;
}

function bodyKey(deliveryId: string) {
  return `review-evidence:${deliveryId}`;
}

export function reviewEvidenceStore(
  changeRequestId: string,
  generation: number,
  evidence: ICrEvidence = getCrEvidence(),
): ReviewEvidenceStore {
  const find = (key: string) => evidence.findByKey(changeRequestId, generation, key);
  return {
    async held(deliveryId) {
      const claim = await find(claimKey(deliveryId));
      if (claim === null) return { claimed: false, evidenceId: null, body: null };
      const body = await find(bodyKey(deliveryId));
      return { claimed: true, evidenceId: body?.id ?? null, body: body?.payload ?? null };
    },
    async claim(deliveryId, attemptId) {
      const claimId = randomUUID();
      try {
        await evidence.save({
          changeRequestId,
          generation,
          key: claimKey(deliveryId),
          kind: CLAIM_KIND,
          payload: { deliveryId, attemptId, claimId },
        });
        return claimId;
      } catch (error) {
        if (error instanceof CrProjectionConflictError) return null;
        throw error;
      }
    },
    async save(deliveryId, claimId, body) {
      const claim = await find(claimKey(deliveryId));
      if (claim?.payload['claimId'] !== claimId)
        throw new Error('Review evidence is saved only by the claim that reserved it');
      const saved = await evidence.save({
        changeRequestId,
        generation,
        key: bodyKey(deliveryId),
        kind: BODY_KIND,
        payload: body,
      });
      return saved.id;
    },
  };
}

export async function reviewEvidenceStoreFor(
  changeRequestId: string,
): Promise<ReviewEvidenceStore> {
  const read = await getCrStore().read(changeRequestId);
  if (read === null) throw new Error('Missing evidence change request');
  return reviewEvidenceStore(changeRequestId, read.generation);
}

export async function readAttemptReviewEvidence(
  changeRequestId: string,
  attemptId: string,
): Promise<Record<string, unknown> | null> {
  const attempt = await getCrStore().attempts.get(attemptId);
  if (attempt?.changeRequestId !== changeRequestId) return null;
  const summary = attempt.inputData?.['reviewEvidence'];
  const evidenceId = isRecord(summary) ? summary['evidenceId'] : null;
  if (typeof evidenceId !== 'string') return null;
  const read = await getCrStore().read(changeRequestId);
  const entry = read?.view.evidence?.find((one) => one.id === evidenceId);
  if (entry?.kind !== BODY_KIND) return null;
  return getCrEvidence().load(changeRequestId, evidenceId);
}
