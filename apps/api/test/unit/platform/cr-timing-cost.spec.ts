// pipeline-efficiency #15 — what `pnpm cr:timing` says a CR cost. Pure: the
// roll-ups and the renderer take rows and return numbers or text. The rules:
// an activity is its sessions' cost, one unpriced session makes it unpriced
// (shown as `?`, or `≥` its known part), an estimate is marked `~`, and the
// BUDGET block counts uncached input + output against the caps, report only.
// tokens-and-cost-everywhere 5.5: each session is split by its own route with its own requests
// (`sessionCostOf`) — a subscription session's whole total is the estimate —
// and the line says "estimated (API-equivalent, list price)".

import { describe, expect, it } from 'vitest';
import type {
  TimingCostRequest,
  TimingCostSession,
  TimingReport,
  TimingRow,
} from '../../../scripts/cr-timing.js';
import {
  activityCostOf,
  attemptColumnsOf,
  budgetLines,
  costCell,
  costLine,
  costTotalsOf,
  fmtUsd,
  renderTiming,
} from '../../../scripts/cr-timing.js';

function row(overrides: Partial<TimingRow> = {}): TimingRow {
  return {
    activityType: 'developer',
    phase: 1,
    cycle: 1,
    status: 'success',
    seeded: false,
    attemptNumber: 1,
    startedAt: new Date('2026-09-25T12:00:00Z'),
    completedAt: new Date('2026-09-25T12:08:00Z'),
    wallMs: 480_000,
    agentMs: 400_000,
    turns: 10,
    submits: 1,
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
    toolsPerTurn: 1,
    tokensInput: 100_000,
    tokensOutput: 5000,
    requests: null,
    ...overrides,
  };
}

function report(rows: TimingRow[]): TimingReport {
  return {
    crNumber: 3,
    crId: '11111111-2222-3333-4444-555555555555',
    title: 'Record payments',
    crStatus: 'completed',
    rows,
    totalWallMs: 480_000,
    criticalPathMs: 480_000,
    agentLoopMs: 400_000,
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

// One session of an activity, on a key route unless said otherwise.
function session(
  id: string,
  apiCostUsd: number | null,
  authMode: 'api_key' | 'subscription' = 'api_key',
): TimingCostSession {
  return {
    id,
    apiCostUsd,
    authMode,
    hasSubscriptionLink: false,
    provider: authMode === 'api_key' ? 'openrouter' : null,
    model: 'm',
    tokensInput: 1000,
    tokensOutput: 100,
    tokensCachedInput: null,
  };
}

// One request of session `s` (the default session).
function req(costUsd: number | null, costSource: string | null, s = 's'): TimingCostRequest {
  return { agentSessionId: s, costUsd, costSource };
}

// An activity with one key-route session priced at `usd` and the given requests.
const keyed = (usd: number | null, requests: TimingCostRequest[] = []) =>
  activityCostOf([session('s', usd)], requests);

describe('activityCostOf — an activity is its sessions, each split by its route', () => {
  it('sums the sessions and splits each by its own requests', () => {
    expect(
      activityCostOf(
        [session('a', 0.01), session('b', 0.02)],
        [req(0.01, 'charged', 'a'), req(0.015, 'charged', 'b'), req(0.005, 'estimated', 'b')],
      ),
    ).toEqual({
      usd: 0.03,
      chargedUsd: 0.025,
      estimatedUsd: 0.005,
      estimated: true,
      requests: 3,
      unpricedRequests: 0,
    });
  });

  it('reads a subscription session as estimated whatever its requests say', () => {
    expect(
      activityCostOf([session('s', 0.42, 'subscription')], [req(0.1, 'charged')]),
    ).toMatchObject({ usd: 0.42, chargedUsd: 0, estimatedUsd: 0.42, estimated: true });
  });

  it('is estimated on a lower bound too: an unpriced session whose known part is estimated', () => {
    const cost = activityCostOf(
      [session('s', null, 'subscription')],
      [req(0.02, 'estimated'), req(null, null)],
    );
    expect(cost).toMatchObject({
      usd: null,
      chargedUsd: 0,
      estimatedUsd: 0.02,
      estimated: true,
      unpricedRequests: 1,
    });
    expect(costCell(cost)).toBe('≥$0.0200');
  });

  it('is not estimated when its sessions show no estimate', () => {
    expect(keyed(0.03, [req(0.03, 'charged')])).toMatchObject({
      chargedUsd: 0.03,
      estimatedUsd: 0,
      estimated: false,
    });
    expect(activityCostOf([session('s', null)], [])).toMatchObject({ estimated: false });
  });

  it('is unpriced when any session is, and counts the unpriced requests', () => {
    const cost = activityCostOf(
      [session('a', 0.01), session('b', null)],
      [req(0.01, 'charged', 'a'), req(null, null, 'b')],
    );
    expect(cost?.usd).toBeNull();
    expect(cost?.unpricedRequests).toBe(1);
  });

  it('lets the session total win: requests never add on top, and one naming no session adds no split', () => {
    expect(
      activityCostOf([session('s', 0.01)], [req(0.02, 'estimated'), req(0.5, 'charged', 'gone')]),
    ).toMatchObject({ usd: 0.01, chargedUsd: 0, estimatedUsd: 0.01, requests: 2 });
  });

  it('is null for an activity that filed no session', () => {
    expect(activityCostOf([], [])).toBeNull();
  });
});

describe('the cost column', () => {
  it('marks an estimate, a lower bound and an unpriced activity apart', () => {
    const charged = keyed(0.0123, [req(0.0123, 'charged')]);
    const estimated = keyed(0.0123, [req(0.0123, 'estimated')]);
    const plan = activityCostOf([session('s', 0.0123, 'subscription')], []);
    const partial = keyed(null, [req(0.02, 'charged'), req(null, null)]);
    const none = keyed(null, [req(null, null)]);
    expect(costCell(charged)).toBe('$0.0123');
    expect(costCell(estimated)).toBe('~$0.0123');
    expect(costCell(plan)).toBe('~$0.0123');
    expect(costCell(partial)).toBe('≥$0.0200');
    expect(costCell(none)).toBe('?');
    expect(costCell(keyed(0))).toBe('$0');
    expect(costCell(null)).toBe('–');
  });

  it('formats dollars at a scale a cheap request still shows', () => {
    expect(fmtUsd(0.000_01)).toBe('<$0.0001');
    expect(fmtUsd(0.25)).toBe('$0.2500');
    expect(fmtUsd(12.345)).toBe('$12.35');
  });

  it('is a column of the activity table', () => {
    const rendered = renderTiming(report([row({ cost: keyed(0.25, [req(0.25, 'charged')]) })]));
    const [header, , body] = rendered.split('\n');
    expect(header).toMatch(/cost$/);
    expect(body).toMatch(/\$0\.2500$/);
  });
});

describe('the cost line — the CR total', () => {
  it('totals the priced activities, names the estimated part, and leaves seeded rows out', () => {
    const rows = [
      row({ cost: keyed(0.1, [req(0.1, 'charged')]) }),
      row({ cost: keyed(0.05, [req(0.05, 'estimated')]) }),
      row({ seeded: true, cost: keyed(9) }),
    ];
    expect(costLine(report(rows))).toEqual([
      'cost $0.1500 · $0.0500 of it estimated (API-equivalent, list price)',
    ]);
  });

  it('names a subscription session’s whole total as estimated', () => {
    const rows = [
      row({ cost: keyed(0.1, [req(0.1, 'charged')]) }),
      row({ cost: activityCostOf([session('s', 0.4, 'subscription')], []) }),
    ];
    expect(costLine(report(rows))).toEqual([
      'cost $0.5000 · $0.4000 of it estimated (API-equivalent, list price)',
    ]);
  });

  it('says what it could not price instead of summing it as zero', () => {
    const rows = [
      row({ cost: keyed(0.1) }),
      row({ cost: keyed(null, [req(0.02, 'charged'), req(null, null), req(null, null)]) }),
    ];
    expect(costLine(report(rows))).toEqual([
      'cost $0.1000 · unpriced: 1 activity, 2 requests (≥ $0.0200 of them known)',
    ]);
  });

  it('prints nothing for a report with no cost (built before #15)', () => {
    expect(costLine({ ...report([row()]), cost: null })).toEqual([]);
  });
});

describe('BUDGET — report only', () => {
  it('states uncached input + output against the token cap, and cost against the dollar cap', () => {
    const lines = budgetLines(
      report([
        row({
          cost: keyed(0.5),
          budget: { tokens: 400_000, taskBudgetTokens: 1_600_000, maxBudgetUsd: 2 },
        }),
      ]),
    );
    expect(lines[1]).toContain('report only, stops nothing');
    expect(lines[1]).toContain('never cache reads');
    expect(lines[2]).toContain('developer p1');
    expect(lines[2]).toContain('400k / 1.6M tokens (25%) · $0.5000 / $2.00 (25%)');
  });

  it('prints nothing when no activity has a cap it can be read against', () => {
    expect(
      budgetLines(
        report([row({ budget: { tokens: 1000, taskBudgetTokens: null, maxBudgetUsd: null } })]),
      ),
    ).toEqual([]);
    // A token cap, but a run with no requests: its cache share is unknown.
    expect(
      budgetLines(
        report([row({ budget: { tokens: null, taskBudgetTokens: 400_000, maxBudgetUsd: null } })]),
      ),
    ).toEqual([]);
  });
});

describe('the ATTEMPTS block (run-analysis-service 2.6)', () => {
  it('reads the attempt columns off the record', () => {
    expect(
      attemptColumnsOf({
        timing: { contextMs: 1200, agentLoopMs: 60_000, deliverMs: 800 },
        trigger: { trigger: 'send_back', attemptOfStep: 2 },
        deploySha: 'abcdef1234567',
        captureReadyAt: new Date(),
      }),
    ).toEqual({
      contextMs: 1200,
      agentLoopMs: 60_000,
      deliverMs: 800,
      trigger: 'send_back',
      attemptOfStep: 2,
      deploySha: 'abcdef1234567',
      captureReady: true,
    });
  });

  it('prints one line per attempt, and nothing for records from before the columns', () => {
    expect(renderTiming(report([row()]))).not.toContain('ATTEMPTS');
    const withColumns = report([
      row({
        attempt: {
          contextMs: 1200,
          agentLoopMs: 60_000,
          deliverMs: 800,
          trigger: 'first',
          attemptOfStep: 1,
          deploySha: 'abcdef1234567',
          captureReady: true,
        },
      }),
    ]);
    const out = renderTiming(withColumns);
    expect(out).toContain('ATTEMPTS');
    expect(out).toMatch(/first #1\s+abcdef123 yes/);
  });
});
