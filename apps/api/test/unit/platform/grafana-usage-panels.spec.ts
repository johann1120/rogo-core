// tokens-and-cost-everywhere 5.4 (decision dm-18-cr18-grafana-from-run-numbers): the runs and run-audit dashboards' usage panels, read as the files Grafana
// provisions. Both stay `editable: false` and read only the run audit's views granted to
// `grafana_rogo_ro` (`DECLARED_VIEWS` with `grafana: true`, rule.grafana-reads-run-audit-only);
// the runs dashboard counts tokens per step and model, splits USD into charged, estimated and
// unsplit series, and classifies each run's pricing state from both unpriced counters before
// anything is summed; both say "unpriced subscription sessions". What the panel SQL returns on
// real rows is `test/e2e/run-insights/grafana-pricing-states.e2e.spec.ts`'s. No database.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  analyzeSql,
  DECLARED_VIEWS,
  grafanaQueries,
  grafanaSqlOf,
  REPO_ROOT,
} from '../../../scripts/schema-refs.js';

const DASHBOARDS = [
  'docker/grafana/provisioning/dashboards/runs.json',
  'docker/grafana/provisioning/dashboards/run-audit.json',
] as const;

interface Panel {
  id: number;
  title: string;
  description?: string;
  targets?: { rawSql?: string }[];
}

interface Dashboard {
  editable: boolean;
  panels: Panel[];
}

function text(file: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- one of the two dashboards above
  return readFileSync(path.join(REPO_ROOT, file), 'utf8');
}

function dashboard(file: string): Dashboard {
  return JSON.parse(text(file)) as Dashboard;
}

function panel(file: string, title: string): Panel {
  const found = dashboard(file).panels.find((p) => p.title === title);
  if (found === undefined) throw new Error(`${file}: no panel "${title}"`);
  return found;
}

function sqlOf(p: Panel): string {
  const sql = p.targets?.[0]?.rawSql;
  if (sql === undefined) throw new Error(`panel "${p.title}" has no rawSql`);
  return sql;
}

const GRAFANA_VIEWS = new Set(
  DECLARED_VIEWS.filter((v) => v.grafana).map((v) => `${v.schema}.${v.name}`),
);

describe('the usage dashboards — provisioned, run-audit views only', () => {
  it.each(DASHBOARDS)('%s is provisioned editable: false', (file) => {
    expect(dashboard(file).editable).toBe(false);
  });

  it.each(DASHBOARDS)('%s: every rawSql reads only the views granted to Grafana', (file) => {
    const queries = grafanaQueries(text(file), file);
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      const analysis = analyzeSql(grafanaSqlOf(query.raw));
      // No bare table: every relation is schema-qualified, or the query's own CTE or LATERAL item.
      expect(analysis.bare, `${file}:${String(query.line)}`).toEqual([]);
      expect(analysis.dynamicTables, `${file}:${String(query.line)}`).toBe(0);
      const tables = analysis.qualified
        .filter((ref) => ref.tablePosition && !ref.call)
        .map((ref) => ref.parts.join('.'));
      for (const table of tables) {
        expect(GRAFANA_VIEWS.has(table), `${file}:${String(query.line)} reads ${table}`).toBe(true);
      }
    }
  });
});

const RUNS = DASHBOARDS[0];
const RUN_AUDIT = DASHBOARDS[1];

describe('the runs dashboard — tokens, the split and the pricing state', () => {
  it.each([
    ['Tokens per step', "scope = 'step'"],
    ['Tokens per model', "scope = 'model'"],
  ])('%s shows input, cached and output counts and the sessions with the cache unknown', (title, scope) => {
    const sql = sqlOf(panel(RUNS, title));
    expect(sql).toContain(scope);
    expect(sql).toContain('metric = \'tokens_in\') AS "input"');
    expect(sql).toContain('metric = \'tokens_cached\') AS "of which cached"');
    expect(sql).toContain('metric = \'tokens_out\') AS "output"');
    expect(sql).toContain("metric = 'tokens_cached_unknown_sessions')");
  });

  it.each([
    ['Cost per step', "scope = 'step'"],
    ['Cost per model', "scope = 'model'"],
  ])('%s splits charged, estimated and unsplit, an audit missing either split row only unsplit', (title, scope) => {
    const sql = sqlOf(panel(RUNS, title));
    expect(sql).toContain(scope);
    expect(sql).toContain(
      "('charged', CASE WHEN charged IS NOT NULL AND estimated IS NOT NULL THEN charged END)",
    );
    expect(sql).toContain(
      "('estimated (API-equivalent)', CASE WHEN charged IS NOT NULL AND estimated IS NOT NULL THEN estimated END)",
    );
    expect(sql).toContain(
      "('unsplit (audited before the split)', CASE WHEN charged IS NULL OR estimated IS NULL THEN usd END)",
    );
  });

  it('classifies each run from both unpriced counters, never from a NULL cost, and gives an unsplit audit no state', () => {
    const sql = sqlOf(panel(RUNS, 'Pricing state per run'));
    // Per run, by audit, before any sum: the CTE groups one row per audit.
    expect(sql).toMatch(/WITH r AS \([\s\S]*GROUP BY audit_id/);
    expect(sql).toContain("metric = 'unpriced_sessions'");
    expect(sql).toContain("metric = 'unpriced_subscription_sessions'");
    expect(sql).toContain('unpriced_key + unpriced_plan');
    // The cost a state reads is COALESCEd: a run whose cost row is missing is not "unpriced".
    expect(sql).toContain("COALESCE(max(value) FILTER (WHERE metric = 'cost_usd'), 0) AS usd");
    expect(sql).not.toMatch(/usd IS NULL|cost_usd IS NULL/);
    expect(sql).toContain('WHEN charged IS NULL OR estimated IS NULL THEN NULL');
    for (const state of [
      "'free'",
      "'wholly unknown'",
      "'partly priced (a lower bound)'",
      "'fully priced'",
    ]) {
      expect(sql).toContain(state);
    }
  });
});

describe('both dashboards say unpriced subscription sessions', () => {
  it('relabels every subscription-session count as unpriced', () => {
    for (const file of DASHBOARDS) {
      const queries = grafanaQueries(text(file), file).map((q) => q.raw);
      expect(queries.join('\n')).not.toMatch(/AS "subscription sessions"/);
    }
    expect(sqlOf(panel(RUNS, 'Runs with unpriced sessions'))).toContain(
      'AS "unpriced subscription sessions"',
    );
    expect(sqlOf(panel(RUN_AUDIT, 'What the run cost'))).toContain(
      'AS "unpriced subscription sessions"',
    );
    expect(sqlOf(panel(RUN_AUDIT, 'Cost by step, model, harness and subscription'))).toContain(
      'AS "unpriced subscription sessions"',
    );
  });

  it('the run audit shows charged and estimated apart, and an unsplit audit only as unsplit', () => {
    const sql = sqlOf(panel(RUN_AUDIT, 'What the run cost'));
    expect(sql).toContain('AS "USD charged"');
    expect(sql).toContain('AS "USD estimated (API-equivalent)"');
    expect(sql).toContain('AS "USD unsplit (audited before the split)"');
  });
});

// tokens-and-cost-everywhere 6.5: a plan's month on the runs dashboard — the published
// `run_insights.v_plan_month` alone (never `models.subscriptions` or the session tables), the
// range's months by their UTC start, ratios from summed numerators and denominators, every $
// worded API-equivalent, and no savings (they need current rates: the Subscriptions page's).
describe('the runs dashboard — plan value and $ per 1M tokens by model', () => {
  it('Plan value reads the plan-month view: $ over the current price, no price no value', () => {
    const sql = sqlOf(panel(RUNS, 'Plan value'));
    expect(sql).toContain('FROM run_insights.v_plan_month');
    expect(sql).toContain('$__timeFilter(month)');
    expect(sql).toContain('CASE WHEN max(plan_price_usd_monthly) > 0');
    expect(sql).toContain('"plan value (× price, at current price)"');
    expect(sql).toContain('API-equivalent');
    expect(sql).not.toMatch(/models\.subscriptions|agent_execution\./);
  });

  it('$ per 1M tokens by model divides summed $ by summed priced tokens, and states the cache', () => {
    const sql = sqlOf(panel(RUNS, '$ per 1M tokens by model'));
    expect(sql).toContain('FROM run_insights.v_plan_month');
    expect(sql).toContain(
      'sum(estimated_usd) * 1000000 / NULLIF(sum(priced_tokens_in) + sum(priced_tokens_out), 0)',
    );
    expect(sql).toContain(
      'sum(tokens_cached)::double precision / NULLIF(sum(cache_known_tokens_in), 0)',
    );
    expect(sql).not.toMatch(/avg\(/);
    expect(sql).not.toMatch(/saving/i);
  });
});
