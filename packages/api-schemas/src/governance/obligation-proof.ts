import { z } from 'zod';
import {
  type DeliveryReference,
  deliveryReferenceSchema,
} from '../change-requests/design-correction.js';
import type { DocumentEvidence } from './documents.js';
import { levelOwesAnswer, levelOwesAttestation, type ObligationLevel } from './obligations.js';

const references = z.array(deliveryReferenceSchema);

export function reviewedDeliveryFor(
  inputData: unknown,
  producer: string,
): DeliveryReference | null | undefined {
  if (!inputData || typeof inputData !== 'object' || !('reviewedDeliveries' in inputData))
    return undefined;
  const parsed = references.safeParse(inputData.reviewedDeliveries);
  if (!parsed.success) return null;
  const matching = parsed.data.filter((ref) => ref.activityType === producer);
  return matching.length === 1 ? matching[0] : null;
}

export function hasObligationEvidence(
  answer: {
    locator?: string | null | undefined;
    locators?: readonly string[] | undefined;
  } | null,
): boolean {
  return (
    !!answer?.locator?.trim() || !!answer?.locators?.some((locator) => locator.trim().length > 0)
  );
}

export function obligationProof(input: {
  level: ObligationLevel;
  answer: string | null;
  evidence: boolean;
  evidenceKind?: DocumentEvidence | null | undefined;
  assessments: readonly string[];
}) {
  const answerOwed = levelOwesAnswer(input.level);
  const evidenceOwed = answerOwed && input.answer === 'holds' && input.evidenceKind !== 'none';
  const confirmed = input.assessments.includes('confirmed') ? ('confirmed' as const) : null;
  const assessment = input.assessments.includes('disputed') ? ('disputed' as const) : confirmed;
  return {
    answerOwed,
    answered: answerOwed && !!input.answer,
    evidenceOwed,
    evidenceSupplied: evidenceOwed && input.evidence,
    reviewOwed: levelOwesAttestation(input.level),
    assessment,
  };
}
