// CR-17 (R3, D8): one usage figure in both wordings for each state — charged, estimated, mixed,
// a lower bound, none priced, free and running — the exact strings the acceptance names, the `~`
// on any estimate however small, the token labels' rounding edges and the tooltip's exact counts.

import { describe, expect, it } from 'vitest';

import {
  formatTokens,
  formatUsage,
  formatUsageOrLegacy,
  LEGACY_USAGE_TOOLTIP,
  type UsageInput,
} from './formatUsage';

const TOKENS = { in: 374_000, cached: 300_000, out: 38_000 };

function usage(over: Partial<UsageInput> = {}): UsageInput {
  return {
    chargedUsd: 0,
    estimatedUsd: 0,
    records: 1,
    unpricedRecords: 0,
    lowerBound: null,
    running: false,
    tokens: null,
    unknownCachedSessions: 0,
    ...over,
  };
}

describe('formatUsage — compact', () => {
  it.each<[string, Partial<UsageInput>, string]>([
    ['charged', { chargedUsd: 1.24, tokens: TOKENS }, '$1.24 · 412k tokens (38k out)'],
    ['estimated', { estimatedUsd: 1.24, tokens: TOKENS }, '~$1.24 · 412k tokens (38k out)'],
    [
      'mixed',
      { chargedUsd: 1, estimatedUsd: 0.24, tokens: TOKENS },
      '~$1.24 · 412k tokens (38k out)',
    ],
    [
      'lower bound, charged',
      { chargedUsd: 1, unpricedRecords: 1, records: 2, lowerBound: { usd: 0.24, estimatedUsd: 0 } },
      '≥ $1.24',
    ],
    [
      'lower bound, part estimated',
      {
        chargedUsd: 1,
        unpricedRecords: 1,
        records: 2,
        lowerBound: { usd: 0.24, estimatedUsd: 0.24 },
      },
      '≥ ~$1.24',
    ],
    [
      'none priced',
      { unpricedRecords: 1, lowerBound: { usd: 0, estimatedUsd: 0 }, tokens: TOKENS },
      'not priced · 412k tokens (38k out)',
    ],
    ['free', { tokens: { in: 412_000, cached: 0, out: 0 } }, '$0.00 · 412k tokens'],
    ['running', { chargedUsd: 0.5, running: true }, '$0.50 so far'],
  ])('%s', (_state, over, text) => {
    expect(formatUsage(usage(over)).text).toBe(text);
  });

  it('R3-AC2: nothing priced and no output reads "not priced · 412k tokens"', () => {
    expect(
      formatUsage(
        usage({
          unpricedRecords: 1,
          lowerBound: { usd: 0, estimatedUsd: 0 },
          tokens: { in: 412_000, cached: null, out: 0 },
        }),
      ).text,
    ).toBe('not priced · 412k tokens');
  });

  it('marks a sub-cent estimate before rounding', () => {
    expect(formatUsage(usage({ chargedUsd: 1.24, estimatedUsd: 0.001 })).text).toBe('~$1.24');
    expect(formatUsage(usage({ estimatedUsd: 0.000_01 })).text).toBe('~$0.00');
  });

  it('keeps ~ on a lower bound whose only estimate is in its unpriced part', () => {
    expect(
      formatUsage(
        usage({
          chargedUsd: 2,
          unpricedRecords: 1,
          records: 3,
          lowerBound: { usd: 0.1, estimatedUsd: 0.1 },
          running: true,
        }),
      ).text,
    ).toBe('≥ ~$2.10 so far');
  });
});

describe('formatUsage — facts wording', () => {
  it.each<[string, Partial<UsageInput>, string]>([
    ['charged', { chargedUsd: 1.24 }, '$1.24'],
    ['estimated', { estimatedUsd: 1.24 }, '~$1.24'],
    ['mixed', { chargedUsd: 1, estimatedUsd: 0.24 }, '~$1.24'],
    [
      'lower bound',
      { chargedUsd: 1, unpricedRecords: 1, records: 2, lowerBound: { usd: 0.24, estimatedUsd: 0 } },
      'not priced, at least $1.24',
    ],
    [
      'lower bound with an estimate',
      {
        estimatedUsd: 1,
        unpricedRecords: 1,
        records: 2,
        lowerBound: { usd: 0.24, estimatedUsd: 0 },
      },
      'not priced, at least ~$1.24',
    ],
    ['none priced', { unpricedRecords: 1, lowerBound: { usd: 0, estimatedUsd: 0 } }, 'not priced'],
    ['free', {}, '$0.00'],
    ['running', { chargedUsd: 0.5, running: true }, '$0.50 so far'],
    [
      'running, none priced',
      { unpricedRecords: 1, lowerBound: { usd: 0, estimatedUsd: 0 }, running: true },
      'not priced so far',
    ],
  ])('%s', (_state, over, text) => {
    expect(formatUsage(usage(over), { wording: 'facts' }).text).toBe(text);
  });
});

describe('formatTokens', () => {
  it.each<[number, string]>([
    [0, '0'],
    [999, '999'],
    [1000, '1k'],
    [1049, '1k'],
    [1050, '1.1k'],
    [38_000, '38k'],
    [412_345, '412.3k'],
    [999_949, '999.9k'],
    // Rounds to 1 000k: promoted.
    [999_950, '1M'],
    [1_000_000, '1M'],
    [1_250_000, '1.3M'],
    [12_000_000, '12M'],
  ])('labels %d as %j', (count, label) => {
    expect(formatTokens(count)).toBe(label);
  });
});

describe('formatUsage — tooltip', () => {
  it('names the split, what an estimate is, and the exact tokens', () => {
    const { tooltip } = formatUsage(usage({ chargedUsd: 1, estimatedUsd: 0.24, tokens: TOKENS }));
    expect(tooltip).toBe(
      [
        'charged $1.00 · estimated ~$0.24 (API-equivalent, list price)',
        '374,000 in (300,000 cached) · 38,000 out',
      ].join('\n'),
    );
  });

  it('counts the unpriced records and the sessions whose cache is unknown', () => {
    const { tooltip } = formatUsage(
      usage({
        chargedUsd: 1,
        records: 3,
        unpricedRecords: 2,
        lowerBound: { usd: 0.5, estimatedUsd: 0.5 },
        tokens: { in: 1200, cached: 200, out: 30 },
        unknownCachedSessions: 2,
        running: true,
      }),
    );
    expect(tooltip).toBe(
      [
        'charged $1.00 · estimated ~$0.50 (API-equivalent, list price)',
        '2 of 3 records not priced: the amount is what is known, a lower bound',
        '1,200 in (200 cached; cache unknown for 2 sessions) · 30 out',
        'still running: so far',
      ].join('\n'),
    );
  });

  it('a wholly charged figure names no estimate; an unreported cache is unknown, not 0', () => {
    const { tooltip } = formatUsage(
      usage({ chargedUsd: 2, tokens: { in: 10, cached: null, out: 1 }, unknownCachedSessions: 1 }),
    );
    expect(tooltip).toBe(
      ['charged $2.00', '10 in (cache unknown for 1 session) · 1 out'].join('\n'),
    );
  });
});

// tokens-and-cost-everywhere 5.0 (`dm-18-cr18-legacy-usage-not-recorded`): a stored payload from
// before `usage` travelled shows its amount and "tokens not recorded" — no `~`, no "charged".
describe('formatUsageOrLegacy', () => {
  it('formats a usage when there is one', () => {
    const u = usage({ estimatedUsd: 1.24, tokens: TOKENS });
    expect(formatUsageOrLegacy(u, 99)).toEqual(formatUsage(u));
  });

  it('reads a legacy amount as tokens not recorded, never 0 tokens or charged', () => {
    const legacy = formatUsageOrLegacy(undefined, 1.5);
    expect(legacy.text).toBe('$1.50 · tokens not recorded');
    expect(legacy.tooltip).toBe(LEGACY_USAGE_TOOLTIP);
    expect(legacy.text).not.toContain('~');
    expect(legacy.tooltip).not.toMatch(/charged/);
  });

  it('keeps a legacy null amount not priced', () => {
    expect(formatUsageOrLegacy(null, null).text).toBe('not priced · tokens not recorded');
  });
});
