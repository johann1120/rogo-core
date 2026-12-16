// The Providers page's rate conversion (CR-14): per 1M tokens on the page, per token on the wire,
// by an exact six-place shift — round trips exact, a blank field null and an entered 0 zero, too
// many decimals or too large refused.

import { describe, expect, it } from 'vitest';

import { perMillionOf, perTokenOf } from './ratePerMillion';

describe('perTokenOf', () => {
  it('shifts six places exactly', () => {
    expect(perTokenOf('2')).toEqual({ ok: true, value: '0.000002' });
    expect(perTokenOf('0.1')).toEqual({ ok: true, value: '0.0000001' });
    expect(perTokenOf('0.3')).toEqual({ ok: true, value: '0.0000003' });
    expect(perTokenOf('15')).toEqual({ ok: true, value: '0.000015' });
    expect(perTokenOf('1500')).toEqual({ ok: true, value: '0.0015' });
    expect(perTokenOf('0.000001')).toEqual({ ok: true, value: '0.000000000001' });
    expect(perTokenOf('1000000000')).toEqual({ ok: true, value: '1000' });
    expect(perTokenOf(' 2.50 ')).toEqual({ ok: true, value: '0.0000025' });
  });

  it('reads blank as no rate, and an entered 0 as zero', () => {
    expect(perTokenOf('')).toEqual({ ok: true, value: null });
    expect(perTokenOf('   ')).toEqual({ ok: true, value: null });
    expect(perTokenOf('0')).toEqual({ ok: true, value: '0' });
    expect(perTokenOf('0.000')).toEqual({ ok: true, value: '0' });
  });

  it('refuses more than six decimals, a sign, an exponent, words and over the bound', () => {
    for (const typed of ['0.0000001', '-1', '+1', '1e3', 'two', '1,5', '1000000000.000001']) {
      expect(perTokenOf(typed).ok, typed).toBe(false);
    }
  });
});

describe('perMillionOf', () => {
  it('shows a per-token rate per 1M tokens, exactly', () => {
    expect(perMillionOf('0.000002')).toBe('2');
    expect(perMillionOf('0.0000001')).toBe('0.1');
    expect(perMillionOf('0.00000001')).toBe('0.01');
    expect(perMillionOf('0.000000000001')).toBe('0.000001');
    expect(perMillionOf('0')).toBe('0');
    expect(perMillionOf('1000')).toBe('1000000000');
  });

  it('round-trips every per-1M value of up to six decimals', () => {
    for (const typed of ['2', '0.1', '0.3', '10', '0.123456', '999999.999999', '0']) {
      const converted = perTokenOf(typed);
      if (!converted.ok || converted.value === null) throw new Error(typed);
      expect(perMillionOf(converted.value)).toBe(typed);
    }
  });
});
