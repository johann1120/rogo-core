// The runs dashboard’s pricing panels on real rows (tokens-and-cost-everywhere 5.4, decision
// dm-18-cr18-grafana-from-run-numbers): the provisioned panel SQL,
// macros rewritten as the catalog check rewrites them (`grafanaExplainSql`), run on the e2e stack's
// Postgres AS `grafana_rogo_ro` — the role Grafana's datasource logs in as, which can read the run
// audit's views and nothing else. Six fixture audits, one per case: free, wholly unknown, partly
// priced, fully priced, an audit@9 one with no split, and one missing a split row. The four split
// ones each get their own state; the two without the split get none and add their dollars only
// to the unsplit series, never to charged.
//
// Not in the kept smoke set: run alone on the e2e stack (`pnpm --filter @rogo/api exec vitest run
// --project e2e test/e2e/run-insights/grafana-pricing-states.e2e.spec.ts`). Its audits
// have fresh record and change request ids (plain ids, no foreign keys) and are deleted after.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { grafanaExplainSql, REPO_ROOT } from '../../../scripts/schema-refs.js';

// `scripts/e2e-stack.sh` exports the stack's database URL; outside it, rogo-core-e2e-1's default port.
const DATABASE_URL =
  process.env['E2E_DATABASE_URL'] ?? 'postgresql://rogo:rogo@localhost:19403/rogo?schema=public';

const RUNS = 'docker/grafana/provisioning/dashboards/runs.json';

interface Panel {
  title: string;
  targets?: { rawSql?: string }[];
}

function panelSql(title: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the provisioned dashboard
  const dashboard = JSON.parse(readFileSync(path.join(REPO_ROOT, RUNS), 'utf8')) as {
    panels: Panel[];
  };
  const sql = dashboard.panels.find((p) => p.title === title)?.targets?.[0]?.rawSql;
  if (sql === undefined) throw new Error(`${RUNS}: no panel "${title}"`);
  return grafanaExplainSql(sql);
}

type Numbers = Record<string, number>;

interface FixtureRun {
  name: string;
  setVersion: number;
  run: Numbers;
  step: Numbers;
}

// One step key no other audit uses, so the step series is the fixtures' alone.
const STEP = `pricing-states-${randomUUID().slice(0, 8)}`;
const SPLIT = (charged: number, estimated: number): Numbers => ({
  cost_usd_charged: charged,
  cost_usd_estimated: estimated,
});
const NONE_UNPRICED: Numbers = { unpriced_sessions: 0, unpriced_subscription_sessions: 0 };

const FIXTURES: FixtureRun[] = [
  {
    name: 'free',
    setVersion: 10,
    run: { cost_usd: 0, ...SPLIT(0, 0), ...NONE_UNPRICED },
    step: { cost_usd: 0, ...SPLIT(0, 0) },
  },
  {
    // Only subscription sessions, none priced: the subscription counter alone says unknown.
    name: 'wholly unknown',
    setVersion: 10,
    run: { cost_usd: 0, ...SPLIT(0, 0), unpriced_sessions: 0, unpriced_subscription_sessions: 2 },
    step: {
      ...SPLIT(0, 0),
      tokens_in: 500,
      tokens_cached: 0,
      tokens_out: 50,
      tokens_cached_unknown_sessions: 1,
    },
  },
  {
    // A key-route session unpriced beside a priced one: the USD is a lower bound.
    name: 'partly priced',
    setVersion: 10,
    run: {
      cost_usd: 1.5,
      ...SPLIT(1.5, 0),
      unpriced_sessions: 1,
      unpriced_subscription_sessions: 0,
    },
    step: { cost_usd: 1.5, ...SPLIT(1.5, 0) },
  },
  {
    name: 'fully priced',
    setVersion: 10,
    run: { cost_usd: 2, ...SPLIT(1.2, 0.8), ...NONE_UNPRICED },
    step: { cost_usd: 2, ...SPLIT(1.2, 0.8), tokens_in: 1000, tokens_cached: 400, tokens_out: 100 },
  },
  {
    // audit@9: no split rows at all.
    name: 'unsplit',
    setVersion: 9,
    run: { cost_usd: 3, ...NONE_UNPRICED },
    step: { cost_usd: 3 },
  },
  {
    // A split half: the charged row without the estimated one is no split either.
    name: 'half split',
    setVersion: 10,
    run: { cost_usd: 0.5, cost_usd_charged: 0.5, ...NONE_UNPRICED },
    step: { cost_usd: 0.5, cost_usd_charged: 0.5 },
  },
];

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
const crIds = new Map<string, string>(FIXTURES.map((f) => [f.name, randomUUID()]));
const auditIds: string[] = [];

function crIdOf(name: string): string {
  const id = crIds.get(name);
  if (id === undefined) throw new Error(`no fixture ${name}`);
  return id;
}

// One query as Grafana's role, in a transaction of its own (SET LOCAL ends with it).
async function asGrafana<T>(sql: string): Promise<T[]> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE grafana_rogo_ro');
    return tx.$queryRawUnsafe<T[]>(sql);
  });
}

beforeAll(async () => {
  // Sealed a minute ago: inside the rewritten time filter (the last day), all in one bucket.
  const sealedAt = new Date(Date.now() - 60_000);
  for (const fixture of FIXTURES) {
    const id = randomUUID();
    auditIds.push(id);
    const rows = [
      ...Object.entries(fixture.run).map(([metric, value]) => ({
        scope: 'run',
        key: 'run',
        metric,
        value,
      })),
      ...Object.entries(fixture.step).map(([metric, value]) => ({
        scope: 'step',
        key: STEP,
        metric,
        value,
      })),
    ];
    // Fails the spec, never skips it, when a fixture row cannot be written.
    await prisma.runAudit.create({
      data: {
        id,
        recordId: randomUUID(),
        checkSet: `audit@${String(fixture.setVersion)}`,
        setVersion: fixture.setVersion,
        analysisId: randomUUID(),
        changeRequestId: crIdOf(fixture.name),
        crNumber: 18,
        sealedAt,
        complete: true,
        blockingFailed: 0,
        advisoryFailed: 0,
        errored: 0,
        passed: 1,
        numbers: { create: rows },
      },
    });
  }
});

afterAll(async () => {
  await prisma.runAudit.deleteMany({ where: { id: { in: auditIds } } });
  await prisma.$disconnect();
});

describe('the runs dashboard’s pricing panels, as grafana_rogo_ro', () => {
  it('runs as a role that reads the views and not the tables behind them', async () => {
    await expect(asGrafana('SELECT 1 FROM run_insights.audits LIMIT 1')).rejects.toThrow(
      /permission denied/,
    );
  });

  it('gives each split run its own pricing state and an unsplit audit none', async () => {
    const rows = await asGrafana<{
      change_request_id: string;
      'pricing state': string | null;
      'USD charged': number | null;
      'USD estimated (API-equivalent)': number | null;
      'USD unsplit': number | null;
      'unpriced key-route sessions': number;
      'unpriced subscription sessions': number;
    }>(panelSql('Pricing state per run'));
    const byCr = new Map(rows.map((row) => [row.change_request_id, row]));
    const stateOf = (name: string) => byCr.get(crIdOf(name))?.['pricing state'];

    expect(FIXTURES.map((f) => [f.name, stateOf(f.name)])).toEqual([
      ['free', 'free'],
      ['wholly unknown', 'wholly unknown'],
      ['partly priced', 'partly priced (a lower bound)'],
      ['fully priced', 'fully priced'],
      ['unsplit', null],
      ['half split', null],
    ]);
    // The four states are distinct: none collapses into another.
    expect(new Set(FIXTURES.slice(0, 4).map((f) => stateOf(f.name))).size).toBe(4);

    // An audit without the split shows its dollars as unsplit, never as charged.
    for (const name of ['unsplit', 'half split']) {
      const row = byCr.get(crIdOf(name));
      expect(row?.['USD charged'], name).toBeNull();
      expect(row?.['USD estimated (API-equivalent)'], name).toBeNull();
    }
    expect(byCr.get(crIdOf('unsplit'))?.['USD unsplit']).toBe(3);
    expect(byCr.get(crIdOf('half split'))?.['USD unsplit']).toBe(0.5);
    expect(byCr.get(crIdOf('fully priced'))).toMatchObject({
      'USD charged': 1.2,
      'USD estimated (API-equivalent)': 0.8,
      'USD unsplit': null,
    });
    expect(byCr.get(crIdOf('wholly unknown'))?.['unpriced subscription sessions']).toBe(2);
    expect(byCr.get(crIdOf('partly priced'))?.['unpriced key-route sessions']).toBe(1);
  });

  it('puts missing-split dollars only in the unsplit series of the cost per step', async () => {
    const rows = await asGrafana<{ metric: string; value: number }>(panelSql('Cost per step'));
    const series = new Map<string, number>();
    for (const row of rows.filter((r) => r.metric.startsWith(`${STEP} · `))) {
      series.set(row.metric, (series.get(row.metric) ?? 0) + row.value);
    }
    const at = (part: string): number => series.get(`${STEP} · ${part}`) ?? 0;
    expect(at('charged')).toBeCloseTo(2.7, 10);
    expect(at('estimated (API-equivalent)')).toBeCloseTo(0.8, 10);
    expect(at('unsplit (audited before the split)')).toBeCloseTo(3.5, 10);
    // Every priced dollar lands in exactly one series.
    expect(
      at('charged') + at('estimated (API-equivalent)') + at('unsplit (audited before the split)'),
    ).toBeCloseTo(7, 10);
  });

  it('shows the fixtures’ tokens per step as input, cached and output counts', async () => {
    const rows = await asGrafana<Record<string, unknown>>(panelSql('Tokens per step'));
    expect(rows.find((r) => r['step'] === STEP)).toEqual({
      step: STEP,
      input: 1500,
      'of which cached': 400,
      output: 150,
      'sessions with the cache unknown': 1,
    });
  });
});
