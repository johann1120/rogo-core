// The bench framework against every registered entry (post-deploy-bench 0.3, L of SOLID): each
// measurer answers exactly its declared fields, deterministically, on CR-20's recorded timing and on
// an empty CR; each suite's numbers feed every summary metric; each budget rule answers well-formed
// outcomes with and without a reference; and a broken entry fails the registry when it is built.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TimingReport } from '../../../../src/change-requests/core/timing/timing-report.js';
import {
  parseSuiteConfig,
  profileNamed,
} from '../../../../src/run-insights/core/bench/framework/config.js';
import {
  type BenchReport,
  DEFAULT_PROFILE,
} from '../../../../src/run-insights/core/bench/framework/domain.js';
import type { MeasureInput } from '../../../../src/run-insights/core/bench/framework/ports.js';
import { createBenchRegistry } from '../../../../src/run-insights/core/bench/framework/registry-factory.js';
import { buildSuiteReport } from '../../../../src/run-insights/core/bench/framework/summary.js';
import {
  BENCH_REGISTRY,
  BUDGET_RULES,
  MEASURERS,
  SUITES,
} from '../../../../src/run-insights/core/bench/registry.js';
import { FULL, RECORDS, recorded, timingOf } from '../../../_helpers/design-bench-cr20.js';

const CR20: MeasureInput = {
  scenario: FULL,
  timing: timingOf(recorded.rows),
  records: RECORDS,
  targetSha: 'abc',
};
const EMPTY: MeasureInput = {
  scenario: FULL,
  timing: { crNumber: 1, crId: 'c-empty', rows: [] } as unknown as TimingReport,
  records: [],
  targetSha: null,
};

const configFile = path.join(import.meta.dirname, '../../../../scripts/design-bench.json');
// The bench's own config, by its fixed path.
// eslint-disable-next-line security/detect-non-literal-fs-filename
const config = parseSuiteConfig(JSON.parse(readFileSync(configFile, 'utf8')));

describe.each(Object.values(MEASURERS))('measurer $id', (measurer) => {
  it.each([
    ['CR-20', CR20],
    ['an empty CR', EMPTY],
  ])('on %s: exactly its fields, in order, the same twice, plain JSON', (_name, input) => {
    const answer = measurer.measure(input);
    expect(Object.keys(answer)).toEqual([...measurer.fields]);
    expect(measurer.measure(input)).toEqual(answer);
    // Plain data: what a report stores is what it reads back.
    const stored = JSON.stringify(answer);
    expect(JSON.parse(stored) as unknown).toStrictEqual(structuredClone(answer));
  });
});

describe.each(Object.values(SUITES))('suite $id', (suite) => {
  it('its numbers carry every field its measurers declare, after the base', () => {
    const numbers = BENCH_REGISTRY.numbersOf(suite.id, CR20);
    const fields = suite.measurers.flatMap(
      (id) => MEASURERS[id as keyof typeof MEASURERS].fields as readonly string[],
    );
    expect(Object.keys(numbers)).toEqual(['scenario', 'crNumber', 'crId', ...fields]);
  });

  it.each([
    ['CR-20', CR20],
    ['an empty CR', EMPTY],
  ])('every summary metric reads its numbers on %s', (_name, input) => {
    const numbers = BENCH_REGISTRY.numbersOf(suite.id, input);
    for (const metric of suite.summaryMetrics) {
      const value = metric.read(numbers);
      expect(value === null || Number.isFinite(value), metric.name).toBe(true);
    }
  });

  it('every rule it accepts is registered', () => {
    for (const id of suite.rules) expect(Object.keys(BUDGET_RULES)).toContain(id);
  });
});

describe('the design suite’s config (design-bench.json)', () => {
  it('loads, and its budgets resolve to registered rules', () => {
    expect(config.suite).toBe('design');
    const budgets = BENCH_REGISTRY.resolveBudgets(config.suite, config.budgets);
    expect(budgets.map((b) => b.rule.id)).toContain('hard.scenarios-completed');
    expect(budgets.filter((b) => b.rule.kind === 'relative').length).toBeGreaterThan(0);
  });

  it('its profiles: by name, the default with none, refused when unknown', () => {
    expect(profileNamed(config)).toBe(DEFAULT_PROFILE);
    expect(profileNamed(config, 'gpt')).toMatchObject({ name: 'gpt', agents: {} });
    expect(() => profileNamed(config, 'nope')).toThrow(/no model profile nope/);
  });

  it('a bad config or budget is refused at load, naming the entry', () => {
    expect(() => parseSuiteConfig({ ...config, scenarios: [] })).toThrow(/scenarios/);
    expect(() =>
      BENCH_REGISTRY.resolveBudgets('design', [
        { rule: 'relative.median', metric: 'nope', maxIncreasePct: 5 },
      ]),
    ).toThrow(/no metric nope/);
    expect(() =>
      BENCH_REGISTRY.resolveBudgets('design', [{ rule: 'relative.median', metric: 'costUsd' }]),
    ).toThrow(/maxIncreasePct/);
    expect(() => BENCH_REGISTRY.resolveBudgets('design', [{ rule: 'nope' }])).toThrow(
      /no rule nope/,
    );
    expect(() =>
      BENCH_REGISTRY.resolveBudgets('design', [{ rule: 'hard.depth-matched', x: 1 }]),
    ).toThrow(/takes no parameters/);
  });
});

const suite = SUITES.design;
const crs = [BENCH_REGISTRY.numbersOf('design', CR20), BENCH_REGISTRY.numbersOf('design', EMPTY)];
const REPORT: BenchReport = buildSuiteReport(suite.summaryMetrics, {
  label: 'x',
  date: '2026-11-08',
  runsPerScenario: 2,
  scenarios: [FULL],
  crs,
  failures: [],
});
const PARAMS: Record<string, Record<string, unknown>> = {
  'relative.median': { metric: 'costUsd', maxIncreasePct: 10 },
};

describe.each(Object.values(BUDGET_RULES))('budget rule $id', (rule) => {
  const params = PARAMS[rule.id] ?? {};

  it('accepts its own parameters', () => {
    expect(rule.check(params)).toBeNull();
  });

  it.each([
    ['without a reference', null],
    ['against a reference', REPORT],
  ])('answers well-formed outcomes %s', (_name, reference) => {
    const outcomes = rule.evaluate({ report: REPORT, reference, params });
    expect(outcomes.length).toBeGreaterThan(0);
    for (const outcome of outcomes) {
      expect(outcome.rule.startsWith(rule.id)).toBe(true);
      expect(['pass', 'fail', 'not_applicable']).toContain(outcome.outcome);
      expect(outcome.reason).not.toBe('');
      if (outcome.scenario !== null) expect(outcome.scenario).toBe(FULL.scenario);
    }
  });
});

describe('the registry refuses a broken entry when it is built', () => {
  const measurer = MEASURERS['design.timing'];
  const rule = BUDGET_RULES['hard.depth-matched'];
  const base = { ...suite, measurers: ['design.timing'], rules: ['hard.depth-matched'] };

  it('a suite naming a measurer or rule nobody registered', () => {
    expect(() =>
      createBenchRegistry({
        suites: { s: { ...base, id: 's', measurers: ['nope'] } },
        measurers: { 'design.timing': measurer },
        rules: { 'hard.depth-matched': rule },
      }),
    ).toThrow(/names measurer nope/);
    expect(() =>
      createBenchRegistry({
        suites: { s: { ...base, id: 's', rules: ['nope'] } },
        measurers: { 'design.timing': measurer },
        rules: { 'hard.depth-matched': rule },
      }),
    ).toThrow(/names budget rule nope/);
  });

  it('two measurers of a suite answering one field, or one answering a base field', () => {
    expect(() =>
      createBenchRegistry({
        suites: { s: { ...base, id: 's', measurers: ['design.timing', 'twin'] } },
        measurers: { 'design.timing': measurer, twin: { ...measurer, id: 'twin' } },
        rules: { 'hard.depth-matched': rule },
      }),
    ).toThrow(/both answer designWallMs/);
    expect(() =>
      createBenchRegistry({
        suites: { s: { ...base, id: 's', measurers: ['crid'] } },
        measurers: { crid: { id: 'crid', fields: ['crId'], measure: () => ({ crId: 'x' }) } },
        rules: { 'hard.depth-matched': rule },
      }),
    ).toThrow(/both answer crId/);
  });

  it('an entry under another key than its id', () => {
    expect(() =>
      createBenchRegistry({
        suites: {},
        measurers: { other: measurer },
        rules: {},
      }),
    ).toThrow(/registered as other has id design.timing/);
  });
});
