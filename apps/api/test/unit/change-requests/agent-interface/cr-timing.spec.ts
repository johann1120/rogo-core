// change-request-agent-interface 1.4 — the timing report behind `pnpm cr:timing`,
// lifted into core so the `cr_timing` tool can read it through a port. The
// existing cr-timing specs prove the numbers and the text; this one proves the
// seam: what the store hands `buildTimingReport`, the helpers the store reads
// with, and the port's getter and fake.

import { crTimingResultSchema } from '@rogo/api-schemas';
import { afterEach, describe, expect, it } from 'vitest';

import {
  FAKE_TIMING_REPOSITORY_ID,
  FakeCrTiming,
} from '../../../../src/change-requests/core/timing/__fakes__/FakeCrTiming.js';
import {
  getCrTiming,
  matchOfRows,
  registerCrTiming,
  resetCrTiming,
} from '../../../../src/change-requests/core/timing/CrTiming.port.js';
import {
  buildIntakeTiming,
  type IntakeTiming,
  intakeIdOfMetadata,
  renderIntakeTiming,
} from '../../../../src/change-requests/core/timing/intake-timing.js';
import {
  afterFirstSubmit,
  buildTimingReport,
  findEvictions,
  panelAgentIdsOf,
  type RequestRow,
  renderTiming,
  requestStats,
  requestWindowOf,
  routeContext,
  routeOverlap,
  seededRecordIds,
  spanOf,
  type TimingRecordSource,
  type TimingSource,
} from '../../../../src/change-requests/core/timing/timing-report.js';
import { renderCrTiming } from '../../../../src/change-requests/core/timing/view.js';
import { crTiming } from '../../../../src/change-requests/features/agent-interface/read-tools.js';

const at = (iso: string): Date => new Date(`2026-10-01T${iso}Z`);

function record(overrides: Partial<TimingRecordSource> = {}): TimingRecordSource {
  return {
    id: 'rec-1',
    activityType: 'developer',
    phaseId: null,
    status: 'success',
    attemptNumber: 1,
    inputData: { stepKey: 'dev--developer/cycle-2' },
    outputData: null,
    errorMessage: null,
    submitAttempts: null,
    lastRejection: null,
    submitRejections: null,
    sessionPath: null,
    timing: null,
    trigger: null,
    deploySha: null,
    captureReadyAt: null,
    startedAt: at('10:00:00'),
    completedAt: at('10:05:00'),
    agentId: null,
    agent: { taskBudgetTokens: 50_000, maxBudgetUsd: 2 },
    ...overrides,
  };
}

function request(overrides: Partial<RequestRow> = {}): RequestRow {
  return {
    agentSessionId: 's-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'rec-1',
    requestIndex: 1,
    provider: 'splash',
    tokensUncachedInput: 1000,
    tokensCachedInput: 3000,
    tokensOutput: 200,
    toolCalls: [],
    retries: 0,
    startedAt: at('10:01:00'),
    firstTokenAt: at('10:01:02'),
    endedAt: at('10:01:10'),
    error: null,
    costUsd: 0.01,
    costSource: 'charged',
    ...overrides,
  };
}

type SessionSource = TimingSource['sessions'][number];

// rec-1's session s-1 on a key route, as the store reads it (tokens-and-cost-everywhere 5.5: id and route evidence).
function session(overrides: Partial<SessionSource> = {}): SessionSource {
  return {
    id: 's-1',
    activityRecordId: 'rec-1',
    metadata: {},
    apiCostUsd: 0.01,
    authMode: 'api_key',
    provider: 'splash',
    model: 'm',
    answeredModel: null,
    tokensInput: 4000,
    tokensOutput: 200,
    tokensCachedInput: 3000,
    ...overrides,
  };
}

function source(overrides: Partial<TimingSource> = {}): TimingSource {
  return {
    cr: { id: 'cr-1', crNumber: 7, title: 'Title', status: 'completed' },
    records: [record()],
    phases: [],
    turns: [],
    sessions: [session()],
    ownRequests: [request()],
    routeRequests: [],
    panelAgents: new Map(),
    toolStats: new Map([['rec-1', { calls: 4, submits: 2, rejected: 1 }]]),
    lastRejections: new Map([['rec-1', 'files: Required']]),
    ...overrides,
  };
}

describe('buildTimingReport', () => {
  it('makes the report from what the store read', () => {
    const report = buildTimingReport(source());
    expect(report).toMatchObject({ crNumber: 7, crId: 'cr-1', crStatus: 'completed' });
    expect(report.criticalPathMs).toBe(300_000);
    const [row] = report.rows;
    expect(row).toMatchObject({
      cycle: 2,
      submits: 2,
      rejected: 1,
      tokensInput: 4000,
      tokensOutput: 200,
      budget: { tokens: 1200, taskBudgetTokens: 50_000, maxBudgetUsd: 2 },
    });
    expect(row?.rejection?.message).toBe('files: Required');
    expect(row?.cost?.usd).toBe(0.01);
    expect(renderTiming(report)).toContain('developer');
  });

  it('names a panel run by the agent the store looked up', () => {
    const panelRecord = record({
      inputData: { panel: { role: 'member', key: 'm1' }, execution: { agentId: 'agent-9' } },
    });
    const report = buildTimingReport(
      source({ records: [panelRecord], panelAgents: new Map([['agent-9', 'claude-x']]) }),
    );
    expect(report.rows[0]).toMatchObject({
      panel: { role: 'member', key: 'm1' },
      agentName: 'claude-x',
    });
  });
});

// One record per cost case, each with its own session and requests, a minute apart.
function recordOf(id: string, minute: number): TimingRecordSource {
  return record({
    id,
    startedAt: at(`10:0${String(minute)}:00`),
    completedAt: at(`10:0${String(minute)}:30`),
  });
}

// tokens-and-cost-everywhere 5.5 (D6): each activity row says whether an estimate contributes to its cost, each session
// split by its own route with its own requests — the rule the web's ~ follows.
describe('cr_timing — the activity cost split', () => {
  afterEach(() => {
    resetCrTiming();
  });

  const CALLER = { kind: 'system', id: 'ops' } as never;
  const CR_ID = '11111111-2222-4333-8444-555555555555';

  async function timed(timingSource: TimingSource) {
    const fake = new FakeCrTiming();
    registerCrTiming(fake);
    fake.put(buildTimingReport({ ...timingSource, cr: { ...timingSource.cr, id: CR_ID } }));
    return crTimingResultSchema.parse(await crTiming(CALLER, { changeRequestId: CR_ID }));
  }

  it('is true on a subscription, false on a charged key route, true on an estimated lower bound, null with no session', async () => {
    const result = await timed(
      source({
        records: [
          recordOf('sub', 1),
          recordOf('key', 2),
          recordOf('bound', 3),
          recordOf('none', 4),
        ],
        sessions: [
          session({
            id: 's-sub',
            activityRecordId: 'sub',
            apiCostUsd: 0.42,
            authMode: 'subscription',
            provider: null,
          }),
          session({ id: 's-key', activityRecordId: 'key', apiCostUsd: 0.01 }),
          session({ id: 's-bound', activityRecordId: 'bound', apiCostUsd: null }),
        ],
        ownRequests: [
          request({
            agentSessionId: 's-key',
            activityRecordId: 'key',
            costUsd: 0.01,
            costSource: 'charged',
          }),
          request({
            agentSessionId: 's-bound',
            activityRecordId: 'bound',
            costUsd: 0.003,
            costSource: 'estimated',
          }),
          request({
            agentSessionId: 's-bound',
            activityRecordId: 'bound',
            costUsd: null,
            costSource: null,
          }),
        ],
      }),
    );
    expect(result.activities.map((a) => [a.costUsd, a.costEstimated, a.costEstimatedUsd])).toEqual([
      [0.42, true, 0.42],
      [0.01, false, 0],
      // Unpriced: no amount, but its known part is an estimate — a lower bound, still marked.
      [null, true, 0.003],
      [null, null, null],
    ]);
    // The totals: the priced activities' sum, and the estimated share of it.
    expect(result.totals).toMatchObject({ costUsd: 0.43, costEstimatedUsd: 0.42 });
    expect(result.text).toContain('of it estimated (API-equivalent, list price)');
  });

  it('is false for a session priced from its charged requests only', async () => {
    const result = await timed(source());
    expect(result.activities[0]).toMatchObject({
      costUsd: 0.01,
      costEstimated: false,
      costEstimatedUsd: 0,
    });
    expect(result.totals.costEstimatedUsd).toBe(0);
  });
});

describe('the store helpers', () => {
  it('seededRecordIds picks the records a seed carried', () => {
    const ids = seededRecordIds([
      { id: 'a', inputData: { seededFrom: 'x' } },
      { id: 'b', inputData: {} },
      { id: 'c', inputData: null },
    ]);
    expect([...ids]).toEqual(['a']);
  });

  it('panelAgentIdsOf reads the agent each panel run ran on, once', () => {
    expect(
      panelAgentIdsOf([
        { agentId: 'row', inputData: { panel: { role: 'consolidator' } } },
        {
          agentId: 'row',
          inputData: { panel: { role: 'member', key: 'm1' }, execution: { agentId: 'ran' } },
        },
        { agentId: 'row', inputData: { panel: { role: 'member', key: 'm2' } } },
        { agentId: 'solo', inputData: {} },
      ]),
    ).toEqual(['row', 'ran']);
  });

  it('requestWindowOf spans the requests and names their providers', () => {
    expect(requestWindowOf([])).toBeNull();
    expect(requestWindowOf([request({ provider: null })])).toBeNull();
    expect(
      requestWindowOf([
        request(),
        request({ provider: 'other', startedAt: at('10:02:00'), endedAt: null }),
      ]),
    ).toEqual({
      providers: ['splash', 'other'],
      span: { start: at('10:01:00').getTime(), end: at('10:02:00').getTime() },
    });
  });
});

describe('CrTiming port', () => {
  afterEach(() => {
    resetCrTiming();
  });

  it('throws until wired, then answers through the fake', async () => {
    expect(() => getCrTiming()).toThrow(/not wired/);
    const fake = new FakeCrTiming();
    registerCrTiming(fake);
    const report = buildTimingReport(source());
    fake.put(report);
    await expect(getCrTiming().report('cr-1')).resolves.toBe(report);
    await expect(getCrTiming().report('missing')).resolves.toBeNull();
    fake.clear();
    await expect(getCrTiming().report('cr-1')).resolves.toBeNull();
  });
});

function intakeTiming(): IntakeTiming {
  return buildIntakeTiming({
    intakeId: 'in-1',
    intake: { number: 3, workItemRef: 'RQ-22', status: 'approved' },
    changeRequests: [
      { key: 'a', changeRequestId: 'cr-1' },
      { key: 'b', changeRequestId: null },
    ],
    sessions: [
      { startedAt: at('09:00:00'), endedAt: at('09:01:30'), apiCostUsd: 0.5 },
      { startedAt: at('09:02:00'), endedAt: null, apiCostUsd: 0.25 },
    ],
    turns: 6,
    requests: [{ tokensUncachedInput: 100, tokensCachedInput: 900, tokensOutput: 50 }],
  });
}

describe('the intake section', () => {
  it('reads the intake off a CR made by change request intake, and no other', () => {
    expect(intakeIdOfMetadata({ origin: { feature: 'cr-intake', id: 'in-1' } })).toBe('in-1');
    expect(intakeIdOfMetadata({ origin: { feature: 'other', id: 'in-1' } })).toBeNull();
    expect(intakeIdOfMetadata(null)).toBeNull();
  });

  it('sums the intake and renders it outside the totals', () => {
    const timing = intakeTiming();
    expect(timing).toMatchObject({
      sessions: 2,
      wallMs: 90_000,
      requests: 1,
      tokensInput: 1000,
      tokensOutput: 50,
      costUsd: 0.75,
    });
    expect(renderIntakeTiming(timing).split('\n')).toEqual([
      "INTAKE 3 of RQ-22, shared by 2 CRs (approved) — outside the CR's totals",
      '  sessions 2  wall 90 s  turns 6  requests 1',
      '  tok_in 1000  tok_out 50  cost $0.7500',
      '  created: a cr-1, b –',
    ]);
  });

  it('renderCrTiming is the title, the report, and the intake after a blank line', () => {
    const report = buildTimingReport(source());
    const intake = intakeTiming();
    expect(renderCrTiming({ report, intake: null })).toBe(`CR-7 Title\n${renderTiming(report)}`);
    expect(renderCrTiming({ report, intake })).toBe(
      `CR-7 Title\n${renderTiming(report)}\n\n${renderIntakeTiming(intake)}`,
    );
  });

  it('the fake answers the view, the intake and the CR number', async () => {
    const fake = new FakeCrTiming();
    const report = buildTimingReport(source());
    fake.put(report);
    await expect(fake.view('cr-1')).resolves.toEqual({ report, intake: null });
    const intake = intakeTiming();
    fake.putIntake(intake);
    await expect(fake.view('cr-1')).resolves.toEqual({ report, intake });
    await expect(fake.view('missing')).resolves.toBeNull();
    await expect(fake.intake('in-1')).resolves.toBe(intake);
    await expect(fake.findByNumber(7)).resolves.toEqual({ kind: 'one', changeRequestId: 'cr-1' });
    await expect(fake.findByNumber(8)).resolves.toEqual({ kind: 'none' });
    fake.put({ ...report, crId: 'cr-2' });
    await expect(fake.findByNumber(7)).resolves.toEqual({ kind: 'many', count: 2 });
  });

  it('the fake lists every change request a number names, newest first, and each repository’s newest', async () => {
    const fake = new FakeCrTiming();
    const report = buildTimingReport(source());
    const repoB = '00000000-0000-4000-8000-0000000000bb';
    fake.put(report, { createdAt: new Date('2026-10-01T10:00:00Z') });
    fake.putCr({
      changeRequestId: 'cr-9',
      repositoryId: repoB,
      crNumber: 7,
      title: 'Other',
      status: 'design',
      createdAt: new Date('2026-10-02T10:00:00Z'),
    });
    fake.putCr({
      changeRequestId: 'cr-12',
      repositoryId: repoB,
      crNumber: 12,
      title: 'Late',
      status: 'draft',
    });

    const listed = await fake.listByNumber(7);
    expect(listed.map((row) => row.changeRequestId)).toEqual(['cr-9', 'cr-1']);
    expect(listed[1]).toEqual({
      changeRequestId: 'cr-1',
      repositoryId: FAKE_TIMING_REPOSITORY_ID,
      crNumber: 7,
      title: 'Title',
      status: 'completed',
      createdAt: new Date('2026-10-01T10:00:00Z'),
    });
    await expect(fake.listByNumber(8)).resolves.toEqual([]);
    // findByNumber reads the same rows, and answers as before.
    await expect(fake.findByNumber(7)).resolves.toEqual({ kind: 'many', count: 2 });
    await expect(fake.findByNumber(12)).resolves.toEqual({ kind: 'one', changeRequestId: 'cr-12' });
    await expect(fake.findByNumber(8)).resolves.toEqual({ kind: 'none' });
    await expect(fake.newestPerRepository([FAKE_TIMING_REPOSITORY_ID, repoB])).resolves.toEqual(
      new Map([
        [FAKE_TIMING_REPOSITORY_ID, 7],
        [repoB, 12],
      ]),
    );
    await expect(fake.newestPerRepository([repoB])).resolves.toEqual(new Map([[repoB, 12]]));
    fake.clear();
    await expect(fake.listByNumber(7)).resolves.toEqual([]);
  });

  it('matchOfRows: one, many or none', () => {
    const row = {
      changeRequestId: 'cr-1',
      repositoryId: FAKE_TIMING_REPOSITORY_ID,
      crNumber: 7,
      title: 'Title',
      status: 'completed',
      createdAt: new Date(0),
    };
    expect(matchOfRows([])).toEqual({ kind: 'none' });
    expect(matchOfRows([row])).toEqual({ kind: 'one', changeRequestId: 'cr-1' });
    expect(matchOfRows([row, { ...row, changeRequestId: 'cr-2' }])).toEqual({
      kind: 'many',
      count: 2,
    });
  });
});

// A captured turn of rec-1, stamped at its end (both harnesses record that truthfully).
function turnEndingAt(endedAt: Date): TimingSource['turns'][number] {
  return {
    activityRecordId: 'rec-1',
    tokensInput: 10,
    tokensOutput: 5,
    startedAt: endedAt,
    endedAt,
  };
}

// CR-15 — a request the harness recorded no start for (a Codex rollout record:
// no start, no first token, ended at the record's timestamp) keeps every count,
// token and cost, and adds no model time, wait, interval or window.
describe('requests with no recorded start', () => {
  const untimed = (overrides: Partial<RequestRow> = {}): RequestRow =>
    request({ startedAt: null, firstTokenAt: null, costSource: 'estimated', ...overrides });
  // Another CR's session on the same provider, in flight the whole time.
  const otherCr = request({
    agentSessionId: 's-9',
    changeRequestId: 'cr-2',
    activityRecordId: 'rec-9',
    startedAt: at('09:00:00'),
    firstTokenAt: at('09:00:01'),
    endedAt: at('11:00:00'),
  });

  it('a ten-minute tool gap between two untimed calls adds no model, generation or wait time, and no overlap', () => {
    const calls = [
      untimed({ requestIndex: 1, endedAt: at('10:01:00') }),
      untimed({ requestIndex: 2, endedAt: at('10:11:00') }),
    ];
    const route = routeContext(calls, [otherCr]);

    expect(requestStats(calls, route)).toMatchObject({
      requests: 2,
      modelMs: 0,
      generationMs: 0,
      firstTokenMs: 0,
      firstTokenP50Ms: null,
      firstTokenMaxMs: null,
      span: null,
      outputTokens: 400,
    });
    expect(routeOverlap(calls, route.requests)).toEqual({
      sessions: 0,
      otherCrSessions: 0,
      overlapMs: 0,
    });
    expect(spanOf(calls)).toBeNull();
    // No window, so no other CR's requests are read for it at all.
    expect(requestWindowOf(calls)).toBeNull();
  });

  it('keeps every total of a mixed set, and times only the timed requests', () => {
    const timed = request({ requestIndex: 1, toolCalls: ['read'] });
    const mixed = [
      timed,
      untimed({
        requestIndex: 2,
        tokensUncachedInput: 500,
        tokensCachedInput: 4500,
        tokensOutput: 50,
        toolCalls: ['read', 'bash'],
        retries: 2,
        endedAt: at('10:20:00'),
        costUsd: 0.002,
      }),
      untimed({
        requestIndex: 3,
        tokensOutput: 0,
        error: 'stream closed',
        endedAt: at('10:21:00'),
        costUsd: null,
        costSource: null,
      }),
    ];
    const stats = requestStats(mixed, routeContext(mixed, []));

    expect(stats).toMatchObject({
      requests: 3,
      sessions: 1,
      failed: 1,
      retries: 2,
      toolCalls: 3,
      // 10:01:00 → 10:01:10 and its 2 s wait: the timed request's alone.
      modelMs: 10_000,
      generationMs: 8000,
      firstTokenMs: 2000,
      firstTokenP50Ms: 2000,
      cachedTokens: 3000 + 4500 + 3000,
      prefilledTokens: 1000 + 500 + 1000,
      outputTokens: 250,
      span: { start: at('10:01:00').getTime(), end: at('10:01:10').getTime() },
    });
    expect(spanOf(mixed)).toEqual(stats.span);
    expect(requestWindowOf(mixed)).toEqual({ providers: ['splash'], span: stats.span });

    // The session's total is its priced requests' (0.01 + 0.002), so the split keeps their figures.
    const [row] = buildTimingReport(
      source({ ownRequests: mixed, sessions: [session({ apiCostUsd: 0.012 })] }),
    ).rows;
    expect(row?.cost).toMatchObject({
      chargedUsd: 0.01,
      estimatedUsd: 0.002,
      requests: 3,
      unpricedRequests: 1,
    });
    // The cache share counts every request, timed or not.
    expect(row?.requests).toMatchObject({ requests: 3, cachedTokens: 10_500, modelMs: 10_000 });
  });

  it('keeps the requests and output after the first submit, with no model time', () => {
    const session = [
      untimed({ requestIndex: 1, toolCalls: ['submit_design_triage'] }),
      untimed({ requestIndex: 2, tokensOutput: 70, endedAt: at('10:30:00') }),
      untimed({ requestIndex: 3, tokensOutput: 30, endedAt: at('10:40:00') }),
    ];
    expect(afterFirstSubmit(session)).toEqual({ requests: 2, outputTokens: 100, modelMs: 0 });
  });

  it('detects an eviction from tokens, with its timing unknown when either request is untimed', () => {
    // A 10k prompt, then one that read none of it back from the cache.
    const before = { tokensUncachedInput: 1000, tokensCachedInput: 9000 };
    const after = { tokensUncachedInput: 11_000, tokensCachedInput: 0 };
    const pairs: [RequestRow, RequestRow][] = [
      [untimed({ requestIndex: 1, ...before }), request({ requestIndex: 2, ...after })],
      [request({ requestIndex: 1, ...before }), untimed({ requestIndex: 2, ...after })],
    ];
    for (const pair of pairs) {
      const [eviction, ...rest] = findEvictions(pair, routeContext(pair, [otherCr]));
      expect(rest).toEqual([]);
      expect(eviction).toMatchObject({
        requestIndex: 2,
        previousPromptTokens: 10_000,
        reprefilledTokens: 10_000,
        firstTokenMs: null,
        sameStackOverlap: null,
      });
    }

    // Timed on both sides, the same pair reads its wait and the busy route.
    const timedPair = [
      request({ requestIndex: 1, ...before }),
      request({
        requestIndex: 2,
        ...after,
        startedAt: at('10:02:00'),
        firstTokenAt: at('10:02:05'),
        endedAt: at('10:02:30'),
      }),
    ];
    expect(findEvictions(timedPair, routeContext(timedPair, [otherCr]))).toMatchObject([
      { requestIndex: 2, firstTokenMs: 5000, sameStackOverlap: true },
    ]);
  });

  it('never bridges an eviction window over an untimed request between two timed ones', () => {
    const before = { tokensUncachedInput: 1000, tokensCachedInput: 9000 };
    const session = [
      request({ requestIndex: 1, ...before }),
      untimed({ requestIndex: 2, tokensUncachedInput: 500, tokensCachedInput: 9500 }),
      request({
        requestIndex: 3,
        tokensUncachedInput: 12_000,
        tokensCachedInput: 0,
        startedAt: at('10:05:00'),
        firstTokenAt: at('10:05:04'),
        endedAt: at('10:05:20'),
      }),
    ];
    // The predecessor of 3 is the untimed 2, not the timed 1.
    expect(findEvictions(session, routeContext(session, [otherCr]))).toMatchObject([
      { requestIndex: 3, previousPromptTokens: 10_000, firstTokenMs: null, sameStackOverlap: null },
    ]);
  });

  it('takes an all-untimed activity loop from its turns, and leaves it unknown without them', () => {
    const ownRequests = [
      untimed({ requestIndex: 1, endedAt: at('10:01:00') }),
      untimed({ requestIndex: 2, endedAt: at('10:04:00') }),
    ];
    const withTurns = buildTimingReport(
      source({ ownRequests, turns: [turnEndingAt(at('10:00:30')), turnEndingAt(at('10:03:30'))] }),
    );
    expect(withTurns.rows[0]).toMatchObject({ agentMs: 180_000 });
    expect(withTurns.rows[0]?.requests).toMatchObject({ requests: 2, modelMs: 0, span: null });

    const withoutTurns = buildTimingReport(source({ ownRequests }));
    expect(withoutTurns.rows[0]?.agentMs).toBeNull();
    expect(withoutTurns.rows[0]?.requests).toMatchObject({ requests: 2, modelMs: 0 });
  });
});
