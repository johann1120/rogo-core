// tokens-and-cost-everywhere 6.5: the words of a plan's month — a value at current price, $ per 1M,
// cache-hit and savings — each saying what is not known rather than ∞ or a 0 nobody measured.

import { describe, expect, it } from 'vitest';

import {
  cacheHitWords,
  monthWords,
  perMillionWords,
  planValueWords,
  priceWords,
  savingsWords,
} from './planFigureWords';

describe('planFigureWords', () => {
  it('names the month', () => {
    expect(monthWords('2026-11')).toBe('November 2026');
    expect(monthWords('2026-01')).toBe('January 2026');
  });

  it('a price, or no price set for none and 0', () => {
    expect(priceWords(200)).toBe('$200 a month');
    expect(priceWords(19.99)).toBe('$19.99 a month');
    expect(priceWords(null)).toBe('no price set');
    expect(priceWords(0)).toBe('no price set');
  });

  it('a value against the price, a lower bound said', () => {
    expect(planValueWords({ planValue: 2.44, planValueLowerBound: false })).toBe('2.4× its price');
    expect(planValueWords({ planValue: 0.6, planValueLowerBound: true })).toBe(
      'at least 0.6× its price',
    );
    expect(planValueWords({ planValue: 12.6, planValueLowerBound: false })).toBe('13× its price');
    expect(planValueWords({ planValue: null, planValueLowerBound: false })).toBe('no price set');
  });

  it('$ per 1M, cache-hit and savings — and what is not known', () => {
    expect(perMillionWords(2.4)).toBe('~$2.40 per 1M tokens');
    expect(perMillionWords(null)).toBe('not priced');
    expect(cacheHitWords(0.625)).toBe('63% cached');
    expect(cacheHitWords(0)).toBe('0% cached');
    expect(cacheHitWords(null)).toBe('cache unknown');
    expect(savingsWords({ status: 'known', usd: 1.9 })).toBe('~$1.90 saved');
    expect(savingsWords({ status: 'known', usd: 0 })).toBe('~$0.00 saved');
    expect(savingsWords({ status: 'not_known', usd: null })).toBe('savings not known');
    expect(savingsWords({ status: 'rates_unavailable', usd: null })).toBe('rates unavailable');
  });
});
