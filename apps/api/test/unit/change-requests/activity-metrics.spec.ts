// Spend as a rate: the worker's `/metrics` counters.
// `_plans/audit-step-tokens-cost-and-time.md` Phase 3.
//
// The load-bearing rule here is the same one the rest of the plan turns on —
// an UNPRICED run is not a free run. It must raise tokens and duration and
// leave cost alone, or a provider that stops reporting cost looks like a
// sudden saving.

import { beforeEach, describe, expect, it } from 'vitest';

import {
  observeActivity,
  renderActivityMetrics,
  resetActivityMetrics,
} from '../../../src/change-requests/core/ports/ActivityMetrics.port.js';

const base = {
  activityType: 'developer',
  harness: 'dsh',
  provider: 'openrouter',
  model: '@preset/rogo-qwen3-8-flash',
  status: 'success',
  durationMs: 2000,
};

/** The value of one series for the single bucket these tests produce. */
function seriesValue(text: string, metric: string): number | undefined {
  const line = text.split('\n').find((l) => l.startsWith(`${metric}{`));
  return line === undefined ? undefined : Number(line.slice(line.lastIndexOf(' ') + 1));
}

beforeEach(() => {
  resetActivityMetrics();
});

describe('activity metrics', () => {
  it('renders nothing at all before anything has run', () => {
    expect(renderActivityMetrics()).toBe('');
  });

  it('counts an attempt, its wall clock and its tokens', () => {
    observeActivity({ ...base, tokensInput: 40_410, tokensCachedInput: 38_770, tokensOutput: 83 });
    const text = renderActivityMetrics();
    expect(seriesValue(text, 'rogo_activity_total')).toBe(1);
    expect(seriesValue(text, 'rogo_activity_duration_seconds_total')).toBe(2);
    expect(seriesValue(text, 'rogo_activity_tokens_input_total')).toBe(40_410);
    expect(seriesValue(text, 'rogo_activity_tokens_cached_input_total')).toBe(38_770);
    expect(seriesValue(text, 'rogo_activity_tokens_output_total')).toBe(83);
  });

  it('adds a reported charge to spend', () => {
    observeActivity({ ...base, costUsd: 0.001 });
    observeActivity({ ...base, costUsd: 0.002 });
    const text = renderActivityMetrics();
    expect(seriesValue(text, 'rogo_activity_cost_usd_total')).toBeCloseTo(0.003, 10);
    expect(seriesValue(text, 'rogo_activity_unpriced_total')).toBe(0);
  });

  it('an unpriced run raises tokens and duration but NOT cost', () => {
    observeActivity({ ...base, tokensInput: 100, tokensOutput: 10, costUsd: null });
    const text = renderActivityMetrics();
    expect(seriesValue(text, 'rogo_activity_tokens_input_total')).toBe(100);
    expect(seriesValue(text, 'rogo_activity_duration_seconds_total')).toBe(2);
    // The whole point: no phantom saving.
    expect(seriesValue(text, 'rogo_activity_cost_usd_total')).toBe(0);
    expect(seriesValue(text, 'rogo_activity_unpriced_total')).toBe(1);
  });

  it('a genuinely free run is spend 0 and is NOT counted unpriced', () => {
    observeActivity({ ...base, provider: 'ollama', costUsd: 0 });
    const text = renderActivityMetrics();
    expect(seriesValue(text, 'rogo_activity_cost_usd_total')).toBe(0);
    expect(seriesValue(text, 'rogo_activity_unpriced_total')).toBe(0);
  });

  it('splits by label, so one expensive step is findable', () => {
    observeActivity({ ...base, activityType: 'developer', costUsd: 0.5 });
    observeActivity({ ...base, activityType: 'design_triage', costUsd: 0.01 });
    const text = renderActivityMetrics();
    const costLines = text.split('\n').filter((l) => l.startsWith('rogo_activity_cost_usd_total{'));
    expect(costLines).toHaveLength(2);
    expect(costLines.find((l) => l.includes('activity_type="developer"'))).toMatch(/ 0\.5$/);
    expect(costLines.find((l) => l.includes('activity_type="design_triage"'))).toMatch(/ 0\.01$/);
  });

  it('emits valid exposition: HELP and TYPE once per series, counters only', () => {
    observeActivity({ ...base, costUsd: 0.1 });
    const text = renderActivityMetrics();
    expect(text.endsWith('\n')).toBe(true);
    const help = text.split('\n').filter((l) => l.startsWith('# HELP rogo_activity_total '));
    const type = text.split('\n').filter((l) => l === '# TYPE rogo_activity_total counter');
    expect(help).toHaveLength(1);
    expect(type).toHaveLength(1);
    // No gauges: every series must survive a counter reset via rate().
    expect(text).not.toContain(' gauge');
  });

  it('escapes a label value that would otherwise break the format', () => {
    observeActivity({ ...base, model: String.raw`we"ird\model`, costUsd: 0 });
    expect(renderActivityMetrics()).toContain(String.raw`model="we\"ird\\model"`);
  });

  it('empty labels become explicit placeholders, never blank', () => {
    observeActivity({
      activityType: '',
      harness: '',
      provider: '',
      model: '',
      status: '',
      durationMs: 5,
    });
    const text = renderActivityMetrics();
    expect(text).toContain('activity_type="unknown"');
    expect(text).toContain('harness="none"');
    expect(text).toContain('status="unknown"');
  });

  it('folds past the cardinality cap instead of growing without limit', () => {
    for (let i = 0; i < 600; i += 1) {
      observeActivity({ ...base, model: `model-${String(i)}`, costUsd: 0.001 });
    }
    const text = renderActivityMetrics();
    const lines = text.split('\n').filter((l) => l.startsWith('rogo_activity_total{'));
    // 500 distinct label sets plus the one overflow series they fold into.
    expect(lines.length).toBeLessThanOrEqual(501);
    expect(text).toContain('__over_cardinality__');
    // Nothing is lost — the overflow bucket still carries the attempts.
    const total = lines.reduce((sum, l) => sum + Number(l.slice(l.lastIndexOf(' ') + 1)), 0);
    expect(total).toBe(600);
  });
});
