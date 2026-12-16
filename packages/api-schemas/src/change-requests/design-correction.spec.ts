import { describe, expect, it } from 'vitest';

import { correctionExecutionSchema, deliveryReferenceSchema } from './design-correction.js';

const REFERENCE = {
  stepKey: 'cr/solution_design',
  activityType: 'solution_architect',
  recordId: 'rec-1',
  payloadDigest: 'p1',
  ledgerDigest: null,
};

describe('deliveryReferenceSchema — one exact accepted delivery, by reference', () => {
  it('reads a reference, its ledger digest a text or null, unknown keys dropped', () => {
    expect(deliveryReferenceSchema.parse({ ...REFERENCE, extra: true })).toEqual(REFERENCE);
    expect(deliveryReferenceSchema.parse({ ...REFERENCE, ledgerDigest: 'l1' })).toEqual({
      ...REFERENCE,
      ledgerDigest: 'l1',
    });
  });

  it('refuses a missing, empty or over-long field', () => {
    const missing = Object.fromEntries(
      Object.entries(REFERENCE).filter(([key]) => key !== 'recordId'),
    );
    expect(deliveryReferenceSchema.safeParse(missing).success).toBe(false);
    expect(deliveryReferenceSchema.safeParse({ ...REFERENCE, stepKey: '' }).success).toBe(false);
    expect(
      deliveryReferenceSchema.safeParse({ ...REFERENCE, payloadDigest: 'x'.repeat(4097) }).success,
    ).toBe(false);
    expect(deliveryReferenceSchema.safeParse({ ...REFERENCE, ledgerDigest: '' }).success).toBe(
      false,
    );
    expect(
      deliveryReferenceSchema.safeParse({ ...REFERENCE, ledgerDigest: undefined }).success,
    ).toBe(false);
  });

  it('a correction execution is its operation key and the reference it corrects from', () => {
    expect(correctionExecutionSchema.parse({ operationKey: 'k', base: REFERENCE })).toEqual({
      operationKey: 'k',
      base: REFERENCE,
    });
    expect(correctionExecutionSchema.safeParse({ operationKey: '', base: REFERENCE }).success).toBe(
      false,
    );
  });
});
