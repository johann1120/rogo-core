// The cost baseline's fixture change request (CR-14, plan phase P1): one finished run whose five
// agent sessions cover every way a cost is filed today, priced as today's code prices them.
//
//   design      — Claude Code on a subscription: no requests, the SDK's own figure ($0.42).
//   developer   — an api_key route: two requests charged by the provider, one estimated from the
//                 route's rates; the session is their sum.
//   code review — Codex on a subscription: no extracted requests and no price (null).
//   developer   — a resumed drive (round 2): attempt 1 died with the worker and filed nothing,
//                 attempt 2 resumed and filed only its own two charged requests.
//   final review — a failed attempt on an api_key route: one charged request, one that errored
//                 unpriced, so the session keeps the harness's whole-run figure ($0.05).
//
// Every reader the baseline pins (`cost-baseline.spec.ts`) reads its rows from here, each in the
// shape its own source serves: the snapshot's cost rows and run tree, the run-history window, the
// run record's view and the finalizer's requests. A separate subscription request on a snapshot
// model (`SUBSCRIPTION_SNAPSHOT_REQUEST`) is not part of the change request: it is the one
// expectation the plan moves (P2.S8), kept apart so the mixed outputs never move with it.
//
// CR-17 gives each session the two columns it adds: the auth mode its link ran on and the cached
// share of its input — the code review's left null as a row recorded before them, and the resumed
// drive's cache unreported, so its requests' counts stand in. `run.numbers@1` reads neither.

import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  CrRun,
  RunStep,
  StepRound,
} from '../../../src/change-requests/core/domain/run-history.js';
import type { RunTreeRecord } from '../../../src/change-requests/core/domain/snapshot.js';
import type { RunBaselineWindow } from '../../../src/change-requests/core/run-history/baselines.js';
import type { RecordView } from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { at, attemptOf, sessionOf, viewOf } from '../run-records/views.js';

export const CR_ID = 'cr-1';
export const RUN_ID = 'run-1';

// `minutes` after 10:00 on the record's day, as a Date.
const atDate = (minutes: number): Date => new Date(at(minutes));

// ---- The run tree ------------------------------------------------------------------------------

export const RUN: CrRun = {
  id: RUN_ID,
  changeRequestId: CR_ID,
  number: 1,
  reason: 'start',
  redoRequestId: null,
  startedAt: atDate(0),
  startedBy: 'op',
  endedAt: atDate(90),
  endReason: null,
  source: 'workflow',
};

function step(
  id: string,
  stepKey: string,
  stepIndex: number,
  extra: Partial<RunStep> = {},
): RunStep {
  return {
    id,
    runId: RUN_ID,
    parentRoundId: null,
    stepKey,
    phaseNumber: null,
    stepIndex,
    kind: 'activity',
    ...extra,
  };
}

function round(
  id: string,
  runStepId: string,
  number: number,
  opened: number,
  extra: Partial<StepRound> = {},
): StepRound {
  return {
    id,
    runStepId,
    runId: RUN_ID,
    number,
    openedBy: 'first',
    redoRequestId: null,
    gateCycle: null,
    phaseId: null,
    openedAt: atDate(opened),
    source: 'workflow',
    ...extra,
  };
}

export const PHASE_ID = 'phase-row-1';

// Design, implementation (phase 1: developer and code review), final review.
export const STEPS: RunStep[] = [
  step('step-design', 'default-cr-2', 2),
  step('step-impl', 'default-cr-6', 6, { kind: 'child_workflow' }),
  step('step-phase-1', 'phase-1', 0, {
    kind: 'phase',
    phaseNumber: 1,
    parentRoundId: 'round-impl',
  }),
  step('step-dev', 'phase-developer', 0, { parentRoundId: 'round-phase-1' }),
  step('step-review', 'phase-code-review', 1, { parentRoundId: 'round-phase-1' }),
  step('step-final', 'default-cr-7', 7, { kind: 'gate_cycle' }),
];

export const ROUNDS: StepRound[] = [
  round('round-design', 'step-design', 1, 0),
  round('round-impl', 'step-impl', 1, 25),
  round('round-phase-1', 'step-phase-1', 1, 25, { phaseId: PHASE_ID }),
  round('round-dev-1', 'step-dev', 1, 25, { phaseId: PHASE_ID }),
  round('round-review', 'step-review', 1, 40, { phaseId: PHASE_ID }),
  round('round-dev-2', 'step-dev', 2, 50, { phaseId: PHASE_ID, openedBy: 'send_back' }),
  round('round-final', 'step-final', 1, 75, { gateCycle: 1 }),
];

// One activity record and how it ran: its last attempt's number and status, when it started and
// ended (minutes after 10:00), and the attempts before its last that filed no session.
export interface FixtureRecord {
  id: string;
  activityType: string;
  roundId: string;
  status: string;
  attemptNumber: number;
  start: number;
  end: number;
  // Why its last attempt ran (`first`, `resume`).
  trigger: string;
}

export const RECORDS: FixtureRecord[] = [
  {
    id: 'rec-design',
    activityType: 'solution_architect',
    roundId: 'round-design',
    status: 'completed',
    attemptNumber: 1,
    start: 0,
    end: 20,
    trigger: 'first',
  },
  {
    id: 'rec-dev',
    activityType: 'developer',
    roundId: 'round-dev-1',
    status: 'completed',
    attemptNumber: 1,
    start: 25,
    end: 38,
    trigger: 'first',
  },
  {
    id: 'rec-review',
    activityType: 'code_review',
    roundId: 'round-review',
    status: 'completed',
    attemptNumber: 1,
    start: 40,
    end: 48,
    trigger: 'first',
  },
  {
    // The resumed drive: attempt 1 died with the worker before it filed a session.
    id: 'rec-dev-resumed',
    activityType: 'developer',
    roundId: 'round-dev-2',
    status: 'completed',
    attemptNumber: 2,
    start: 50,
    end: 70,
    trigger: 'resume',
  },
  {
    // The failed attempt: it filed its session, then the step failed.
    id: 'rec-final',
    activityType: 'cr_reviewer',
    roundId: 'round-final',
    status: 'failed',
    attemptNumber: 1,
    start: 75,
    end: 85,
    trigger: 'first',
  },
];

// ---- The sessions and their requests -----------------------------------------------------------

const API_KEY_ROUTE = 'openrouter';
const API_KEY_MODEL = '@preset/rogo-qwen3-8-flash';

// One request on the api_key route, priced as today's pricer prices it.
function routeRequest(
  session: string,
  index: number,
  price: Pick<ModelRequest, 'costUsd' | 'costSource'>,
  over: Partial<ModelRequest> = {},
): ModelRequest {
  return {
    index,
    prompt: 1,
    provider: API_KEY_ROUTE,
    model: API_KEY_MODEL,
    answeredModel: 'qwen/qwen3-8b',
    responseId: `gen-${session}-${String(index)}`,
    stopReason: 'toolUse',
    uncachedInputTokens: 1000,
    cachedInputTokens: 9000,
    outputTokens: 500,
    toolCalls: [],
    retries: 0,
    startedAt: '2026-10-05T10:30:00.000Z',
    firstTokenAt: '2026-10-05T10:30:01.000Z',
    endedAt: '2026-10-05T10:30:03.000Z',
    error: null,
    ...price,
    ...over,
  };
}

export interface FixtureSession {
  id: string;
  recordId: string;
  // The session row's own facts (`agent_sessions`).
  model: string;
  harness: string;
  // The api_key route, or null on a subscription (the harness's own login).
  provider: string | null;
  subscription: boolean;
  // What the session row holds: null = unpriced, a number = what it cost.
  apiCostUsd: number | null;
  // What the harness reported for the whole run (`RunResult.totalCostUsd`).
  harnessCost: number | null;
  tokensInput: number;
  tokensOutput: number;
  // `agent_sessions.auth_mode` and `tokens_cached_input` (CR-17): null when not recorded.
  authMode: 'subscription' | 'api_key' | 'none' | null;
  tokensCachedInput: number | null;
  // The drive's own requests, each with the price today's pricer gave it.
  requests: ModelRequest[];
}

export const SESSIONS: FixtureSession[] = [
  {
    id: 'session-design',
    recordId: 'rec-design',
    model: 'claude-opus-5-5',
    harness: 'claude_code',
    provider: null,
    subscription: true,
    apiCostUsd: 0.42,
    harnessCost: 0.42,
    tokensInput: 120_000,
    tokensOutput: 8000,
    authMode: 'subscription',
    tokensCachedInput: 100_000,
    requests: [],
  },
  {
    id: 'session-dev',
    recordId: 'rec-dev',
    model: API_KEY_MODEL,
    harness: 'dsh',
    provider: API_KEY_ROUTE,
    subscription: false,
    apiCostUsd: 0.0345,
    harnessCost: null,
    tokensInput: 30_000,
    tokensOutput: 1500,
    authMode: 'api_key',
    tokensCachedInput: 27_000,
    requests: [
      routeRequest('dev', 1, { costUsd: 0.012, costSource: 'charged' }),
      routeRequest('dev', 2, { costUsd: 0.018, costSource: 'charged' }),
      // No charge record yet: priced from the route's published rates.
      routeRequest('dev', 3, { costUsd: 0.0045, costSource: 'estimated' }, { responseId: null }),
    ],
  },
  {
    id: 'session-review',
    recordId: 'rec-review',
    model: 'gpt-6-luna',
    harness: 'codex',
    provider: null,
    subscription: true,
    apiCostUsd: null,
    harnessCost: null,
    tokensInput: 50_000,
    tokensOutput: 2000,
    // A legacy row: no auth mode, no cached count.
    authMode: null,
    tokensCachedInput: null,
    requests: [],
  },
  {
    id: 'session-dev-resumed',
    recordId: 'rec-dev-resumed',
    model: API_KEY_MODEL,
    harness: 'dsh',
    provider: API_KEY_ROUTE,
    subscription: false,
    apiCostUsd: 0.015,
    harnessCost: null,
    tokensInput: 20_000,
    tokensOutput: 1000,
    // Its cache unreported: its requests' counts stand in.
    authMode: 'api_key',
    tokensCachedInput: null,
    // Only the resumed drive's own requests: its history is never priced again.
    requests: [
      routeRequest('dev-resumed', 1, { costUsd: 0.006, costSource: 'charged' }),
      routeRequest('dev-resumed', 2, { costUsd: 0.009, costSource: 'charged' }),
    ],
  },
  {
    id: 'session-final',
    recordId: 'rec-final',
    model: API_KEY_MODEL,
    harness: 'dsh',
    provider: API_KEY_ROUTE,
    subscription: false,
    apiCostUsd: 0.05,
    harnessCost: 0.05,
    tokensInput: 10_000,
    tokensOutput: 500,
    authMode: 'api_key',
    tokensCachedInput: 9000,
    requests: [
      routeRequest('final', 1, { costUsd: 0.011, costSource: 'charged' }),
      // Ended without a response: no id, no token counts, no price.
      routeRequest(
        'final',
        2,
        { costUsd: null, costSource: null },
        {
          responseId: null,
          stopReason: null,
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          firstTokenAt: null,
          endedAt: null,
          error: 'upstream closed the stream',
        },
      ),
    ],
  },
];

export function sessionNamed(id: string): FixtureSession {
  const session = SESSIONS.find((s) => s.id === id);
  if (session === undefined) throw new Error(`no fixture session ${id}`);
  return session;
}

// A request as the harness hands it over, before it is priced.
export function unpricedCopy(request: ModelRequest): ModelRequest {
  const copy = { ...request };
  delete copy.costUsd;
  delete copy.costSource;
  return copy;
}

// ---- The separate subscription request (moved only by P2.S8) -----------------------------------

// Tokens the request read, the cached share inside it, and what it wrote.
export const SUBSCRIPTION_INPUT_TOKENS = 32_699;
export const SUBSCRIPTION_CACHED_TOKENS = 7808;
export const SUBSCRIPTION_OUTPUT_TOKENS = 175;

// One subscription request on a model the rate snapshot will carry (`gpt-6.1-sol`), as a harness
// on a plan records it: no route of its own, no price.
export const SUBSCRIPTION_SNAPSHOT_REQUEST: ModelRequest = {
  index: 1,
  prompt: 1,
  provider: null,
  model: 'gpt-6.1-sol',
  answeredModel: null,
  responseId: 'resp-subscription-1',
  stopReason: 'end_turn',
  uncachedInputTokens: SUBSCRIPTION_INPUT_TOKENS - SUBSCRIPTION_CACHED_TOKENS,
  cachedInputTokens: SUBSCRIPTION_CACHED_TOKENS,
  outputTokens: SUBSCRIPTION_OUTPUT_TOKENS,
  toolCalls: [],
  retries: 0,
  startedAt: '2026-10-05T11:00:00.000Z',
  firstTokenAt: '2026-10-05T11:00:01.000Z',
  endedAt: '2026-10-05T11:00:04.000Z',
  error: null,
};

// ---- The rows each reader's source serves ------------------------------------------------------

// The snapshot's cost rows (`recordCostsOf`): records, session rows and requests, each naming its
// record, a request its session too.
export function costRows() {
  return {
    records: RECORDS.map((r) => ({ id: r.id, status: r.status })),
    sessions: SESSIONS.map((s) => ({
      id: s.id,
      activityRecordId: s.recordId,
      apiCostUsd: s.apiCostUsd,
      authMode: s.authMode,
      metadata: s.subscription ? { subscription: { harness: s.harness } } : {},
      provider: s.provider,
      model: s.model,
      answeredModel: null,
      tokensInput: s.tokensInput,
      tokensOutput: s.tokensOutput,
      tokensCachedInput: s.tokensCachedInput,
    })),
    requests: SESSIONS.flatMap((s) =>
      s.requests.map((r) => ({
        activityRecordId: s.recordId,
        agentSessionId: s.id,
        costUsd: r.costUsd ?? null,
        costSource: r.costSource ?? null,
        tokensCachedInput: r.cachedInputTokens,
      })),
    ),
  };
}

// The run tree's placed records (`runTreeOf`).
export function treeRecords(): RunTreeRecord[] {
  return RECORDS.map((r) => ({
    id: r.id,
    activityType: r.activityType,
    runId: RUN_ID,
    roundId: r.roundId,
    seat: { kind: 'single', key: 'main' },
    status: r.status,
    attemptNumber: r.attemptNumber,
    createdAt: atDate(r.start),
  }));
}

// The run-history window (`runBaselinesOf`) holding the one run.
export function baselineWindow(): RunBaselineWindow {
  const rows = costRows();
  return {
    runs: [
      {
        id: RUN.id,
        changeRequestId: CR_ID,
        number: RUN.number,
        startedAt: RUN.startedAt,
        endedAt: RUN.endedAt,
      },
    ],
    steps: STEPS.map((s) => ({
      id: s.id,
      runId: s.runId,
      parentRoundId: s.parentRoundId,
      stepKey: s.stepKey,
      stepIndex: s.stepIndex,
      kind: s.kind,
    })),
    rounds: ROUNDS.map((r) => ({ id: r.id, runStepId: r.runStepId, runId: r.runId })),
    records: RECORDS.map((r) => ({
      id: r.id,
      runId: RUN_ID,
      roundId: r.roundId,
      status: r.status,
      startedAt: atDate(r.start),
      completedAt: atDate(r.end),
    })),
    sessions: rows.sessions,
    requests: rows.requests,
  };
}

// A decimal column as the sealed record carries it.
const decimal = (usd: number | null): string | null => (usd === null ? null : usd.toFixed(10));

// The sealed run record's view (`run.numbers@1`, `cost.unpriced@1`): one attempt per filed
// session, and the resumed drive's first attempt, which filed none.
export function recordView(): RecordView {
  const attempts = RECORDS.flatMap((record) => {
    const sessions = SESSIONS.filter((s) => s.recordId === record.id);
    const last = attemptOf(
      {
        activityType: record.activityType,
        activityRecordId: record.id,
        attemptNumber: record.attemptNumber,
        status: record.status === 'failed' ? 'failed' : 'success',
        trigger: { trigger: record.trigger },
        sessions: sessions.map((s) =>
          sessionOf({
            id: s.id,
            model: s.model,
            harness: s.harness,
            provider: s.provider,
            apiCostUsd: decimal(s.apiCostUsd),
            tokensInput: s.tokensInput,
            tokensOutput: s.tokensOutput,
            // Whole-row capture carries the CR-17 columns into the sealed record.
            authMode: s.authMode,
            tokensCachedInput: s.tokensCachedInput,
            startedAt: at(record.start),
            endedAt: at(record.end),
            metadata: s.subscription ? { subscription: { harness: s.harness } } : {},
          }),
        ),
        modelRequests: sessions.flatMap((s) =>
          s.requests.map((r) => ({
            agentSessionId: s.id,
            index: r.index,
            tokensCachedInput: r.cachedInputTokens,
            costUsd: decimal(r.costUsd ?? null),
            costSource: r.costSource ?? null,
          })),
        ),
      },
      record.start,
      record.end - record.start,
    );
    if (record.attemptNumber === 1) return [last];
    const died = attemptOf(
      {
        activityType: record.activityType,
        activityRecordId: record.id,
        attemptNumber: 1,
        status: 'failed',
        errorMessage: 'worker restarted mid-drive',
        trigger: { trigger: 'first' },
      },
      record.start - 2,
      1,
    );
    return [died, last];
  });
  return viewOf({ changeRequestId: CR_ID, attempts });
}
