// `run.numbers@2` (CR-17, R2/D5/D10): `@1`'s rows with each session split into charged and
// estimated by its recorded route, at every scope — run, step, model, harness, subscription —
// cost_usd = cost_usd_charged + cost_usd_estimated in every group, the split and the unknown-cache
// count present in every group (zeros included), and the check pure: the same rows from a frozen
// view with the clock, randomness and the environment unreachable.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RecordView } from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import type { CheckRow } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { runNumbers } from '../../../src/run-insights/core/run-audit/checks/run-numbers.js';
import { runNumbersV2 } from '../../../src/run-insights/core/run-audit/checks/run-numbers-v2.js';
import { attemptOf, viewOf } from '../../fixtures/run-records/views.js';

type Row = Record<string, unknown>;

function session(id: string, over: Row = {}): Row {
  return {
    id,
    model: 'claude-opus-5-5',
    answeredModel: null,
    provider: null,
    harness: 'claude_code',
    apiCostUsd: '0.0000000000',
    tokensInput: 1000,
    tokensOutput: 100,
    startedAt: '2026-10-05T10:00:00.000Z',
    endedAt: '2026-10-05T10:05:00.000Z',
    metadata: {},
    ...over,
  };
}

function request(sessionId: string, over: Row = {}): Row {
  return {
    agentSessionId: sessionId,
    costUsd: null,
    costSource: null,
    tokensCachedInput: 0,
    ...over,
  };
}

// A run on three routes and two steps: a subscription design session ($0.80, no requests, cached
// recorded), an api_key developer session ($1.00, $0.25 of it estimated by a request), a failed-
// over link's legacy row (no auth mode: inferred from its link), an unpriced key session, and a
// free local one.
function mixedView(): RecordView {
  return viewOf({
    attempts: [
      attemptOf({
        activityType: 'solution_architect',
        sessions: [
          session('plan', {
            authMode: 'subscription',
            apiCostUsd: '0.8000000000',
            tokensInput: 412_000,
            tokensOutput: 38_000,
            tokensCachedInput: 300_000,
          }),
        ],
      }),
      attemptOf(
        {
          activityType: 'developer',
          sessions: [
            session('key', {
              authMode: 'api_key',
              provider: 'openrouter',
              model: 'qwen/qwen3.8',
              harness: 'dsh',
              apiCostUsd: '1.0000000000',
              tokensCachedInput: 0,
            }),
            session('legacy', {
              harness: 'codex',
              model: 'gpt-6-luna',
              apiCostUsd: '0.5000000000',
              metadata: { subscription: { harness: 'codex', link: 1 } },
            }),
            session('unpriced', {
              authMode: 'api_key',
              provider: 'openrouter',
              model: 'qwen/qwen3.8',
              harness: 'dsh',
              apiCostUsd: null,
              tokensCachedInput: null,
            }),
            session('local', {
              authMode: 'none',
              model: null,
              harness: 'dsh',
              apiCostUsd: '0',
              tokensCachedInput: null,
            }),
          ],
          modelRequests: [
            request('key', { costUsd: '0.25', costSource: 'estimated', tokensCachedInput: 10 }),
            request('legacy', { costUsd: '0.5', costSource: 'charged', tokensCachedInput: 40 }),
            request('unpriced', { costUsd: '0.1', costSource: 'charged', tokensCachedInput: null }),
          ],
        },
        10,
      ),
    ],
  });
}

interface NumberRow {
  scope: string;
  key: string;
  metric: string;
  value: number;
}

// A check result's rows, typed as the numbers they are.
function rowsOf(result: { rows?: CheckRow[] }): NumberRow[] {
  return (result.rows ?? []).map((r) => ({
    scope: String(r['scope']),
    key: String(r['key']),
    metric: String(r['metric']),
    value: Number(r['value']),
  }));
}

const numberAt = (rows: readonly NumberRow[], scope: string, key: string, metric: string) =>
  rows.find((r) => r.scope === scope && r.key === key && r.metric === metric)?.value;

function groupsOf(rows: readonly NumberRow[]): [string, string][] {
  return [...new Set(rows.map((r) => `${r.scope}\n${r.key}`))].map(
    (g) => g.split('\n') as [string, string],
  );
}

describe('run.numbers@2', () => {
  it('cost_usd = cost_usd_charged + cost_usd_estimated in every group, at every scope', () => {
    const rows = rowsOf(runNumbersV2.run(mixedView()));
    const groups = groupsOf(rows);
    expect(new Set(groups.map(([scope]) => scope))).toEqual(
      new Set(['run', 'step', 'model', 'harness', 'subscription']),
    );
    for (const [scope, key] of groups) {
      const charged = numberAt(rows, scope, key, 'cost_usd_charged');
      const estimated = numberAt(rows, scope, key, 'cost_usd_estimated');
      expect(charged, `${scope}/${key}`).toEqual(expect.any(Number));
      expect(estimated, `${scope}/${key}`).toEqual(expect.any(Number));
      expect(numberAt(rows, scope, key, 'tokens_cached_unknown_sessions')).toEqual(
        expect.any(Number),
      );
      expect((charged ?? 0) + (estimated ?? 0)).toBeCloseTo(
        numberAt(rows, scope, key, 'cost_usd') ?? 0,
        10,
      );
    }
    // Run: 0.8 (plan) + 1.0 (key) + 0.5 (legacy) + 0 (local) priced; the unpriced one adds none.
    expect(numberAt(rows, 'run', 'run', 'cost_usd')).toBe(2.3);
    expect(numberAt(rows, 'run', 'run', 'cost_usd_charged')).toBe(0.75);
    expect(numberAt(rows, 'run', 'run', 'cost_usd_estimated')).toBe(1.55);
  });

  it('R1-AC1 at every scope: a subscription session with no requests is wholly estimated', () => {
    const rows = rowsOf(runNumbersV2.run(mixedView()));
    expect(numberAt(rows, 'step', 'solution_architect', 'cost_usd_estimated')).toBe(0.8);
    expect(numberAt(rows, 'step', 'solution_architect', 'cost_usd_charged')).toBe(0);
    expect(numberAt(rows, 'model', 'claude-opus-5-5', 'cost_usd_estimated')).toBe(0.8);
    expect(numberAt(rows, 'harness', 'claude_code', 'cost_usd_estimated')).toBe(0.8);
    expect(numberAt(rows, 'subscription', 'claude_code', 'cost_usd_estimated')).toBe(0.8);
  });

  it('a legacy sealed session falls back to the inferred route and its requests’ cache', () => {
    const rows = rowsOf(runNumbersV2.run(mixedView()));
    // No auth mode, a subscription link: subscription, so its charged request still estimates.
    expect(numberAt(rows, 'subscription', 'codex', 'cost_usd_estimated')).toBe(0.5);
    expect(numberAt(rows, 'subscription', 'codex', 'cost_usd_charged')).toBe(0);
    expect(numberAt(rows, 'subscription', 'codex', 'tokens_cached')).toBe(40);
    expect(numberAt(rows, 'subscription', 'codex', 'tokens_cached_unknown_sessions')).toBe(0);
  });

  it('a recorded auth mode wins over conflicting hints', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'developer',
          sessions: [
            session('s', {
              authMode: 'api_key',
              provider: null,
              apiCostUsd: '1',
              metadata: { subscription: { harness: 'codex' } },
            }),
          ],
        }),
      ],
    });
    const rows = rowsOf(runNumbersV2.run(view));
    expect(numberAt(rows, 'run', 'run', 'cost_usd_charged')).toBe(1);
    expect(rows.some((r) => r.scope === 'subscription')).toBe(false);
  });

  it('counts unknown cache, keeps an explicit 0, and never adds session and request counts', () => {
    const rows = rowsOf(runNumbersV2.run(mixedView()));
    // plan 300k (own) + key 0 (own, its request's 10 ignored) + legacy 40 (requests); unpriced
    // and local report nothing.
    expect(numberAt(rows, 'run', 'run', 'tokens_cached')).toBe(300_040);
    expect(numberAt(rows, 'run', 'run', 'tokens_cached_unknown_sessions')).toBe(2);
    expect(numberAt(rows, 'model', 'qwen/qwen3.8', 'tokens_cached')).toBe(0);
    expect(numberAt(rows, 'model', 'qwen/qwen3.8', 'tokens_cached_unknown_sessions')).toBe(1);
    expect(numberAt(rows, 'run', 'run', 'unpriced_sessions')).toBe(1);
  });

  it('emits the split as zeros in a group with no priced session, and on an empty run', () => {
    const rows = rowsOf(runNumbersV2.run(viewOf()));
    expect(numberAt(rows, 'run', 'run', 'cost_usd_charged')).toBe(0);
    expect(numberAt(rows, 'run', 'run', 'cost_usd_estimated')).toBe(0);
    expect(numberAt(rows, 'run', 'run', 'tokens_cached_unknown_sessions')).toBe(0);
    const mixed = rowsOf(runNumbersV2.run(mixedView()));
    // Each attempt's step holds the split even when nothing was billed there.
    expect(numberAt(mixed, 'step', 'developer', 'cost_usd_charged')).toBe(0.75);
  });

  it('counts every session row once: a retry, a panel member and its consolidator each', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'solution_architect',
          activityRecordId: 'm1',
          sessions: [session('a', { authMode: 'subscription', apiCostUsd: '1' })],
        }),
        attemptOf({
          activityType: 'solution_architect',
          activityRecordId: 'm1',
          attemptNumber: 2,
          sessions: [session('b', { authMode: 'subscription', apiCostUsd: '1' })],
        }),
        attemptOf({
          activityType: 'solution_architect',
          activityRecordId: 'consolidator',
          sessions: [session('c', { authMode: 'subscription', apiCostUsd: '1' })],
        }),
      ],
    });
    const rows = rowsOf(runNumbersV2.run(view));
    expect(numberAt(rows, 'step', 'solution_architect', 'cost_usd_estimated')).toBe(3);
    expect(numberAt(rows, 'model', 'claude-opus-5-5', 'sessions')).toBe(3);
  });

  it('keeps @1’s rows for @1’s metrics, and passes with no findings', () => {
    const view = mixedView();
    const v1 = rowsOf(runNumbers.run(view));
    const v2 = runNumbersV2.run(view);
    expect(v2).toMatchObject({ status: 'pass', findings: [] });
    for (const row of v1.filter(
      (r) => !r.metric.startsWith('cost_usd') && r.metric !== 'tokens_cached',
    )) {
      // The route differs only where an auth mode is recorded; this view's rows agree with @1's.
      if (row.scope === 'subscription' || row.scope === 'model' || row.scope === 'harness')
        continue;
      expect(
        numberAt(rowsOf(v2), row.scope, row.key, row.metric),
        `${row.scope}/${row.key}/${row.metric}`,
      ).toBe(row.value);
    }
  });
});

describe('run.numbers@2 — purity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('gives the same rows on a frozen view with the clock, randomness and environment unreachable', () => {
    const view = mixedView();
    const expected = runNumbersV2.run(view);
    const frozen = structuredClone(view);
    const deepFreeze = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      Object.freeze(value);
      for (const child of Object.values(value)) deepFreeze(child);
    };
    deepFreeze(frozen);
    vi.spyOn(Date, 'now').mockImplementation(() => {
      throw new Error('the clock was read');
    });
    vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('randomness was read');
    });
    vi.stubGlobal(
      'process',
      new Proxy(process, {
        get(target, key) {
          if (key === 'env') throw new Error('the environment was read');
          return Reflect.get(target, key) as unknown;
        },
      }),
    );
    expect(runNumbersV2.run(frozen)).toEqual(expected);
  });

  it('imports no port, store, rate lookup or run record', () => {
    for (const file of ['run-numbers-v2.ts', 'reads-v2.ts']) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the modules under test, by a fixed list
      const source = readFileSync(
        fileURLToPath(
          new URL(`../../../src/run-insights/core/run-audit/checks/${file}`, import.meta.url),
        ),
        'utf8',
      );
      const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1] ?? '');
      for (const path of imports) {
        expect(path, file).not.toMatch(/ports|infrastructure|run-record|model-rates|ModelRates/);
      }
    }
  });
});
