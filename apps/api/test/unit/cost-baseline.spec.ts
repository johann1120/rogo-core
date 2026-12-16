// CR-14's cost baseline (plan phase P1): what today's code says the mixed fixture change request
// (`test/fixtures/cost-baseline/mixed-cost-cr.ts`) cost, pinned as literal reviewed values before
// any pricing code changes. Every reader of a cost is pinned on the same rows: the snapshot's
// record and run-tree rollups, the cost totals and their wording (`pnpm cr:timing`), the
// `run.numbers@1` rows, `cost.unpriced@1`, the run-history averages (`runBaselinesOf`) and the
// whole-run fallback (`runCostOf`).
//
// The pin. The commit that added this file — CR-14 phase P1, on unchanged pricing and reader
// code — is the pinned commit: `git log --diff-filter=A -- apps/api/test/unit/cost-baseline.spec.ts`
// finds it. From then on:
//   - every edit to a pinned expectation carries, beside it, `// moved by <plan step id>: <why>`;
//   - the mixed fixture's expectations never move in CR-14;
//   - the one expectation CR-14 moves is the separate subscription request's, under P2.S8, when
//     subscription requests are priced at API-equivalent rates.
//
// Resume subtraction is pinned where it already is, unchanged, in
// `acp-headless-runner-resume.spec.ts`:
//   - "dsh-shaped: a resumed drive records only its own requests and usage; history is never priced"
//   - "three resumes in a row neither double nor drop"
// The fixture's resumed drive is what those cases leave behind: a session holding only its own
// requests. The finalizer's filing of the fixture's sessions is pinned in
// `agent-execution/base-agent-request-pricing.spec.ts`; the page's wording in the web's
// `cr-detail/overview/facts.spec.ts`.
//
// CR-17 (plan step P1.S14) moves exactly the diffs it names, each marked `moved by CR-17 P1.S14`:
// the subscription session's record reads estimated, a record's known amount is its priced
// sessions' totals split by route (the session total wins over a disagreeing request sum), every
// rollup gains tokens and its unknown-cache count, the baselines gain the charged/estimated split,
// and `run.numbers@2`'s rows are added. `costTotalsOf` and its wording, `run.numbers@1`'s rows and
// counters, `cost.unpriced@1` and `runCostOf` stay as pinned.
//
// tokens-and-cost-everywhere 5.0 moves one diff, marked `moved by tokens-and-cost-everywhere 5.0`:
// every record cost and rollup gains `usage`, the same figures as one `UsageSummary`. No amount,
// count or token total moves.
//
// tokens-and-cost-everywhere 5.5 moves only what the timing report's session-route split moves,
// each marked `moved by tokens-and-cost-everywhere 5.5`: `activityCostOf` splits every session by
// its own route with its own requests (`sessionCostOf`), so the subscription design session reads
// estimated in the cost column and the totals' estimated part, and the cost line says "estimated
// (API-equivalent, list price)". Every dollar amount, null and count stays as pinned.

import { describe, expect, it } from 'vitest';

import { RouteRequestPricer } from '../../src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.js';
import { runTreeOf } from '../../src/change-requests/core/domain/snapshot.js';
import {
  costSessionOf,
  recordCostsOf,
} from '../../src/change-requests/core/domain/snapshot-cost.js';
import { runBaselinesOf } from '../../src/change-requests/core/run-history/baselines.js';
import {
  activityCostOf,
  costCell,
  costLine,
  costTotalsOf,
  type TimingReport,
  type TimingRow,
} from '../../src/change-requests/core/timing/timing-report.js';
import { runCostOf } from '../../src/models/core/domain/request-cost.js';
import { ModelRatesService } from '../../src/models/core/model-rates/model-rates.js';
import { FileRatesSnapshot } from '../../src/models/infrastructure/providers/FileRatesSnapshot.js';
import { costUnpriced } from '../../src/run-insights/core/run-audit/checks/cost-unpriced.js';
import { runNumbers } from '../../src/run-insights/core/run-audit/checks/run-numbers.js';
import { runNumbersV2 } from '../../src/run-insights/core/run-audit/checks/run-numbers-v2.js';
import { FakeModelRateOverrides } from '../../src/shared/core/ports/__fakes__/FakeModelRateOverrides.js';
import {
  baselineWindow,
  costRows,
  RECORDS,
  ROUNDS,
  RUN,
  RUN_ID,
  recordView,
  SESSIONS,
  STEPS,
  SUBSCRIPTION_CACHED_TOKENS,
  SUBSCRIPTION_INPUT_TOKENS,
  SUBSCRIPTION_OUTPUT_TOKENS,
  SUBSCRIPTION_SNAPSHOT_REQUEST,
  sessionNamed,
  treeRecords,
} from '../fixtures/cost-baseline/mixed-cost-cr.js';

function recordCosts() {
  const rows = costRows();
  return recordCostsOf(
    rows.records,
    rows.sessions.map((s) => ({ ...costSessionOf(s), activityRecordId: s.activityRecordId })),
    rows.requests,
  );
}

function tree() {
  return runTreeOf({
    currentRunId: RUN_ID,
    runs: [RUN],
    steps: STEPS,
    rounds: ROUNDS,
    records: treeRecords(),
    costs: recordCosts(),
  });
}

// The cr:timing row of one fixture record: only its cost is read by the cost readers. Its
// sessions are the snapshot's cost rows, route evidence included.
function timingRow(recordId: string): TimingRow {
  const record = RECORDS.find((r) => r.id === recordId);
  if (record === undefined) throw new Error(`no fixture record ${recordId}`);
  const rows = costRows();
  return {
    activityType: record.activityType,
    phase: null,
    cycle: 1,
    status: record.status,
    seeded: false,
    attemptNumber: record.attemptNumber,
    startedAt: null,
    completedAt: null,
    wallMs: null,
    agentMs: null,
    turns: 0,
    submits: 0,
    rejected: 0,
    rejection: null,
    submitAttempts: null,
    followUps: 0,
    upstreamRetries: 0,
    followUpChecks: [],
    errorMessage: null,
    sessionPath: null,
    attempt: {
      contextMs: null,
      agentLoopMs: null,
      deliverMs: null,
      trigger: null,
      attemptOfStep: null,
      deploySha: null,
      captureReady: false,
    },
    toolsPerTurn: 0,
    tokensInput: 0,
    tokensOutput: 0,
    requests: null,
    cost: activityCostOf(
      rows.sessions.filter((s) => s.activityRecordId === recordId).map((s) => costSessionOf(s)),
      rows.requests.filter((r) => r.activityRecordId === recordId),
    ),
  };
}

function timingReport(rows: TimingRow[]): TimingReport {
  return {
    crNumber: 14,
    crId: 'cr-1',
    title: 'Mixed cost fixture',
    crStatus: 'completed',
    rows,
    totalWallMs: 0,
    criticalPathMs: 0,
    agentLoopMs: 0,
    totalTokensInput: 0,
    totalTokensOutput: 0,
    slowest: null,
    resubmitted: [],
    rejections: {
      total: 0,
      schema: 0,
      whollyCosmetic: 0,
      mixed: 0,
      gate: 0,
      cappedPaths: [],
      unmeasuredActivities: 0,
    },
    prefill: [],
    prefillUserMessageBytes: 0,
    prefillSystemPromptBytes: 0,
    prefillOutputSchemaBytes: 0,
    prefillRuns: 0,
    requests: null,
    plan: null,
    cost: costTotalsOf(rows),
  };
}

// A rollup with nothing estimated, unpriced or open, and its tokens (moved by CR-17 P1.S14: every
// rollup carries its tokens and its unknown-cache count).
function rollup(
  usd: number,
  records: number,
  tokens: [number, number, number],
  extra: Record<string, number> = {},
) {
  const [input, cached, out] = tokens;
  const base = {
    usd,
    estimatedUsd: 0,
    records,
    unpricedRecords: 0,
    unpricedKnownUsd: 0,
    unpricedKnownEstimatedUsd: 0,
    partialRecords: 0,
    tokens: { in: input, cached, out },
    unknownCachedSessions: 0,
    ...extra,
  };
  // moved by tokens-and-cost-everywhere 5.0: every rollup carries the same figures as one
  // `UsageSummary` — the shape `formatUsage` reads — over the same records (one session each here).
  return {
    ...base,
    usage: {
      chargedUsd: Math.round((base.usd - base.estimatedUsd) * 1e10) / 1e10,
      estimatedUsd: base.estimatedUsd,
      records: base.records,
      unpricedRecords: base.unpricedRecords,
      lowerBound:
        base.unpricedRecords === 0
          ? null
          : { usd: base.unpricedKnownUsd, estimatedUsd: base.unpricedKnownEstimatedUsd },
      running: base.partialRecords > 0,
      tokens: {
        in: input,
        cached: base.unknownCachedSessions === base.records ? null : cached,
        out,
      },
      unknownCachedSessions: base.unknownCachedSessions,
    },
  };
}

// moved by tokens-and-cost-everywhere 5.0: a record's usage, as ONE record (`asOneRecord`).
function recordUsage(
  priced: { chargedUsd: number; estimatedUsd: number } | { lowerBound: number },
  tokens: [number, number | null, number],
  unknownCachedSessions = 0,
) {
  const [input, cached, out] = tokens;
  const unpriced = 'lowerBound' in priced;
  return {
    chargedUsd: unpriced ? 0 : priced.chargedUsd,
    estimatedUsd: unpriced ? 0 : priced.estimatedUsd,
    records: 1,
    unpricedRecords: unpriced ? 1 : 0,
    lowerBound: unpriced ? { usd: priced.lowerBound, estimatedUsd: 0 } : null,
    running: false,
    tokens: { in: input, cached, out },
    unknownCachedSessions,
  };
}

describe('cost baseline — the record costs (recordCostsOf)', () => {
  it('pins each record: SDK figure, charged + estimated, unpriced, resumed, failed with fallback', () => {
    expect(Object.fromEntries(recordCosts())).toEqual({
      // moved by CR-17 P1.S14: a subscription session's whole total is estimated, requests or none.
      'rec-design': {
        usd: 0.42,
        unpriced: false,
        chargedUsd: 0,
        estimatedUsd: 0.42,
        knownUsd: 0.42,
        sessions: 1,
        unpricedSessions: 0,
        requests: 0,
        unpricedRequests: 0,
        partial: false,
        tokens: { in: 120_000, cached: 100_000, out: 8000 },
        unknownCachedSessions: 0,
        usage: recordUsage({ chargedUsd: 0, estimatedUsd: 0.42 }, [120_000, 100_000, 8000]),
      },
      'rec-dev': {
        usd: 0.0345,
        unpriced: false,
        chargedUsd: 0.03,
        estimatedUsd: 0.0045,
        knownUsd: 0.0345,
        sessions: 1,
        unpricedSessions: 0,
        requests: 3,
        unpricedRequests: 0,
        partial: false,
        // moved by CR-17 P1.S14: tokens beside the amount.
        tokens: { in: 30_000, cached: 27_000, out: 1500 },
        unknownCachedSessions: 0,
        usage: recordUsage({ chargedUsd: 0.03, estimatedUsd: 0.0045 }, [30_000, 27_000, 1500]),
      },
      'rec-review': {
        usd: null,
        unpriced: true,
        chargedUsd: 0,
        estimatedUsd: 0,
        knownUsd: 0,
        sessions: 1,
        unpricedSessions: 1,
        requests: 0,
        unpricedRequests: 0,
        partial: false,
        // moved by CR-17 P1.S14: a legacy row's cache is unknown, never 0.
        tokens: { in: 50_000, cached: 0, out: 2000 },
        unknownCachedSessions: 1,
        // An unknown cache is null in the usage, never 0.
        usage: recordUsage({ lowerBound: 0 }, [50_000, null, 2000], 1),
      },
      'rec-dev-resumed': {
        usd: 0.015,
        unpriced: false,
        chargedUsd: 0.015,
        estimatedUsd: 0,
        knownUsd: 0.015,
        sessions: 1,
        unpricedSessions: 0,
        requests: 2,
        unpricedRequests: 0,
        partial: false,
        // moved by CR-17 P1.S14: its cache unreported, its requests' counts stand in.
        tokens: { in: 20_000, cached: 18_000, out: 1000 },
        unknownCachedSessions: 0,
        usage: recordUsage({ chargedUsd: 0.015, estimatedUsd: 0 }, [20_000, 18_000, 1000]),
      },
      // moved by CR-17 P1.S14: the priced session's total wins over its requests' partial sum, and
      // on a key route the residual is charged.
      'rec-final': {
        usd: 0.05,
        unpriced: false,
        chargedUsd: 0.05,
        estimatedUsd: 0,
        knownUsd: 0.05,
        sessions: 1,
        unpricedSessions: 0,
        requests: 2,
        unpricedRequests: 1,
        partial: false,
        tokens: { in: 10_000, cached: 9000, out: 500 },
        unknownCachedSessions: 0,
        usage: recordUsage({ chargedUsd: 0.05, estimatedUsd: 0 }, [10_000, 9000, 500]),
      },
    });
  });
});

describe('cost baseline — the run tree rollups (runTreeOf)', () => {
  it('pins the run, every step and every round', () => {
    const t = tree();
    expect(t.unplaced).toEqual([]);
    const [run] = t.runs;
    if (run === undefined) throw new Error('no run');
    // moved by CR-17 P1.S14: the design's subscription spend is estimated; tokens added.
    expect(run.cost).toEqual(
      rollup(0.5195, 5, [230_000, 154_000, 13_000], {
        estimatedUsd: 0.4245,
        unpricedRecords: 1,
        unknownCachedSessions: 1,
      }),
    );

    const [design, impl, final] = run.steps;
    expect(run.steps.map((s) => s.stepKey)).toEqual([
      'default-cr-2',
      'default-cr-6',
      'default-cr-7',
    ]);
    expect(design?.cost).toEqual(rollup(0.42, 1, [120_000, 100_000, 8000], { estimatedUsd: 0.42 }));
    expect(final?.cost).toEqual(rollup(0.05, 1, [10_000, 9000, 500]));
    const implementation = rollup(0.0495, 3, [100_000, 45_000, 4500], {
      estimatedUsd: 0.0045,
      unpricedRecords: 1,
      unknownCachedSessions: 1,
    });
    expect(impl?.cost).toEqual(implementation);

    const phase = impl?.rounds[0]?.childSteps[0];
    expect(phase?.stepKey).toBe('phase-1');
    expect(phase?.cost).toEqual(implementation);
    const [dev, review] = phase?.rounds[0]?.childSteps ?? [];
    expect(dev?.cost).toEqual(rollup(0.0495, 2, [50_000, 45_000, 2500], { estimatedUsd: 0.0045 }));
    expect(dev?.rounds.map((r) => r.cost)).toEqual([
      rollup(0.0345, 1, [30_000, 27_000, 1500], { estimatedUsd: 0.0045 }),
      rollup(0.015, 1, [20_000, 18_000, 1000]),
    ]);
    // An unpriced record adds nothing to `usd` and is counted, never summed as $0.
    expect(review?.cost).toEqual(
      rollup(0, 1, [50_000, 0, 2000], { unpricedRecords: 1, unknownCachedSessions: 1 }),
    );
  });
});

describe('cost baseline — the cost totals and their wording (cr:timing)', () => {
  const rows = RECORDS.map((r) => timingRow(r.id));

  it('pins the cost column per record', () => {
    expect(rows.map((row) => costCell(row.cost))).toEqual([
      // moved by tokens-and-cost-everywhere 5.5: the subscription design session is estimated by
      // its route.
      '~$0.4200',
      '~$0.0345',
      '?',
      '$0.0150',
      '$0.0500',
    ]);
  });

  it('pins the totals', () => {
    expect(costTotalsOf(rows)).toEqual({
      usd: 0.5195,
      // moved by tokens-and-cost-everywhere 5.5: the design session's $0.42 joins the key route's
      // $0.0045 estimate.
      estimatedUsd: 0.4245,
      unpricedActivities: 1,
      unpricedRequests: 0,
      unpricedKnownUsd: 0,
    });
  });

  it('pins the cost line', () => {
    expect(costLine(timingReport(rows))).toEqual([
      // moved by tokens-and-cost-everywhere 5.5: the session-route split's estimate, in the new
      // wording.
      'cost $0.5195 · $0.4245 of it estimated (API-equivalent, list price) · unpriced: 1 activity, 0 requests',
    ]);
  });
});

// The cost and token rows of `run.numbers@1`, as [scope, key, metric, value].
const COST_METRICS = new Set([
  'tokens_in',
  'tokens_cached',
  'tokens_out',
  'cost_usd',
  'sessions',
  'unpriced_sessions',
  'unpriced_subscription_sessions',
]);

describe('cost baseline — the run audit (run.numbers@1, cost.unpriced@1)', () => {
  it('pins the cost and token rows of run.numbers@1', () => {
    const result = runNumbers.run(recordView());
    expect(result.status).toBe('pass');
    const rows = (result.rows ?? [])
      .filter((r) => COST_METRICS.has(String(r['metric'])))
      .map((r) => [r['scope'], r['key'], r['metric'], r['value']]);
    expect(rows).toEqual([
      // The run's cost is the sessions' unrounded sum, as run.numbers@1 writes it.
      ['run', 'run', 'cost_usd', 0.519_500_000_000_000_1],
      ['run', 'run', 'tokens_cached', 54_000],
      ['run', 'run', 'tokens_in', 230_000],
      ['run', 'run', 'tokens_out', 13_000],
      ['run', 'run', 'unpriced_sessions', 0],
      ['run', 'run', 'unpriced_subscription_sessions', 1],
      ['step', 'code_review', 'tokens_cached', 0],
      ['step', 'code_review', 'tokens_in', 50_000],
      ['step', 'code_review', 'tokens_out', 2000],
      ['step', 'code_review', 'unpriced_subscription_sessions', 1],
      ['step', 'cr_reviewer', 'cost_usd', 0.05],
      ['step', 'cr_reviewer', 'tokens_cached', 9000],
      ['step', 'cr_reviewer', 'tokens_in', 10_000],
      ['step', 'cr_reviewer', 'tokens_out', 500],
      ['step', 'developer', 'cost_usd', 0.0495],
      ['step', 'developer', 'tokens_cached', 45_000],
      ['step', 'developer', 'tokens_in', 50_000],
      ['step', 'developer', 'tokens_out', 2500],
      ['step', 'solution_architect', 'cost_usd', 0.42],
      ['step', 'solution_architect', 'tokens_cached', 0],
      ['step', 'solution_architect', 'tokens_in', 120_000],
      ['step', 'solution_architect', 'tokens_out', 8000],
      ['model', '@preset/rogo-qwen3-8-flash', 'cost_usd', 0.0995],
      ['model', '@preset/rogo-qwen3-8-flash', 'sessions', 3],
      ['model', '@preset/rogo-qwen3-8-flash', 'tokens_cached', 54_000],
      ['model', '@preset/rogo-qwen3-8-flash', 'tokens_in', 60_000],
      ['model', '@preset/rogo-qwen3-8-flash', 'tokens_out', 3000],
      ['model', 'claude-opus-5-5', 'cost_usd', 0.42],
      ['model', 'claude-opus-5-5', 'sessions', 1],
      ['model', 'claude-opus-5-5', 'tokens_cached', 0],
      ['model', 'claude-opus-5-5', 'tokens_in', 120_000],
      ['model', 'claude-opus-5-5', 'tokens_out', 8000],
      ['model', 'gpt-6-luna', 'sessions', 1],
      ['model', 'gpt-6-luna', 'tokens_cached', 0],
      ['model', 'gpt-6-luna', 'tokens_in', 50_000],
      ['model', 'gpt-6-luna', 'tokens_out', 2000],
      ['model', 'gpt-6-luna', 'unpriced_subscription_sessions', 1],
      ['harness', 'claude_code', 'cost_usd', 0.42],
      ['harness', 'claude_code', 'sessions', 1],
      ['harness', 'claude_code', 'tokens_cached', 0],
      ['harness', 'claude_code', 'tokens_in', 120_000],
      ['harness', 'claude_code', 'tokens_out', 8000],
      ['harness', 'codex', 'sessions', 1],
      ['harness', 'codex', 'tokens_cached', 0],
      ['harness', 'codex', 'tokens_in', 50_000],
      ['harness', 'codex', 'tokens_out', 2000],
      ['harness', 'codex', 'unpriced_subscription_sessions', 1],
      ['harness', 'dsh', 'cost_usd', 0.0995],
      ['harness', 'dsh', 'sessions', 3],
      ['harness', 'dsh', 'tokens_cached', 54_000],
      ['harness', 'dsh', 'tokens_in', 60_000],
      ['harness', 'dsh', 'tokens_out', 3000],
      ['subscription', 'claude_code', 'cost_usd', 0.42],
      ['subscription', 'claude_code', 'sessions', 1],
      ['subscription', 'claude_code', 'tokens_cached', 0],
      ['subscription', 'claude_code', 'tokens_in', 120_000],
      ['subscription', 'claude_code', 'tokens_out', 8000],
      ['subscription', 'codex', 'sessions', 1],
      ['subscription', 'codex', 'tokens_cached', 0],
      ['subscription', 'codex', 'tokens_in', 50_000],
      ['subscription', 'codex', 'tokens_out', 2000],
      ['subscription', 'codex', 'unpriced_subscription_sessions', 1],
    ]);
  });

  it('pins the run counters beside them', () => {
    expect(runNumbers.run(recordView()).metrics).toMatchObject({
      attempts: 6,
      retries: 1,
      unpriced_sessions: 0,
      unpriced_subscription_sessions: 1,
    });
  });

  it('pins cost.unpriced@1: the subscription session is counted, the billed ones are priced', () => {
    expect(costUnpriced.run(recordView())).toEqual({
      status: 'pass',
      findings: [],
      metrics: { unpriced: 0, unpricedSubscriptionSessions: 1 },
    });
  });
});

// Added by CR-17 P1.S14 (R2-AC1): run.numbers@2 on the same sealed view.
describe('cost baseline — run.numbers@2 beside @1', () => {
  it('splits every priced group: cost_usd = cost_usd_charged + cost_usd_estimated', () => {
    const rows = runNumbersV2.run(recordView()).rows ?? [];
    const value = (scope: unknown, key: unknown, metric: string): number | undefined => {
      const found = rows.find(
        (r) => r['scope'] === scope && r['key'] === key && r['metric'] === metric,
      );
      return found === undefined ? undefined : Number(found['value']);
    };
    const groups = new Set(rows.map((r) => `${String(r['scope'])}\n${String(r['key'])}`));
    for (const group of groups) {
      const [scope, key] = group.split('\n');
      expect(
        (value(scope, key, 'cost_usd_charged') ?? 0) +
          (value(scope, key, 'cost_usd_estimated') ?? 0),
        group,
      ).toBeCloseTo(value(scope, key, 'cost_usd') ?? 0, 10);
    }
    // The run: the design's $0.42 on its plan and the developer's request estimate, estimated;
    // the rest charged. The code review's legacy row is unpriced, its cache unknown.
    expect(value('run', 'run', 'cost_usd')).toBe(0.5195);
    expect(value('run', 'run', 'cost_usd_estimated')).toBe(0.4245);
    expect(value('run', 'run', 'cost_usd_charged')).toBe(0.095);
    expect(value('run', 'run', 'tokens_cached')).toBe(154_000);
    expect(value('run', 'run', 'tokens_cached_unknown_sessions')).toBe(1);
    expect(value('subscription', 'claude_code', 'cost_usd_estimated')).toBe(0.42);
    expect(value('subscription', 'codex', 'unpriced_subscription_sessions')).toBe(1);
  });

  it('keeps @1’s rows unchanged with the CR-17 columns in the sealed sessions', () => {
    const v1 = runNumbers.run(recordView());
    expect(v1.rows?.some((r) => String(r['metric']).startsWith('cost_usd_'))).toBe(false);
    // The pinned @1 cached total reads only the requests, whatever the sessions now hold.
    expect(v1.metrics).toMatchObject({ tokens_cached: 54_000 });
  });
});

describe('cost baseline — the run-history averages (runBaselinesOf)', () => {
  it('pins the average run and every step row', () => {
    expect(runBaselinesOf(baselineWindow())).toEqual({
      runs: 1,
      // moved by CR-17 P1.S14: the charged usual apart; the run's estimate has no fully priced run.
      averageRun: {
        costUsd: 0.5195,
        chargedUsd: 0.095,
        estimatedUsd: 0,
        estimatedRuns: 0,
        unpricedRecords: 1,
        wallMs: 5_100_000,
        timedRuns: 1,
      },
      steps: [
        {
          scope: 'cr',
          stepKey: 'default-cr-2',
          runs: 1,
          avgCostUsd: 0.42,
          // moved by CR-17 P1.S14: the design's subscription spend is its estimated usual.
          avgChargedUsd: 0,
          avgEstimatedUsd: 0.42,
          estimatedRuns: 1,
          unpricedRecords: 0,
          avgWallMs: 1_200_000,
          timedRuns: 1,
          avgRounds: 1,
        },
        {
          scope: 'cr',
          stepKey: 'default-cr-6',
          runs: 1,
          avgCostUsd: 0.0495,
          // moved by CR-17 P1.S14: an unpriced record leaves the estimate out of the usual.
          avgChargedUsd: 0.045,
          avgEstimatedUsd: 0,
          estimatedRuns: 0,
          unpricedRecords: 1,
          avgWallMs: 2_700_000,
          timedRuns: 1,
          avgRounds: 1,
        },
        {
          scope: 'cr',
          stepKey: 'default-cr-7',
          runs: 1,
          avgCostUsd: 0.05,
          // moved by CR-17 P1.S14: the split.
          avgChargedUsd: 0.05,
          avgEstimatedUsd: 0,
          estimatedRuns: 1,
          unpricedRecords: 0,
          avgWallMs: 600_000,
          timedRuns: 1,
          avgRounds: 1,
        },
        {
          scope: 'phase',
          stepKey: 'phase-developer',
          runs: 1,
          avgCostUsd: 0.0495,
          // moved by CR-17 P1.S14: the split.
          avgChargedUsd: 0.045,
          avgEstimatedUsd: 0.0045,
          estimatedRuns: 1,
          unpricedRecords: 0,
          avgWallMs: 2_700_000,
          timedRuns: 1,
          avgRounds: 2,
        },
        {
          scope: 'phase',
          stepKey: 'phase-code-review',
          runs: 1,
          avgCostUsd: 0,
          // moved by CR-17 P1.S14: the split; unpriced, so no estimated usual.
          avgChargedUsd: 0,
          avgEstimatedUsd: 0,
          estimatedRuns: 0,
          unpricedRecords: 1,
          avgWallMs: 480_000,
          timedRuns: 1,
          avgRounds: 1,
        },
      ],
    });
  });
});

// What a fixture session's requests file as, beside a given harness figure.
function fallback(id: string, harnessCost: number | null): number | null {
  return runCostOf(harnessCost, sessionNamed(id).requests);
}

describe('cost baseline — the whole-run fallback (runCostOf)', () => {
  it('pins each session: the request sum, the harness figure, or null', () => {
    // Every request priced: their sum, whatever the harness said.
    expect(fallback('session-dev', null)).toBe(0.0345);
    expect(fallback('session-dev', 9)).toBe(0.0345);
    expect(fallback('session-dev-resumed', null)).toBe(0.015);
    // One request unpriced: the harness's whole-run figure, never the partial sum ($0.011).
    expect(fallback('session-final', 0.05)).toBe(0.05);
    expect(fallback('session-final', null)).toBeNull();
    // No requests: the harness's figure stands, or nothing.
    expect(fallback('session-design', 0.42)).toBe(0.42);
    expect(fallback('session-review', null)).toBeNull();
  });

  it('agrees with what every fixture session filed', () => {
    expect(SESSIONS.map((s) => [s.id, runCostOf(s.harnessCost, s.requests)])).toEqual(
      SESSIONS.map((s) => [s.id, s.apiCostUsd]),
    );
  });
});

describe('cost baseline — the separate subscription request (moved only by P2.S8)', () => {
  it('is one gpt-6.1-sol request of 32,699 in (7,808 cached) and 175 out', () => {
    const request = SUBSCRIPTION_SNAPSHOT_REQUEST;
    expect(SUBSCRIPTION_INPUT_TOKENS).toBe(32_699);
    expect(SUBSCRIPTION_CACHED_TOKENS).toBe(7808);
    expect(SUBSCRIPTION_OUTPUT_TOKENS).toBe(175);
    expect([
      request.model,
      request.uncachedInputTokens + request.cachedInputTokens,
      request.cachedInputTokens,
      request.outputTokens,
    ]).toEqual(['gpt-6.1-sol', 32_699, 7808, 175]);
  });

  // moved by P2.S8: subscription requests are priced at API-equivalent model rates — the
  // committed snapshot's gpt-6.1-sol row (R4-AC1) — so this request, once unpriced, is estimated.
  it('is estimated at the snapshot’s gpt-6.1-sol rates: a subscription request with no provider row', async () => {
    const pricer = new RouteRequestPricer({
      registry: { provider: () => Promise.resolve(null) },
      env: {},
      // moved by P2.S8: the pricer is given the model rates, as wiring.ts gives it.
      modelRates: new ModelRatesService({
        snapshot: new FileRatesSnapshot(),
        overrides: new FakeModelRateOverrides(),
        neededModels: ['gpt-6.1-sol'],
      }),
    });
    const prices = await pricer.price({
      requests: [SUBSCRIPTION_SNAPSHOT_REQUEST],
      route: null,
      authMode: 'subscription',
    });
    // moved by P2.S8: was [{ costUsd: null, costSource: null }] — not priced.
    expect(prices).toEqual([{ costUsd: 0.052_312_8, costSource: 'estimated' }]);
    const priced = [{ ...SUBSCRIPTION_SNAPSHOT_REQUEST, costUsd: prices[0]?.costUsd ?? null }];
    // moved by P2.S8: was null — the session's total is now its one estimated request.
    expect(runCostOf(null, priced)).toBe(0.052_312_8);
  });
});
