// The rate snapshot (CR-14, P2.S1) — the gate spec: the committed `rates-snapshot.json` parses,
// every row is valid, and every model the catalog runs on a subscription that reports no USD
// figure has a row. The parser takes the whole document or nothing; the loader finds the file
// from its own module, reads it once per process and answers no rows, with one warning, when it
// cannot.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { canonicalDecimal } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';

import { harnessCapabilities } from '../../../src/agent-execution/core/domain/execution-profile.js';
import { allExecutionProfiles } from '../../../src/agent-execution/core/domain/profile-catalog.js';
import {
  decimalOfNumber,
  effectiveRates,
  neededRateModels,
  parseRatesSnapshot,
  type SnapshotRateRow,
  toTokenRates,
} from '../../../src/models/core/domain/model-rates.js';
import {
  FileRatesSnapshot,
  findRatesSnapshot,
} from '../../../src/models/infrastructure/providers/FileRatesSnapshot.js';

const TODAY = '2026-12-21';
const FILE = findRatesSnapshot(
  path.resolve(
    import.meta.dirname,
    '../../../src/models/infrastructure/providers/FileRatesSnapshot.ts',
  ),
);

const ROW: SnapshotRateRow = {
  model: 'gpt-6.1-sol',
  prompt: '0.000002',
  completion: '0.00001',
  cacheRead: '0.0000001',
  source: 'litellm',
  sourceModel: 'gpt-6.1-sol',
  asOf: '2026-11-03',
};

// The committed file, as the loader would find it.
function committed(): unknown {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the checkout's own snapshot, found from the loader.
  return JSON.parse(readFileSync(FILE ?? '', 'utf8')) as unknown;
}

function doc(rows: unknown[]): unknown {
  return { version: 1, unit: 'usd_per_token', rows };
}

function needed(): string[] {
  return neededRateModels(
    allExecutionProfiles(),
    (profile) => harnessCapabilities(profile.harness).usdMetered,
  );
}

describe('the committed snapshot', () => {
  it('is found from the loader’s own module and parses as a whole', () => {
    expect(FILE).not.toBeNull();
    const parsed = parseRatesSnapshot(committed(), TODAY);
    expect(parsed.ok).toBe(true);
  });

  it('covers every needed model with usd_per_token decimal strings, a source and a date', () => {
    const parsed = parseRatesSnapshot(committed(), TODAY);
    if (!parsed.ok) throw new Error(parsed.issues.join('; '));
    const byModel = new Map(parsed.document.rows.map((row) => [row.model, row]));
    expect(needed()).toEqual(['gpt-6-luna', 'gpt-6.1-sol', 'gpt-6.3-astra', 'grok-4.6']);
    for (const model of needed()) {
      const row = byModel.get(model);
      expect(row, model).toBeDefined();
      expect(canonicalDecimal(row?.prompt ?? '')).toBe(row?.prompt);
      expect(canonicalDecimal(row?.completion ?? '')).toBe(row?.completion);
      expect(row?.cacheRead == null || canonicalDecimal(row.cacheRead) === row.cacheRead).toBe(
        true,
      );
      expect(['litellm', 'openrouter']).toContain(row?.source);
      expect(row?.sourceModel.length).toBeGreaterThan(0);
      expect(row?.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('prices gpt-6.1-sol at the rates R4-AC1 names', () => {
    const snapshot = new FileRatesSnapshot({ today: () => TODAY });
    const row = snapshot.read().rows.find((r) => r.model === 'gpt-6.1-sol');
    expect(row && toTokenRates(row)).toEqual({
      prompt: 0.000_002,
      completion: 0.000_01,
      cacheRead: 0.000_000_1,
      request: 0,
    });
  });
});

describe('the models that need a rate', () => {
  it('come from subscription profiles whose harness reports no USD figure, read off the predicate', () => {
    const profiles = [
      { id: 'a', model: 'metered-model', authMode: 'subscription', metered: true },
      { id: 'b', model: 'plan-model', authMode: 'subscription', metered: false },
      { id: 'c', model: 'plan-model', authMode: 'subscription', metered: false },
      { id: 'd', model: 'keyed-model', authMode: 'api_key', metered: false },
      { id: 'e', model: null, authMode: null, metered: false },
    ];
    expect(neededRateModels(profiles, (p) => p.metered)).toEqual(['plan-model']);
  });

  it('leave out the metered Claude profiles of the catalog', () => {
    expect(needed().some((model) => model.startsWith('claude-'))).toBe(false);
  });
});

describe('parseRatesSnapshot — the whole document or nothing', () => {
  it('accepts a valid document, null cache-read and zero included', () => {
    const parsed = parseRatesSnapshot(
      doc([ROW, { ...ROW, model: 'free-model', prompt: '0', completion: '0', cacheRead: null }]),
      TODAY,
    );
    expect(parsed.ok).toBe(true);
  });

  const refusals: [string, unknown, string][] = [
    ['a duplicate model id', doc([ROW, ROW]), 'duplicate'],
    [
      'one malformed row among good ones',
      doc([ROW, { ...ROW, model: 'x', prompt: 2e-6 }]),
      'malformed',
    ],
    ['an invalid date', doc([{ ...ROW, asOf: '2026-02-30' }]), 'malformed'],
    ['a date after today', doc([{ ...ROW, asOf: '2026-12-22' }]), 'malformed'],
    ['a rate over 1000', doc([{ ...ROW, completion: '1000.5' }]), 'malformed'],
    ['a non-finite rate', doc([{ ...ROW, prompt: 'Infinity' }]), 'malformed'],
    ['a negative rate', doc([{ ...ROW, prompt: '-0.1' }]), 'malformed'],
    ['excess precision', doc([{ ...ROW, prompt: '0.0000000000001' }]), 'malformed'],
    ['a non-canonical rate', doc([{ ...ROW, prompt: '0.0000020' }]), 'malformed'],
    ['an unknown source', doc([{ ...ROW, source: 'guess' }]), 'malformed'],
    ['an unknown field', doc([{ ...ROW, note: 'x' }]), 'malformed'],
    ['another version', { version: 2, unit: 'usd_per_token', rows: [ROW] }, 'malformed'],
    ['another unit', { version: 1, unit: 'usd_per_1m', rows: [ROW] }, 'malformed'],
  ];
  for (const [what, raw, reasonCode] of refusals) {
    it(`refuses the whole document for ${what}`, () => {
      const parsed = parseRatesSnapshot(raw, TODAY);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.reasonCode).toBe(reasonCode);
        expect(parsed.issues.length).toBeGreaterThan(0);
      }
    });
  }
});

describe('decimal strings', () => {
  it('canonicalises and expands exponents exactly', () => {
    expect(canonicalDecimal('0.0000020')).toBe('0.000002');
    expect(canonicalDecimal('007')).toBe('7');
    expect(canonicalDecimal('1e-7')).toBeNull();
    expect(decimalOfNumber(1e-7)).toBe('0.0000001');
    expect(decimalOfNumber(0.000_002_499_98)).toBe('0.00000249998');
    expect(decimalOfNumber(1.5e3)).toBe('1500');
    expect(decimalOfNumber(-1)).toBeNull();
    expect(decimalOfNumber(Number.NaN)).toBeNull();
  });
});

describe('effectiveRates — override, else snapshot, else none; exact ids only', () => {
  const override = {
    model: 'gpt-6.1-sol',
    prompt: '0.000003',
    completion: '0.00002',
    cacheRead: null,
    updatedBy: 'tester',
    updatedAt: new Date(0),
  };
  it('takes the override over the snapshot, then the snapshot, then nothing', () => {
    expect(effectiveRates(ROW, override)).toEqual({
      origin: 'override',
      rates: { prompt: '0.000003', completion: '0.00002', cacheRead: null },
    });
    expect(effectiveRates(ROW)).toEqual({
      origin: 'snapshot',
      rates: { prompt: '0.000002', completion: '0.00001', cacheRead: '0.0000001' },
    });
    expect(effectiveRates()).toEqual({ origin: 'none', rates: null });
  });

  it('matches model ids exactly and case-sensitively', () => {
    const snapshot = new FileRatesSnapshot({ today: () => TODAY });
    const models = snapshot.read().rows.map((row) => row.model);
    expect(models).toContain('gpt-6.1-sol');
    expect(models).not.toContain('GPT-6.1-SOL');
    expect(models).not.toContain('openai/gpt-6.1-sol');
  });
});

function logger() {
  return { warn: vi.fn() };
}

describe('FileRatesSnapshot — read once, no rows on failure', () => {
  it('reads the file once per instance, however often it is asked', () => {
    const readFile = vi.fn(() => JSON.stringify(doc([ROW])));
    const snapshot = new FileRatesSnapshot({ file: '/x.json', readFile, today: () => TODAY });
    expect(snapshot.read()).toEqual({ valid: true, rows: [ROW] });
    snapshot.read();
    snapshot.read();
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  const failures: [string, Partial<ConstructorParameters<typeof FileRatesSnapshot>[0]>, string][] =
    [
      ['no file', { file: null }, 'not_found'],
      [
        'an unreadable file',
        {
          file: '/x.json',
          readFile: () => {
            throw new Error('EACCES');
          },
        },
        'unreadable',
      ],
      ['a file that is not JSON', { file: '/x.json', readFile: () => '{' }, 'not_json'],
      [
        'one bad row',
        {
          file: '/x.json',
          readFile: () => JSON.stringify(doc([ROW, { ...ROW, model: 'y', prompt: '' }])),
        },
        'malformed',
      ],
    ];
  for (const [what, options, reasonCode] of failures) {
    it(`answers no rows on ${what}, with one models.rates_snapshot.invalid warning`, () => {
      const log = logger();
      const snapshot = new FileRatesSnapshot({ ...options, today: () => TODAY, logger: log });
      expect(snapshot.read()).toEqual({ valid: false, rows: [] });
      expect(snapshot.read()).toEqual({ valid: false, rows: [] });
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith(
        { issues: expect.any(Number) as number, reasonCode },
        'models.rates_snapshot.invalid',
      );
    });
  }
});
