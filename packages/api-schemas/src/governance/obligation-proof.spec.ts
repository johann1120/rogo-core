import { describe, expect, it } from 'vitest';
import { hasObligationEvidence, obligationProof, reviewedDeliveryFor } from './obligation-proof.js';

describe('obligation proof across activities', () => {
  const delivery = {
    activityType: 'author',
    stepKey: 'cr/design',
    recordId: 'v0',
    payloadDigest: 'first',
    ledgerDigest: 'same',
  };
  it('binds a review only to the version it saw, even if a later one has the same ledger', () => {
    expect(reviewedDeliveryFor({ reviewedDeliveries: [delivery] }, 'author')).toEqual(delivery);
    expect(
      reviewedDeliveryFor(
        { reviewedDeliveries: [delivery, { ...delivery, recordId: 'v1' }] },
        'author',
      ),
    ).toBeNull();
    expect(reviewedDeliveryFor({ reviewedDeliveries: [{}] }, 'author')).toBeNull();
    expect(reviewedDeliveryFor({ reviewedDeliveries: [delivery] }, 'other')).toBeNull();
    expect(reviewedDeliveryFor({}, 'author')).toBeUndefined();
  });
  it('keeps the answer, proof and independent assessment distinct', () => {
    const input = {
      level: 'must',
      answer: 'holds',
      evidence: hasObligationEvidence({ locator: ' ', locators: [' '] }),
      assessments: [],
    } as const;
    expect(obligationProof(input)).toEqual({
      answerOwed: true,
      answered: true,
      evidenceOwed: true,
      evidenceSupplied: false,
      reviewOwed: true,
      assessment: null,
    });
    expect(
      obligationProof({
        ...input,
        evidence: hasObligationEvidence({ locators: ['src/a.ts:1'] }),
        assessments: ['confirmed', 'disputed'],
      }),
    ).toMatchObject({ assessment: 'disputed', evidenceSupplied: true });
    expect(obligationProof({ ...input, answer: 'not_applicable' })).toMatchObject({
      answered: true,
      evidenceOwed: false,
      reviewOwed: true,
    });
    expect(obligationProof({ ...input, evidenceKind: 'none' }).evidenceOwed).toBe(false);
    expect(obligationProof({ ...input, level: 'non-blocking' }).reviewOwed).toBe(false);
    expect(obligationProof({ ...input, level: 'guideline' }).answerOwed).toBe(false);
  });
});
