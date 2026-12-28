// Typed tool results for the editor bridge's answer renderers
// (_plans/mvp-rework/14-skills-for-my-sessions.md, 3.1; the renderers are 3.5). Each fixture is
// passed through its tool's result schema at load and must come out unchanged — no field the
// schema strips, none it defaults — so a schema change breaks the fixture here, never a renderer
// spec silently.
//
// The duration causes (`quiet`, `not_picked_up`, `paused_long`) are built at a read time: their
// `facts.says` carries an age ("for 12 minutes", as `facts.ts` writes it) while the cause, step
// and absolute start do not move. A renderer that copies `says` gives two different blocks for one
// still change request; one that builds the line from the cause and the start gives the same.

import { isDeepStrictEqual } from 'node:util';

import {
  type CrCause,
  type CrFacts,
  type CrSummary,
  crChangesResultSchema,
  crDocumentsResultSchema,
  crLogsResultSchema,
  crTimingResultSchema,
  crTranscriptResultSchema,
  deployedResultSchema,
  deploymentResultSchema,
  explainCrResultSchema,
  findCrResultSchema,
  listCrsResultSchema,
  subscriptionsListResultSchema,
  systemStatusResultSchema,
  whatsWaitingResultSchema,
} from '@rogo/api-schemas';
import type { z } from 'zod';

// Two reads of one still change request, half an hour apart.
export const READ_AT = '2026-10-18T22:14:00.000Z';
export const READ_AT_LATER = '2026-10-18T22:44:00.000Z';
export const API_SHA = '1d6a1aa';
export const WEB_URL = 'https://mac03.tail1bf17.ts.net:4443';

export const CR_ID = '0b6f6c1e-3a52-4d8e-9a43-6f1f2b8c7d01';
export const REPOSITORY_ID = '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
export const CUSTOMER_ID = '7e8f9a0b-1c2d-4e3f-9a4b-5c6d7e8f9a0b';

// Parses `raw` by `schema` and insists nothing changed on the way.
export function typed<S extends z.ZodType>(schema: S, raw: z.input<S>): z.output<S> {
  const parsed = schema.parse(raw);
  if (!isDeepStrictEqual(parsed, raw)) {
    throw new Error(
      `fixture drifted from its schema (a field stripped or defaulted): ${JSON.stringify(raw).slice(0, 200)}`,
    );
  }
  return parsed;
}

// ── explain_cr ──

export const EXPLAINED_CAUSES = [
  'quiet',
  'not_picked_up',
  'paused_long',
  'gate_parked',
  'step_failed',
  'moving',
] as const;
export type ExplainedCause = (typeof EXPLAINED_CAUSES)[number];
// The causes whose `says` carries an age.
export const AGED_CAUSES = ['quiet', 'not_picked_up', 'paused_long'] as const;

const minutesSince = (start: string, readAt: string): string =>
  `${String(Math.round((Date.parse(readAt) - Date.parse(start)) / 60_000))} minutes`;

interface Shape {
  status: CrFacts['status'];
  state: CrFacts['state'];
  step: CrFacts['step'];
  cause: CrCause | null;
  since: string;
  says: (readAt: string) => string;
  nextAction: CrFacts['nextAction'];
  problem: z.input<typeof explainCrResultSchema>['problem'];
  paused: boolean;
}

const DEVELOPER_STEP: CrFacts['step'] = {
  activityType: 'developer',
  label: 'Developer',
  phase: { number: 1, of: 2 },
  cycle: null,
};

const SHAPES: Record<ExplainedCause, Shape> = {
  quiet: {
    status: 'implementation',
    state: 'stuck',
    step: DEVELOPER_STEP,
    cause: {
      kind: 'quiet',
      identity: {
        correlationId: 'corr_quiet01',
        activityType: 'developer',
        quietSince: '2026-10-18T22:02:00.000Z',
      },
      key: 'quiet:developer:2026-10-18T22:02:00.000Z',
    },
    since: '2026-10-18T22:02:00.000Z',
    says: (readAt) =>
      `CR-5 has made no progress at Developer (phase 1 of 2) for ${minutesSince('2026-10-18T22:02:00.000Z', readAt)}.`,
    nextAction: {
      tool: 'explain_cr',
      also: ['cr_logs', 'cr_events'],
      link: null,
      says: 'Look at what the step is doing.',
      offers: [],
    },
    problem: null,
    paused: false,
  },
  not_picked_up: {
    status: 'implementation',
    state: 'stuck',
    step: { ...DEVELOPER_STEP, activityType: 'code_review_l1', label: 'Code review L1' },
    cause: {
      kind: 'not_picked_up',
      identity: { activityType: 'code_review_l1', phase: 1, workflowRunId: 'run-0001' },
      key: 'not_picked_up:code_review_l1:1:run-0001',
    },
    since: '2026-10-18T21:59:00.000Z',
    says: (readAt) =>
      `CR-5 has a step at Code review L1 (phase 1 of 2) that no worker has picked up for ${minutesSince('2026-10-18T21:59:00.000Z', readAt)}.`,
    nextAction: {
      tool: 'recover_cr',
      also: ['explain_cr'],
      link: null,
      says: 'Recover it: the workflow is re-driven from where it stopped.',
      offers: [],
    },
    problem: null,
    paused: false,
  },
  paused_long: {
    status: 'paused',
    state: 'paused',
    step: DEVELOPER_STEP,
    cause: {
      kind: 'paused_long',
      identity: { activityType: 'developer', phase: 1, pausedAt: '2026-10-18T19:40:00.000Z' },
      key: 'paused_long:developer:1:2026-10-18T19:40:00.000Z',
    },
    since: '2026-10-18T19:40:00.000Z',
    says: (readAt) =>
      `CR-5 has been paused at Developer (phase 1 of 2) for ${minutesSince('2026-10-18T19:40:00.000Z', readAt)}.`,
    nextAction: {
      tool: 'resume_cr',
      also: ['explain_cr'],
      link: null,
      says: 'Resume it, if the reason it was paused is gone.',
      offers: [],
    },
    problem: null,
    paused: true,
  },
  gate_parked: {
    status: 'blocked',
    state: 'yours',
    step: {
      activityType: 'solution_architect',
      label: 'Solution architect',
      phase: null,
      cycle: { number: 2, of: 3 },
    },
    cause: {
      kind: 'gate_parked',
      identity: {
        activityType: 'design_review_l3',
        phase: null,
        producer: 'solution_architect',
        phaseId: null,
        gateLabel: 'Design review',
        cycle: 2,
      },
      key: 'gate_parked:design_review_l3:2',
    },
    since: '2026-10-18T17:02:00.000Z',
    says: () => 'CR-5 is parked at the design review after cycle 2 of 3: approve or reject it.',
    nextAction: {
      tool: 'override_gate',
      also: ['explain_cr', 'cr_documents'],
      link: null,
      says: 'Approve it through, or reject it back to the solution architect.',
      offers: [],
    },
    problem: {
      kind: 'blocked',
      reason: 'The design review asked for changes three times.',
      activityType: 'design_review_l3',
      phaseId: null,
      activityRecordId: 'ar-0002',
      overridable: true,
      at: '2026-10-18T17:02:00.000Z',
      // A parked gate is no failure: no failure evidence.
      failureKind: null,
      failureType: null,
      timeoutType: null,
    },
    paused: false,
  },
  step_failed: {
    status: 'failed',
    state: 'stuck',
    step: DEVELOPER_STEP,
    cause: {
      kind: 'step_failed',
      identity: { activityType: 'developer', phase: 1, failedRecordId: 'ar-0007', attempt: 3 },
      key: 'step_failed:developer:1:ar-0007:3',
    },
    since: '2026-10-18T21:31:00.000Z',
    says: () => 'CR-5 failed at Developer (phase 1 of 2): the run ended before calling submit.',
    nextAction: {
      tool: 'retry_step',
      also: ['explain_cr', 'cr_timing'],
      link: null,
      says: 'Run the step again.',
      offers: [],
    },
    problem: {
      kind: 'failed',
      reason: 'The run ended before calling submit (turn ceiling).',
      activityType: 'developer',
      phaseId: '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      activityRecordId: 'ar-0007',
      overridable: false,
      at: '2026-10-18T21:31:00.000Z',
      // Evidence recorded before 6.4: no failure kind, type or timeout.
      failureKind: null,
      failureType: null,
      timeoutType: null,
    },
    paused: false,
  },
  moving: {
    status: 'implementation',
    state: 'moving',
    step: DEVELOPER_STEP,
    cause: null,
    since: '2026-10-18T22:10:00.000Z',
    says: () => 'CR-5 is moving at Developer (phase 1 of 2).',
    nextAction: { tool: null, also: [], link: null, says: 'Nothing to do; it runs.', offers: [] },
    problem: null,
    paused: false,
  },
};

function factsOf(kind: ExplainedCause, readAt: string): CrFacts {
  // eslint-disable-next-line security/detect-object-injection -- `kind` is one of the table's own keys
  const shape = SHAPES[kind];
  return {
    changeRequestId: CR_ID,
    displayNumber: 'CR-5',
    status: shape.status,
    state: shape.state,
    step: shape.step,
    cause: shape.cause,
    says: shape.says(readAt),
    nextAction: shape.nextAction,
    since: shape.since,
  };
}

export function crSummaryOf(kind: ExplainedCause, readAt: string): CrSummary {
  const facts = factsOf(kind, readAt);
  return {
    id: CR_ID,
    number: 5,
    displayNumber: facts.displayNumber,
    title: 'Add a ledger',
    repositoryId: REPOSITORY_ID,
    customerId: CUSTOMER_ID,
    status: facts.status,
    state: facts.state,
    cause: facts.cause,
    says: facts.says,
    nextAction: facts.nextAction,
    since: facts.since,
  };
}

export function explainCrAt(kind: ExplainedCause, readAt: string = READ_AT) {
  // eslint-disable-next-line security/detect-object-injection -- `kind` is one of the table's own keys
  const shape = SHAPES[kind];
  const facts = factsOf(kind, readAt);
  return typed(explainCrResultSchema, {
    says: facts.says,
    changeRequestId: CR_ID,
    displayNumber: 'CR-5',
    title: 'Add a ledger',
    status: shape.status,
    changeRequest: crSummaryOf(kind, readAt),
    facts,
    problem: shape.problem,
    workflow: {
      workflowId: `cr-${CR_ID}`,
      source: 'projection',
      generation: 0,
      seq: 1,
      updatedAt: READ_AT,
      status: 'RUNNING',
      currentActivityType: shape.step.activityType,
      paused: shape.paused,
      problem: null,
      pendingActivity: null,
    },
    parkSuggestion: null,
    redo: null,
    redoRequests: [],
    prUrl: kind === 'moving' ? 'https://github.com/johann1120/rogo-mvp-test/pull/41' : null,
  });
}

// ── find_cr ──

export const OTHER_REPOSITORY_ID = '6e2d3c4b-5f60-4b7c-9d8e-0f1a2b3c4d5e';
export const OTHER_CUSTOMER_ID = '8f9a0b1c-2d3e-4f40-8b5c-6d7e8f9a0b1c';

export const foundOne = typed(findCrResultSchema, {
  says: 'CR-5 in rogo-mvp-test (blocked): Add a ledger.',
  matches: [
    {
      changeRequestId: CR_ID,
      displayNumber: 'CR-5',
      title: 'Add a ledger',
      repositoryId: REPOSITORY_ID,
      repositoryName: 'rogo-mvp-test',
      customerId: CUSTOMER_ID,
      status: 'blocked',
    },
  ],
  newest: [],
});

// The same number in two repositories of two customers.
export const foundMany = typed(findCrResultSchema, {
  says: '2 change requests are numbered 5 (rogo-mvp-test, ledgerly). Name the repository.',
  matches: [
    ...foundOne.matches,
    {
      changeRequestId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
      displayNumber: 'CR-5',
      title: 'Fix the invoice total',
      repositoryId: OTHER_REPOSITORY_ID,
      repositoryName: 'ledgerly',
      customerId: OTHER_CUSTOMER_ID,
      status: 'completed',
    },
  ],
  newest: [],
});

export const foundNone = typed(findCrResultSchema, {
  says: 'No change request is numbered 99. The newest per repository: ledgerly CR-12, rogo-mvp-test CR-7.',
  matches: [],
  newest: [
    { repositoryName: 'ledgerly', crNumber: 12 },
    { repositoryName: 'rogo-mvp-test', crNumber: 7 },
  ],
});

// ── the other CR reads ──

export const crLogs = typed(crLogsResultSchema, {
  says: 'CR-5 has 3 warn or error lines in the window.',
  changeRequestId: CR_ID,
  status: 'ok',
  reason: null,
  correlationIds: ['corr_quiet01'],
  correlationIdsOmitted: 0,
  from: '2026-10-18T21:14:00.000Z',
  to: READ_AT,
  windowCappedBy: null,
  lines: [1, 2, 3].map((n) =>
    JSON.stringify({
      time: `2026-10-18T21:3${String(n)}:00.000Z`,
      service: 'worker',
      level: 'error',
      msg: 'activity.failed: unmapped functional area',
    }),
  ),
  shortenedLines: 0,
});

export const crTiming = typed(crTimingResultSchema, {
  says: 'CR-5 ran 2 activities in 41m 0s, $0.83.',
  changeRequestId: CR_ID,
  totals: {
    wallMs: 2_460_000,
    criticalPathMs: 2_100_000,
    agentLoopMs: 1_800_000,
    tokensIn: 412_000,
    tokensOut: 18_400,
    costUsd: 0.83,
  },
  activities: [
    {
      activityType: 'solution_architect',
      phase: null,
      cycle: 1,
      attempt: 1,
      status: 'completed',
      wallMs: 1_260_000,
      agentLoopMs: 1_100_000,
      turns: 31,
      submits: 2,
      rejectedSubmits: 1,
      tokensIn: 301_000,
      tokensOut: 12_100,
      seeded: false,
    },
    {
      activityType: 'design_review_l3',
      phase: null,
      cycle: 1,
      attempt: 1,
      status: 'completed',
      wallMs: 840_000,
      agentLoopMs: 700_000,
      turns: 12,
      submits: 1,
      rejectedSubmits: 0,
      tokensIn: 111_000,
      tokensOut: 6300,
      seeded: false,
    },
  ],
  intake: null,
  text: 'CR-5  Add a ledger\n  solution_architect  21m 0s  31 turns  2 submits (1 !)\n  design_review_l3    14m 0s  12 turns  1 submit\n',
});

export const crChanges = typed(crChangesResultSchema, {
  says: 'CR-5 changed 3 files.',
  changeRequestId: CR_ID,
  phaseId: null,
  from: 'a1b2c3d',
  to: 'e4f5a6b',
  files: [
    { path: 'src/ledger.ts', op: 'A', additions: 120, deletions: 0, pipeline: false },
    { path: 'src/index.ts', op: 'M', additions: 4, deletions: 1, pipeline: false },
    { path: '_rogo/cr/plan.yaml', op: 'A', additions: 40, deletions: 0, pipeline: true },
  ],
  diff: null,
});

export const crDocuments = typed(crDocumentsResultSchema, {
  says: 'CR-5 has 3 documents from 2 steps.',
  changeRequestId: CR_ID,
  documents: [
    {
      stepKey: 'solution_architect/cycle-1',
      activityType: 'solution_architect',
      activityRecordId: '00000000-0000-4000-8000-00000000d001',
      path: '_rogo/cr/design.md',
    },
    {
      stepKey: 'design_review_l3/cycle-1',
      activityType: 'design_review_l3',
      activityRecordId: '00000000-0000-4000-8000-00000000d002',
      path: '_rogo/cr/review-l3-1.md',
    },
    {
      stepKey: 'design_review_l3/cycle-2',
      activityType: 'design_review_l3',
      activityRecordId: '00000000-0000-4000-8000-00000000d003',
      path: '_rogo/cr/review-l3-2.md',
    },
  ],
  file: null,
});

// ── cr_transcript (_plans/cr-assist-tool-limits.md, 0.2) ──
//
// What `answer_cr_now` reads beside `explain_cr`: the latest attempt's session. An agent step's
// running Developer attempt with 13 entries (one more than a block shows; one written with no
// time; a long, two-line text; an errored tool result), the same attempt ended, and a running
// system step (`local_verification`, on the System agent): today it is picked like an agent step
// and comes back `no_session`, the answer Phase 3.2 replaces with its own lines.

type CrTranscript = z.output<typeof crTranscriptResultSchema>;
type TranscriptEntry = CrTranscript['entries'][number];

const call = (
  at: string | null,
  name: string,
  input: string,
  text: string | null = null,
): TranscriptEntry => ({
  at,
  role: 'assistant',
  text,
  toolCalls: [{ name, input }],
  toolResults: [],
});
const result = (at: string, text: string, isError = false): TranscriptEntry => ({
  at,
  role: 'user',
  text: null,
  toolCalls: [],
  toolResults: [{ isError, text }],
});

const LONG_TEXT = `The typecheck failed on the ledger total: ${'the amount is a number where the entry wants a Money value, '.repeat(3)}so I will change the type.\nThen run the check again.`;

const AGENT_ENTRIES: TranscriptEntry[] = [
  {
    at: '2026-10-18T22:10:05.000Z',
    role: 'user',
    text: 'Implement phase 1 of the plan: add the ledger table.',
    toolCalls: [],
    toolResults: [],
  },
  call('2026-10-18T22:10:20.000Z', 'Read', '_rogo/cr/plan.yaml', "I'll start by reading the plan."),
  result('2026-10-18T22:10:21.000Z', 'phases:\n  - id: P1'),
  call('2026-10-18T22:11:00.000Z', 'Grep', 'ledger src/'),
  result('2026-10-18T22:11:01.000Z', 'src/index.ts:4: // ledger goes here'),
  call('2026-10-18T22:11:40.000Z', 'Write', 'src/ledger.ts'),
  result('2026-10-18T22:11:41.000Z', 'File written'),
  call('2026-10-18T22:12:10.000Z', 'Bash', 'pnpm check'),
  result(
    '2026-10-18T22:12:55.000Z',
    "src/ledger.ts(12,3): error TS2322: Type 'number' is not assignable to type 'Money'.",
    true,
  ),
  call('2026-10-18T22:13:00.000Z', 'Edit', 'src/ledger.ts', LONG_TEXT),
  result('2026-10-18T22:13:01.000Z', 'Edited'),
  // An entry the harness wrote with no time.
  call(null, 'Bash', 'pnpm check', 'Running the check again.'),
  result('2026-10-18T22:13:30.000Z', 'all stages passed'),
];

const AGENT_RECORD = '00000000-0000-4000-8000-00000000a009';

export const crTranscriptAgent = typed(crTranscriptResultSchema, {
  says: 'developer (running): 13 transcript entries, 6 tool calls, 1 errored; it last wrote 1 min ago (2026-10-18T22:13:30.000Z).',
  changeRequestId: CR_ID,
  activityRecordId: AGENT_RECORD,
  activityType: 'developer',
  running: true,
  harness: 'claude_code',
  sessionId: 'b7e1c2d3-4f5a-4b6c-8d7e-9f0a1b2c3d4e',
  unreadable: null,
  startedAt: '2026-10-18T22:10:00.000Z',
  lastAt: '2026-10-18T22:13:30.000Z',
  idleMs: 30_000,
  total: 13,
  toolCalls: 6,
  toolErrors: 1,
  entries: AGENT_ENTRIES,
});

// The same attempt once it ended: `answer_cr_now` shows it only when it reads the logs too.
export const crTranscriptAgentEnded = typed(crTranscriptResultSchema, {
  ...crTranscriptAgent,
  says: 'developer: 13 transcript entries, 6 tool calls, 1 errored; it last wrote 1 min ago (2026-10-18T22:13:30.000Z).',
  running: false,
});

// A running `local_verification` attempt: its record names the System agent, no session row names
// a harness, so the read says `no_session` and nothing more.
export const crTranscriptSystemStep = typed(crTranscriptResultSchema, {
  // cr-assist-tool-limits 3.2 (was `unreadable: 'no_session'`): a system step answers with its
  // status and its own log lines at info so far.
  says: 'local_verification (running) is a system step: it runs no model and has no session. Status in_progress since 2026-10-18T22:12:00.000Z; 3 log lines of its own at info so far, oldest first.',
  changeRequestId: CR_ID,
  activityRecordId: '00000000-0000-4000-8000-00000000a011',
  activityType: 'local_verification',
  running: true,
  harness: null,
  sessionId: null,
  unreadable: null,
  startedAt: '2026-10-18T22:12:00.000Z',
  lastAt: null,
  idleMs: null,
  total: 0,
  toolCalls: 0,
  toolErrors: 0,
  entries: [],
  system: {
    status: 'in_progress',
    completedAt: null,
    errorMessage: null,
    logLines: [
      '{"level":30,"time":1792361530000,"msg":"verification.command.started","name":"lint","command":"pnpm run lint"}',
      '{"level":30,"time":1792361560000,"msg":"verification.command","name":"lint","exitCode":0}',
      '{"level":30,"time":1792361561000,"msg":"verification.command.started","name":"typecheck","command":"pnpm run typecheck"}',
    ],
    logsUnavailable: null,
    next: null,
  },
});

// `explain_cr` while that system step runs: moving, at Local verification.
export function explainCrVerifying() {
  const base = explainCrAt('moving');
  if (base.facts === null || base.changeRequest === null || base.workflow === null) {
    throw new Error('moving has facts, a summary and a workflow');
  }
  const says = 'CR-5 is moving at Local verification (phase 1 of 2).';
  return typed(explainCrResultSchema, {
    ...base,
    says,
    changeRequest: { ...base.changeRequest, says, since: '2026-10-18T22:12:00.000Z' },
    facts: {
      ...base.facts,
      says,
      since: '2026-10-18T22:12:00.000Z',
      step: { ...DEVELOPER_STEP, activityType: 'local_verification', label: 'Local verification' },
    },
    workflow: { ...base.workflow, currentActivityType: 'local_verification' },
  });
}

export const whatsWaiting = typed(whatsWaitingResultSchema, {
  says: 'One change request waits on you: CR-5.',
  changeRequests: [crSummaryOf('gate_parked', READ_AT)],
});

export const listCrs = typed(listCrsResultSchema, {
  says: '2 change requests match.',
  changeRequests: [crSummaryOf('gate_parked', READ_AT), crSummaryOf('moving', READ_AT)],
  total: 2,
  truncated: false,
});

// ── the environment reads (ops tools) ──

export const deployed = typed(deployedResultSchema, {
  deploySha: '1d6a1aa5f0c2e9b8d7a6c5b4a3f2e1d0c9b8a7f6',
  taskQueue: 'rogo-v12',
  apiVersion: '0.1.0',
});

// The instance's image history, one row a page: the newest build on main on the page, and the
// older build the api runs (the `deployed` commit) kept visible off it.
const DEPLOYED_SHA = '1d6a1aa5f0c2e9b8d7a6c5b4a3f2e1d0c9b8a7f6';
const NEWER_SHA = '2e7b2bb6a1d3f0c9e8b7d6c5b4a3f2e1d0c9b8a7';

export const deployment = typed(deploymentResultSchema, {
  instance: {
    name: 'prod',
    nameSource: 'config',
    id: 'i-20261001000000-p001',
    role: 'prod',
    track: 'main',
  },
  workingTree: false,
  running: { apiSha: DEPLOYED_SHA, webSha: null, webReported: false, mixed: false, known: true },
  status: 'update_available',
  unavailableReason: null,
  target: null,
  lastDeploy: { sha: DEPLOYED_SHA, at: '2026-10-17T09:30:00.000Z' },
  images: [
    {
      buildId: 'b-20261018080000-2e7b',
      sha: NEWER_SHA,
      shortSha: '2e7b2bb',
      subject: 'feat: the newest build on main — and its detail',
      summary: 'The newest build on main',
      builtAt: '2026-10-18T08:00:00.000Z',
      position: 41,
      eligible: true,
      latestEligible: true,
      runningHere: false,
      runningAs: [],
      instances: [],
    },
  ],
  runningOffPage: [
    {
      buildId: 'b-20261017080000-1d6a',
      sha: DEPLOYED_SHA,
      shortSha: '1d6a1aa',
      subject: 'fix: label the deployed commit — short SHA, date and summary',
      summary: 'Label the deployed commit',
      builtAt: '2026-10-17T08:00:00.000Z',
      position: 40,
      eligible: true,
      latestEligible: false,
      runningHere: true,
      runningAs: ['api'],
      instances: ['prod'],
    },
  ],
  page: { number: 1, size: 1, total: 12, hasMore: true },
  tracks: 'own',
  writtenAt: '2026-10-18T22:10:00.000Z',
  stale: false,
});

export const systemStatus = typed(systemStatusResultSchema, {
  status: 'degraded',
  version: '0.1.0',
  uptimeSeconds: 86_400,
  checks: [
    {
      id: 'assignments.global',
      title: 'Every step has a global assignment',
      blocking: true,
      passed: true,
      latencyMs: 4,
    },
    {
      id: 'providers',
      title: 'Model providers answer',
      blocking: false,
      passed: false,
      detail: 'splash: no answer in 5 s',
      fix: { label: 'Providers', href: '/settings/providers' },
      latencyMs: 5001,
    },
  ],
});

export const subscriptionsList = typed(subscriptionsListResultSchema, {
  subscriptions: [
    {
      harness: 'claude_code',
      displayName: 'Claude Code',
      concurrencyNote: null,
      loggedIn: true,
      enabled: true,
      maxConcurrent: 2,
      minPercentLeft: 10,
      maxAnalysis: 1,
      maxQuestions: 4,
      planPriceUsdMonthly: null,
      cooldown: null,
      usage: {
        windows: [{ name: 'five_hour', usedPercent: 41, resetsAt: '2026-10-18T23:00:00.000Z' }],
        source: 'probe',
        observedAt: '2026-10-18T22:10:00.000Z',
      },
      leases: [
        {
          id: 'lease-1',
          kind: 'headless',
          holder: 'ar-0007',
          acquiredAt: '2026-10-18T22:05:00.000Z',
          expiresAt: '2026-10-18T22:35:00.000Z',
        },
      ],
    },
    {
      harness: 'codex',
      displayName: 'Codex',
      concurrencyNote: null,
      loggedIn: false,
      enabled: true,
      maxConcurrent: 1,
      minPercentLeft: 10,
      maxAnalysis: 1,
      maxQuestions: 4,
      planPriceUsdMonthly: null,
      cooldown: { until: '2026-10-19T02:00:00.000Z', reason: 'needs_login', model: null },
      usage: null,
      leases: [],
    },
  ],
});

// ── explain_cr with failure evidence (_plans/failure-logging-and-diagnosis.md, 6.4) ──

type ExplainCr = z.output<typeof explainCrResultSchema>;
type Problem = NonNullable<ExplainCr['problem']>;
type PendingActivity = NonNullable<ExplainCr['workflow']>['pendingActivity'];

// The failed step's explain_cr with the terminal failure's evidence on its problem, and the
// workflow's pending activity; `inFlight: false` is the change request the in-flight read no
// longer holds (facts and summary null).
export function explainCrFailure(
  failure: Pick<Problem, 'kind' | 'reason' | 'failureKind' | 'failureType' | 'timeoutType'>,
  options: { inFlight?: boolean; pendingActivity?: PendingActivity } = {},
): ExplainCr {
  const inFlight = options.inFlight ?? true;
  const base = explainCrAt('step_failed');
  if (base.problem === null || base.workflow === null) throw new Error('step_failed has both');
  return typed(explainCrResultSchema, {
    ...base,
    ...(!inFlight && { facts: null, changeRequest: null }),
    problem: { ...base.problem, ...failure },
    workflow: { ...base.workflow, pendingActivity: options.pendingActivity ?? null },
  });
}
