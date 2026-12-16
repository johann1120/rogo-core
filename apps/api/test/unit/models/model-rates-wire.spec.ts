// The model-rates wire (CR-14, P2.S5): a rate is a canonical decimal string of at most 12
// decimals between 0 and 1000 USD per token; a save names every rate and nothing else — never who
// saved it or when; a clear names the model only. Zero and a null cache read are rates.

import {
  clearModelRateOverrideQuerySchema,
  modelRateIdSchema,
  modelRateRowSchema,
  setModelRateOverrideBodySchema,
  tokenRateSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

const BODY = {
  model: 'gpt-6.1-sol',
  prompt: '0.000002',
  completion: '0.00001',
  cacheRead: '0.0000001',
};

describe('tokenRateSchema', () => {
  it('accepts zero, whole numbers, 12 decimals and the 1000 bound', () => {
    for (const rate of ['0', '1', '0.000000000001', '0.5', '1000', '999.999999999999']) {
      expect(tokenRateSchema.safeParse(rate).success, rate).toBe(true);
    }
  });

  it('refuses numbers, exponents, signs, non-canonical forms, excess scale and over 1000', () => {
    for (const rate of [
      2e-6,
      '2e-6',
      '-0.1',
      '+1',
      '0.10',
      '00.1',
      '.5',
      '1.',
      '0.0000000000001',
      '1000.5',
      '1001',
      'NaN',
      'Infinity',
      '',
    ]) {
      expect(tokenRateSchema.safeParse(rate).success, String(rate)).toBe(false);
    }
  });
});

describe('modelRateIdSchema', () => {
  it('takes slashes and up to 200 characters, and refuses spaces, empty and longer ids', () => {
    expect(modelRateIdSchema.safeParse('openai/gpt-6.1-sol').success).toBe(true);
    expect(modelRateIdSchema.safeParse('x'.repeat(200)).success).toBe(true);
    expect(modelRateIdSchema.safeParse('x'.repeat(201)).success).toBe(false);
    expect(modelRateIdSchema.safeParse('').success).toBe(false);
    expect(modelRateIdSchema.safeParse('gpt 6').success).toBe(false);
  });
});

describe('setModelRateOverrideBodySchema', () => {
  it('accepts a complete body, a null cache read and zero rates', () => {
    expect(setModelRateOverrideBodySchema.safeParse(BODY).success).toBe(true);
    expect(
      setModelRateOverrideBodySchema.safeParse({ ...BODY, prompt: '0', cacheRead: null }).success,
    ).toBe(true);
  });

  it('refuses a missing rate, an unknown field, and an editor or time the caller supplies', () => {
    const partial = { model: BODY.model, prompt: BODY.prompt, completion: BODY.completion };
    expect(setModelRateOverrideBodySchema.safeParse(partial).success).toBe(false);
    for (const extra of [{ note: 'x' }, { updatedBy: 'someone' }, { updatedAt: '2026-11-03' }]) {
      expect(setModelRateOverrideBodySchema.safeParse({ ...BODY, ...extra }).success).toBe(false);
    }
  });

  it('refuses an invalid decimal or excessive scale in any rate', () => {
    for (const field of ['prompt', 'completion', 'cacheRead'] as const) {
      expect(setModelRateOverrideBodySchema.safeParse({ ...BODY, [field]: '1e-6' }).success).toBe(
        false,
      );
      expect(
        setModelRateOverrideBodySchema.safeParse({ ...BODY, [field]: '0.0000000000001' }).success,
      ).toBe(false);
    }
  });
});

describe('clearModelRateOverrideQuerySchema and the row', () => {
  it('a clear names the model and nothing else', () => {
    expect(clearModelRateOverrideQuerySchema.safeParse({ model: 'a/b' }).success).toBe(true);
    expect(clearModelRateOverrideQuerySchema.safeParse({ model: 'a/b', by: 'x' }).success).toBe(
      false,
    );
  });

  it('a row carries the unit usd_per_token', () => {
    const row = {
      model: 'gpt-6.1-sol',
      unit: 'usd_per_token',
      effective: null,
      origin: 'none',
      snapshot: null,
      override: null,
      needed: true,
    };
    expect(modelRateRowSchema.safeParse(row).success).toBe(true);
    expect(modelRateRowSchema.safeParse({ ...row, unit: 'usd_per_1m' }).success).toBe(false);
  });
});
