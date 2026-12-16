// What `pnpm cr:timing` and `pnpm cr:why` say about a refused submit
// (agent-submit-reliability-and-diagnosis 1c / 1g), and — since
// pipeline-efficiency #6 — what `cr:timing` makes of the model requests:
// evictions, same-route overlap, and the per-request roll-up.
//
// The rendering is the feature here. On 2026-09-21 the `sub` column showed
// `4!` twice and the run still took an hour to explain, because a count with
// no cause is a count that gets read past. So these assert on the SENTENCE:
// that the paths, the codes and the refusal text reach the screen, that a
// byte-count placeholder is reported as a deleted reason rather than printed
// as one, and that `cr:why` ends with the activity that stopped the CR.
//
// Pure: both renderers take a report and return a string, so nothing here
// needs a database.

import { describe, expect, it } from 'vitest';

import type {
  RequestRow,
  RouteRequest,
  TimingReport,
  TimingRow,
} from '../../../scripts/cr-timing.js';
import {
  afterFirstSubmit,
  callsSubmit,
  findEvictions,
  followUpLines,
  lastRejectionOf,
  planLines,
  planShapeOf,
  prefillFrom,
  prefillLines,
  renderTiming,
  requestLines,
  requestStats,
  requestView,
  routeContext,
  routeOverlap,
  summarizeRejections,
} from '../../../scripts/cr-timing.js';
import { renderWhy } from '../../../scripts/cr-why.js';

function row(overrides: Partial<TimingRow> = {}): TimingRow {
  return {
    activityType: 'solution_architect',
    phase: null,
    cycle: 1,
    status: 'success',
    seeded: false,
    attemptNumber: 1,
    startedAt: new Date('2026-09-21T12:00:00Z'),
    completedAt: new Date('2026-09-21T12:08:00Z'),
    wallMs: 480_000,
    agentMs: 400_000,
    turns: 30,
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
    toolsPerTurn: 2,
    tokensInput: 117_000,
    tokensOutput: 628,
    requests: null,
    ...overrides,
  };
}

function report(rows: TimingRow[], crStatus = 'blocked'): TimingReport {
  return {
    crNumber: 28,
    crId: '11111111-2222-3333-4444-555555555555',
    title: 'Refresh README status stamp',
    crStatus,
    rows,
    totalWallMs: 480_000,
    criticalPathMs: 480_000,
    agentLoopMs: 400_000,
    totalTokensInput: rows.reduce((n, r) => n + r.tokensInput, 0),
    totalTokensOutput: rows.reduce((n, r) => n + r.tokensOutput, 0),
    slowest: rows[0] ?? null,
    resubmitted: rows.filter((r) => r.submits > 1).toSorted((a, b) => b.submits - a.submits),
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
  };
}

const draftWithRejection = {
  shape: 'structured_draft',
  contractId: 'solution_design@1',
  rejections: [
    { kind: 'gate', issues: [{ path: 'decisions', code: 'custom' }] },
    {
      kind: 'schema',
      issues: [
        { path: 'assumptions', code: 'invalid_type' },
        { path: 'risks.0.impact', code: 'too_big' },
      ],
    },
  ],
};

describe('lastRejectionOf — which of the two sources wins', () => {
  it('prefers the activity record column over the captured tool result', () => {
    const found = lastRejectionOf(
      'assumptions: expected object, received string',
      '[104 bytes]',
      null,
    );
    expect(found?.message).toBe('assumptions: expected object, received string');
    expect(found?.redacted).toBe(false);
  });

  it('falls back to the captured tool result for a row written before the column', () => {
    const found = lastRejectionOf(null, 'submit_design: payload fails its schema', null);
    expect(found?.message).toBe('submit_design: payload fails its schema');
  });

  it('flattens a multi-line refusal onto one line', () => {
    const found = lastRejectionOf(null, 'line one\n  line two\n\nline three', null);
    expect(found?.message).toBe('line one line two line three');
  });

  it('reports a byte-count placeholder as a deleted reason, not as the reason', () => {
    const found = lastRejectionOf(null, '[104 bytes]', null);
    expect(found?.redacted).toBe(true);
    expect(found?.message).toBeNull();
  });

  it('takes the kind and the field paths from the LAST recorded rejection', () => {
    const found = lastRejectionOf(null, undefined, draftWithRejection);
    expect(found?.kind).toBe('schema');
    expect(found?.issues).toEqual([
      { path: 'assumptions', code: 'invalid_type' },
      { path: 'risks.0.impact', code: 'too_big' },
    ]);
  });

  it('is null when nothing recorded anything', () => {
    expect(lastRejectionOf(null, undefined, null)).toBeNull();
    expect(lastRejectionOf('   ', '', {})).toBeNull();
  });
});

describe('cr:timing — the RESUBMITS block says why', () => {
  it('carries the paths, the codes and the refusal under each resubmitting activity', () => {
    const rendered = renderTiming(
      report([
        row({
          submits: 4,
          rejected: 4,
          rejection: lastRejectionOf(
            'assumptions: expected object, received string',
            undefined,
            draftWithRejection,
          ),
        }),
      ]),
    );
    expect(rendered).toContain('solution_architect        4 submits, 4 rejected');
    expect(rendered).toContain(
      'last rejection: schema · assumptions invalid_type, risks.0.impact too_big · ' +
        'assumptions: expected object, received string',
    );
  });

  it('names the redaction rather than printing a byte count as a reason', () => {
    const rendered = renderTiming(
      report([
        row({ submits: 4, rejected: 4, rejection: lastRejectionOf(null, '[104 bytes]', null) }),
      ]),
    );
    expect(rendered).toContain('last rejection: text redacted at capture');
    expect(rendered).not.toContain('last rejection: [104 bytes]');
  });

  it('says so out loud when an activity resubmitted and nothing recorded why', () => {
    const rendered = renderTiming(report([row({ submits: 2, rejected: 1 })]));
    expect(rendered).toContain('last rejection: not recorded');
  });

  it('leaves a clean run untouched — no RESUBMITS block at all', () => {
    expect(renderTiming(report([row()]))).not.toContain('RESUBMITS');
  });
});

describe('cr:why — one screen that answers why it stopped', () => {
  const stopped = row({
    status: 'failed',
    submits: 4,
    rejected: 4,
    submitAttempts: 4,
    errorMessage: 'solution_architect hit maxTurns\nbefore calling submit_design',
    sessionPath: '/data/harness/dsh/sessions/abc/session.jsonl',
    rejection: lastRejectionOf(
      'assumptions: expected object, received string',
      undefined,
      draftWithRejection,
    ),
  });

  it('prints the stop reason, the submits, the refusal and the session file', () => {
    const rendered = renderWhy(report([stopped]));
    expect(rendered).toContain(
      'stop      solution_architect hit maxTurns before calling submit_design',
    );
    expect(rendered).toContain('submits   4, all rejected');
    expect(rendered).toContain('rejected  schema · assumptions invalid_type');
    expect(rendered).toContain('session   /data/harness/dsh/sessions/abc/session.jsonl');
  });

  it('ends with the activity that stopped the CR and its cause', () => {
    expect(renderWhy(report([row(), stopped]))).toContain(
      'WHY  solution_architect [failed] — 4 submits, 4 rejected — schema · assumptions invalid_type',
    );
  });

  it("prefers the executor's own submit count over the turn-derived one", () => {
    const rendered = renderWhy(report([row({ submits: 2, submitAttempts: 17, rejected: 17 })]));
    expect(rendered).toContain('submits   17, all rejected');
  });

  it('gives a step that delivered first time its row and nothing else', () => {
    expect(renderWhy(report([row({ submits: 1, rejected: 0 })]))).not.toContain('submits ');
  });

  it('falls back to the CR status when every activity reached success', () => {
    expect(renderWhy(report([row()], 'completed'))).toContain(
      'WHY  no activity failed; the CR is completed',
    );
  });

  it('names the open activity without claiming a blocked CR is still moving', () => {
    expect(renderWhy(report([row({ status: 'in_progress' })], 'blocked'))).toContain(
      'WHY  no activity failed; the CR is blocked — solution_architect is in_progress',
    );
  });

  it('keeps a seeded record out of the detail lines — its run belongs to another CR', () => {
    const rendered = renderWhy(
      report([{ ...stopped, seeded: true, status: 'success' }, row({ status: 'running' })]),
    );
    expect(rendered).toContain('solution_architect [seeded]');
    expect(rendered).not.toContain('/data/harness/dsh/sessions/abc/session.jsonl');
  });
});

// headless-completion-checks Phase 9 — which completion check each follow-up
// came from, counted across the CR (seeded rows left out).
describe('follow-ups by check', () => {
  it('counts each check across rows, most frequent first', () => {
    const lines = followUpLines(
      report([
        row({ followUps: 2, followUpChecks: ['submit-called', 'last-submit-accepted'] }),
        row({ activityType: 'developer', followUps: 1, followUpChecks: ['submit-called'] }),
        row({ seeded: true, followUps: 1, followUpChecks: ['developer.repo-checks-pass'] }),
      ]),
    );
    expect(lines).toEqual(['', 'FOLLOW-UPS by check: submit-called 2 · last-submit-accepted 1']);
  });

  it('says nothing when no run was followed up', () => {
    expect(followUpLines(report([row()]))).toEqual([]);
    expect(renderTiming(report([row()]))).not.toContain('FOLLOW-UPS');
  });
});

// pipeline-efficiency #6 — the refusals now survive the close in
// `submit_rejections`; the draft's `output_data.rejections` is the fallback
// for a record still running.
describe('refusals kept at close', () => {
  const kept = [{ kind: 'gate', issues: [{ path: 'decisions', code: 'custom' }] }];

  it('takes the kind and paths from submit_rejections before the draft', () => {
    const found = lastRejectionOf(null, undefined, draftWithRejection, kept);
    expect(found?.kind).toBe('gate');
    expect(found?.issues).toEqual([{ path: 'decisions', code: 'custom' }]);
  });

  it('reads them off a closed record whose output_data is the result, not the draft', () => {
    const found = lastRejectionOf(null, undefined, { shape: 'design', summary: 'x' }, kept);
    expect(found?.kind).toBe('gate');
  });

  it('counts wiped refusals only on runs that called a submit tool, and skips seeded ones', () => {
    const summary = summarizeRejections([
      {
        submitRejections: [{ kind: 'schema', issues: [{ path: 'summary', code: 'too_big' }] }],
        outputData: null,
        seeded: false,
        submitted: true,
      },
      { submitRejections: null, outputData: draftWithRejection, seeded: false, submitted: true },
      { submitRejections: null, outputData: { shape: 'x' }, seeded: false, submitted: true },
      { submitRejections: null, outputData: null, seeded: false, submitted: false },
      { submitRejections: kept, outputData: null, seeded: true, submitted: true },
    ]);
    expect(summary).toMatchObject({
      total: 3,
      schema: 2,
      whollyCosmetic: 1,
      mixed: 1,
      gate: 1,
      unmeasuredActivities: 1,
    });
  });

  it('names the cause of a missing record: wiped at close, not "predates it"', () => {
    const rendered = renderTiming({
      ...report([row()]),
      rejections: {
        total: 0,
        schema: 0,
        whollyCosmetic: 0,
        mixed: 0,
        gate: 0,
        cappedPaths: [],
        unmeasuredActivities: 21,
      },
    });
    expect(rendered).toContain(
      'REJECTIONS not recorded — 21 activities closed before refusals were kept (wiped at close)',
    );
    expect(rendered).not.toContain('predate');
  });
});

describe('PREFILL', () => {
  // CR-3's shape: 16 runs recorded their prompt bytes, prior_output rode on 9.
  const metas = Array.from({ length: 16 }, (_, i) => ({
    promptBytes: {
      userMessage: 10_240,
      systemPrompt: 5120,
      ...(i === 0 && { outputSchema: 79_360 }),
      // A field this reader does not know yet must not break it.
      ...(i === 1 && { somethingNew: 4096 }),
      sections: { task: 1024, ...(i < 9 && { prior_output: 7168 }) },
    },
  }));

  it("counts every run that recorded its prompt bytes, not the biggest section's runs", () => {
    const prefill = prefillFrom([...metas, { unrelated: true }, null]);
    expect(prefill.runs).toBe(16);
    expect(prefill.slices[0]).toEqual({ name: 'prior_output', bytes: 9 * 7168, runs: 9 });
    const lines = prefillLines({
      ...report([row()]),
      prefill: prefill.slices,
      prefillUserMessageBytes: prefill.userMessageBytes,
      prefillSystemPromptBytes: prefill.systemPromptBytes,
      prefillOutputSchemaBytes: prefill.outputSchemaBytes,
      prefillRuns: prefill.runs,
    });
    expect(lines[1]).toBe(
      'PREFILL 318KB across 16 runs · user message 160KB · system prompt 80KB · output schema 78KB',
    );
    expect(lines.join('\n')).not.toContain('+ runs');
  });
});

// ── model requests ──────────────────────────────────────────────────────────

const T0 = Date.parse('2026-09-25T17:20:00Z');
const at = (s: number): Date => new Date(T0 + s * 1000);

// One request: seconds from T0 for start / first token / end, and the
// prefilled and cache-read input.
function req(
  requestIndex: number,
  [start, first, end]: [number, number | null, number | null],
  [uncached, cached]: [number, number],
  overrides: Partial<RequestRow> = {},
): RequestRow {
  return {
    agentSessionId: 'sess-a',
    activityRecordId: 'rec-a',
    changeRequestId: 'cr-3',
    provider: 'ollama',
    requestIndex,
    tokensUncachedInput: uncached,
    tokensCachedInput: cached,
    tokensOutput: 500,
    toolCalls: ['read_file'],
    retries: 0,
    startedAt: at(start),
    firstTokenAt: first === null ? null : at(first),
    endedAt: end === null ? null : at(end),
    error: null,
    ...overrides,
  };
}

// Four requests on one session; the third lost its cache (60 s first token).
const sessionA: RequestRow[] = [
  req(1, [0, 5, 20], [30_000, 0]),
  req(2, [22, 23, 40], [1500, 29_800]),
  req(3, [45, 105, 130], [31_000, 2000]),
  req(4, [131, 132, 150], [1000, 33_000]),
];

function other(
  agentSessionId: string,
  changeRequestId: string,
  [start, end]: [number, number],
  provider = 'ollama',
): RouteRequest {
  return {
    agentSessionId,
    changeRequestId,
    provider,
    tokensCachedInput: 0,
    startedAt: at(start),
    endedAt: at(end),
  };
}

describe('evictions', () => {
  it('flags a mid-session request whose cache read fell below half the previous prompt', () => {
    expect(findEvictions(sessionA, routeContext(sessionA, []))).toEqual([
      {
        agentSessionId: 'sess-a',
        activityRecordId: 'rec-a',
        requestIndex: 3,
        provider: 'ollama',
        previousPromptTokens: 31_300,
        cachedTokens: 2000,
        reprefilledTokens: 29_300,
        firstTokenMs: 60_000,
        sameStackOverlap: false,
      },
    ]);
  });

  it('says whether this stack had something else on the route in the eviction window', () => {
    // Window: request 2's end (40 s) → request 3's first token (105 s).
    const busy = routeContext(sessionA, [other('sess-b', 'cr-9', [50, 70])]);
    expect(findEvictions(sessionA, busy)[0]?.sameStackOverlap).toBe(true);
    const elsewhere = routeContext(sessionA, [other('sess-b', 'cr-9', [50, 70], 'openrouter')]);
    expect(findEvictions(sessionA, elsewhere)[0]?.sameStackOverlap).toBe(false);
    const after = routeContext(sessionA, [other('sess-b', 'cr-9', [106, 120])]);
    expect(findEvictions(sessionA, after)[0]?.sameStackOverlap).toBe(false);
    const unrecorded = sessionA.map((r) => ({ ...r, provider: null }));
    expect(findEvictions(unrecorded, routeContext(unrecorded, []))[0]?.sameStackOverlap).toBeNull();
  });

  it('is not an eviction on a route that never served a cache read', () => {
    const uncached = [
      req(1, [0, 5, 20], [30_000, 0], { provider: 'openrouter' }),
      req(2, [22, 30, 40], [32_000, 0], { provider: 'openrouter' }),
    ];
    expect(findEvictions(uncached, routeContext(uncached, []))).toEqual([]);
  });

  it('reads a prompt smaller than the one before as a compaction, not an eviction', () => {
    const compacted = [
      req(1, [0, 5, 20], [30_000, 0]),
      req(2, [22, 23, 40], [1000, 30_000]),
      req(3, [45, 50, 60], [10_000, 0]),
    ];
    expect(findEvictions(compacted, routeContext(compacted, []))).toEqual([]);
  });

  it('ignores a loss too small to be worth reading twice', () => {
    const small = [
      req(1, [0, 1, 5], [3000, 0]),
      req(2, [6, 7, 10], [200, 2900]),
      req(3, [11, 12, 15], [3000, 1200]),
    ];
    expect(findEvictions(small, routeContext(small, []))).toEqual([]);
  });

  it('measures against the last request that carried a prompt, past a failed one', () => {
    const withFailure = [
      req(1, [0, 5, 20], [30_000, 0]),
      req(2, [22, null, null], [0, 0], { error: 'socket hang up' }),
      req(3, [30, 70, 90], [31_000, 0]),
    ];
    const cachingElsewhere = [{ ...other('sess-z', 'cr-9', [0, 1]), tokensCachedInput: 5000 }];
    const found = findEvictions(withFailure, routeContext(withFailure, cachingElsewhere));
    expect(found.map((e) => [e.requestIndex, e.previousPromptTokens])).toEqual([[3, 30_000]]);
  });
});

describe('same-route overlap', () => {
  it('counts other sessions on the same provider and the time both were in flight', () => {
    const own = sessionA.slice(0, 2); // [0,20] and [22,40]
    const route = [
      ...own,
      other('sess-b', 'cr-3', [10, 30]), // a parallel step of this CR
      other('sess-c', 'cr-9', [35, 60]), // another CR on this stack
      other('sess-d', 'cr-9', [0, 100], 'openrouter'), // another route
      other('sess-e', 'cr-9', [41, 44]), // on the route, but in a gap
    ];
    // Theirs merged: [10,30] [35,60]; ∩ mine: 10 + 8 + 5 s.
    expect(routeOverlap(own, route)).toEqual({
      sessions: 2,
      otherCrSessions: 1,
      overlapMs: 23_000,
    });
  });

  it("never counts the activity's own sessions", () => {
    expect(routeOverlap(sessionA, sessionA)).toEqual({
      sessions: 0,
      otherCrSessions: 0,
      overlapMs: 0,
    });
  });
});

describe('request aggregation', () => {
  const failed = req(5, [151, null, null], [0, 0], {
    error: 'socket hang up',
    retries: 2,
    toolCalls: [],
    tokensOutput: 0,
  });
  const requests = [...sessionA, failed];

  it('sums model time, first-token wait and generation, with p50 and max per request', () => {
    const stats = requestStats(requests, routeContext(requests, []));
    expect(stats).toMatchObject({
      requests: 5,
      sessions: 1,
      failed: 1,
      retries: 2,
      toolCalls: 4,
      modelMs: 142_000,
      firstTokenMs: 67_000,
      firstTokenP50Ms: 1000,
      firstTokenMaxMs: 60_000,
      generationMs: 75_000,
      cachedTokens: 64_800,
      prefilledTokens: 63_500,
      outputTokens: 2000,
      span: { start: T0, end: T0 + 151_000 },
    });
    expect(stats.evictions).toHaveLength(1);
  });

  it("rolls up per activity record, with each one's overlap, and for the whole CR", () => {
    const reviewer = [
      req(1, [10, 12, 30], [20_000, 0], { agentSessionId: 'sess-r', activityRecordId: 'rec-r' }),
    ];
    const view = requestView([...sessionA, ...reviewer], []);
    expect(view.byRecord.get('rec-a')?.requests).toBe(4);
    expect(view.byRecord.get('rec-r')?.overlap).toEqual({
      sessions: 1,
      otherCrSessions: 0,
      overlapMs: 18_000,
    });
    expect(view.total?.requests).toBe(5);
    expect(requestView([], []).total).toBeNull();
  });
});

describe('cr:timing — the REQUESTS block', () => {
  const failed = req(5, [151, null, null], [0, 0], {
    error: 'socket hang up',
    retries: 2,
    toolCalls: [],
    tokensOutput: 0,
  });
  const view = requestView([...sessionA, failed], []);
  const withRequests = report([
    row({ activityType: 'request_intake', requests: view.byRecord.get('rec-a') ?? null }),
  ]);
  const rendered = renderTiming({ ...withRequests, requests: view.total });

  it('prints where the model time went and the cache share', () => {
    expect(rendered).toContain(
      'REQUESTS 5 in 1 session · 4 tool calls · model time 2m22s · ' +
        'first-token wait 1m07s (47%) · generation 1m15s (53%)',
    );
    expect(rendered).toContain(
      '  per request: first token p50 1.0s, max 1m00s · 1 failed · 2 transport retries',
    );
    expect(rendered).toContain('  input 128k: cache read 65k (51%) · prefilled 64k · output 2k');
  });

  it('counts evictions and says when nothing of this stack was on the route', () => {
    expect(rendered).toContain(
      '  EVICTIONS 1 · 29k tokens re-prefilled · 1m00s waiting for their first token',
    );
    expect(rendered).toContain(
      '1 eviction with no same-stack overlap — another stack or another client on the route',
    );
  });

  it('says so when the model runs recorded no requests at all', () => {
    expect(requestLines(report([row()]))).toEqual([
      '',
      'REQUESTS none recorded for 1 model run — their harness keeps no per-request record, ' +
        'or they ran before it was kept',
    ]);
  });
});

// One request of the triage session below: its output and the tools it called.
const triageReq = (
  requestIndex: number,
  [start, end]: [number, number],
  tokensOutput: number,
  toolCalls: string[],
  agentSessionId = 'sess-t',
): RequestRow =>
  req(requestIndex, [start, start + 1, end], [1000, 20_000], {
    agentSessionId,
    tokensOutput,
    toolCalls,
  });

// Plan #1's measure: what a step spent after its first submit — the cost of
// refused submits (CR-3: 117k tokens, ~18 min).
describe('after first submit', () => {
  it('matches a submit by its tail, bare name included, and nothing else', () => {
    expect(callsSubmit(['mcp__rogo_design_triage__submit_design_triage'])).toBe(true);
    // CR-3's triages: the bare name, refused by dsh, payload generated anyway.
    expect(callsSubmit(['read_file', 'submit_design_triage'])).toBe(true);
    expect(callsSubmit(['mcp__outer__mcp__rogo_solution_design__submit_design'])).toBe(true);
    expect(callsSubmit(['mcp__rogo_x__resubmit_design', 'report_step', 'read_file'])).toBe(false);
    expect(callsSubmit([])).toBe(false);
  });

  const triage = [
    triageReq(1, [0, 30], 2000, ['read_file', 'read_file']),
    triageReq(2, [31, 90], 9000, ['submit_design_triage']), // the first submit
    triageReq(3, [91, 150], 9500, ['mcp__rogo_design_triage__submit_design_triage']), // re-sent
    triageReq(4, [151, 160], 300, ['report_step']),
    triageReq(5, [170, 175], 100, []), // a follow-up prompt's reply
  ];

  it('sums every request after the first submit in its session, follow-ups included', () => {
    expect(afterFirstSubmit(triage)).toEqual({
      requests: 3,
      outputTokens: 9900,
      modelMs: 73_000,
    });
  });

  it('is null when no session submitted, or nothing came after the submit', () => {
    expect(afterFirstSubmit(triage.slice(0, 1))).toBeNull();
    expect(afterFirstSubmit(triage.slice(0, 2))).toBeNull();
  });

  it('keeps sessions apart: a second session counts only after its own submit', () => {
    const retry = [
      triageReq(1, [200, 230], 1000, ['read_file'], 'sess-u'),
      triageReq(2, [231, 260], 8000, ['submit_design_triage'], 'sess-u'),
    ];
    expect(afterFirstSubmit([...triage, ...retry])?.requests).toBe(3);
  });

  it('prints the total in the REQUESTS block and the share per activity', () => {
    const view = requestView(triage, []);
    const rendered = renderTiming({
      ...report([
        row({ activityType: 'design_triage', requests: view.byRecord.get('rec-a') ?? null }),
      ]),
      requests: view.total,
    });
    expect(rendered).toContain(
      '  after first submit: 10k out (47%) · 1m13s model time · 3 requests in 1 activity',
    );
    expect(rendered).toContain('after first submit: 10k out (47%), 1m13s model time');
  });

  it('prints nothing for a CR where no step sent anything after its submit', () => {
    const view = requestView(triage.slice(0, 2), []);
    const rendered = renderTiming({
      ...report([row({ requests: view.byRecord.get('rec-a') ?? null })]),
      requests: view.total,
    });
    expect(rendered).not.toContain('after first submit');
  });
});

// A release planner record as `timingReport` reads it, for the PLAN block.
function planner(outputData: unknown, cycle = 1, seededFrom?: string) {
  return {
    activityType: 'release_planner',
    inputData: {
      stepKey: `default-cr-3--release_planner/cycle-${String(cycle)}`,
      ...(seededFrom === undefined ? {} : { seededFrom }),
    },
    outputData,
  };
}

function files(...paths: string[]) {
  return paths.map((path) => ({ path, status: 'new' }));
}

describe('PLAN — phases per CR and files per phase', () => {
  it('reads the last release planner record that carries a plan, counting distinct paths', () => {
    const plan = planShapeOf([
      planner({ payload: { phases: [{ id: 'P1', files: files('a.ts') }] } }),
      { activityType: 'plan_review_l1', inputData: null, outputData: { payload: { phases: [] } } },
      planner(
        {
          payload: {
            phases: [
              { id: 'server-core', files: files('a.ts', 'b.ts', 'b.ts') },
              { id: 'closeout', files: [] },
            ],
          },
        },
        2,
      ),
      planner(null, 3),
    ]);
    expect(plan).toEqual({
      cycle: 2,
      seeded: false,
      phases: [
        { id: 'server-core', files: 2 },
        { id: 'closeout', files: 0 },
      ],
    });
  });

  it("reads a running draft's submission, and marks a seeded plan", () => {
    const plan = planShapeOf([
      planner({ submitted: { phases: [{ id: 'P1', files: files('a.ts') }] } }, 1, 'seed-1'),
    ]);
    expect(plan).toEqual({ cycle: 1, seeded: true, phases: [{ id: 'P1', files: 1 }] });
  });

  it('is null when no release planner recorded a plan', () => {
    expect(planShapeOf([planner({ shape: 'structured_draft' })])).toBeNull();
  });

  it('prints the phases, the files each names, and the ones with none', () => {
    const text = renderTiming({
      ...report([row()]),
      plan: {
        cycle: 1,
        seeded: false,
        phases: [
          { id: 'server-core', files: 9 },
          { id: 'web-ui', files: 3 },
          { id: 'closeout', files: 0 },
        ],
      },
    });
    expect(text).toContain(
      'PLAN 3 phases (release_planner cycle 1) · files per phase: server-core 9 · web-ui 3 · closeout 0 · 1 phase with no files',
    );
  });

  it('prints nothing without a plan', () => {
    expect(planLines(report([row()]))).toEqual([]);
  });
});
