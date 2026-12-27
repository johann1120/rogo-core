import { NO_USAGE, type UsageSummary } from '@rogo/api-schemas';

import { ref, round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import {
  activityStep,
  definition,
  gateStep,
  record,
  resolvedAgent,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';
import { recordWithUsage } from '@/shared/lib/__fixtures__/usage';
import type {
  ActivityRecordRow,
  CrSnapshot,
  RecordCost,
  ReviewEvidenceSession,
  ReviewEvidenceState,
  ReviewTurnEvidence,
} from '../../../../lib/snapshotTypes';
import { rollupOfRecord, sumRollups } from '../../overview/facts';

export const DESIGN = 'detailed_design';
export const REVIEW = 'detailed_design_review_l1';
export const FLOW = 'doer-review-and-do';

export const DESIGN_STEP = activityStep({ id: 's3', stepIndex: 3, activityType: DESIGN });
export const DESIGN_GATE = gateStep({
  id: 's4',
  stepIndex: 4,
  config: {
    producerActivityType: DESIGN,
    validatorActivityTypes: [REVIEW],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  },
});

export const DRAFT_DESIGN = {
  summary: ['Adds a retry to the fetch client.'],
  narrative: 'The client retries once.',
  files: [
    {
      path: 'src/retry.ts',
      status: 'new',
      components: ['P1'],
      areas: ['net'],
      change: ['Retries once after a failure.'],
    },
    {
      path: 'src/client.ts',
      status: 'existing',
      components: ['P1'],
      areas: ['net'],
      change: ['Calls the retry.'],
    },
  ],
  verification: [
    { requirementId: 'R1', method: 'test', strategy: 'One retry.', specs: ['src/retry.spec.ts'] },
  ],
};

export const REVISED_DESIGN = {
  summary: ['Adds a bounded retry to the fetch client.'],
  narrative: 'The client retries three times with a backoff.',
  files: [
    {
      path: 'src/retry.ts',
      status: 'new',
      components: ['P1'],
      areas: ['net'],
      change: ['Retries three times with a backoff.'],
    },
    {
      path: 'src/client.ts',
      status: 'existing',
      components: ['P1'],
      areas: ['net'],
      change: ['Calls the retry.'],
    },
    {
      path: 'src/backoff.ts',
      status: 'new',
      components: ['P1'],
      areas: ['net'],
      change: ['Computes the wait.'],
    },
  ],
  verification: [
    {
      requirementId: 'R1',
      method: 'test',
      strategy: 'Three retries, then it gives up.',
      specs: ['src/retry.spec.ts'],
    },
  ],
};

export const CHECK_USAGE: UsageSummary = {
  ...NO_USAGE,
  estimatedUsd: 0.4,
  records: 1,
  tokens: { in: 12_000, cached: 2000, out: 900 },
};

export function checkSession(over?: Partial<ReviewEvidenceSession>): ReviewEvidenceSession {
  return {
    model: 'gpt-check',
    tokensInput: 12_000,
    tokensOutput: 900,
    apiCostUsd: 0.4,
    provenance: 'estimated',
    usage: CHECK_USAGE,
    agentId: 'agent-check',
    harness: 'codex',
    effort: 'medium',
    status: 'completed',
    durationMs: 95_000,
    ...over,
  };
}

export function evidence(
  state: ReviewEvidenceState,
  over?: Partial<ReviewTurnEvidence>,
): ReviewTurnEvidence {
  return {
    state,
    deliveryId: 'draft',
    source: { head: 'a1b2c3d4e5f6a7b8c9d0', tree: 'f0e1d2c3b4a59687', pins: {} },
    evidenceId: 'evidence-1',
    agentSessionId: 'session-check',
    experiments: 2,
    summary: 'Ran the retry spec against the draft: the second failure is not retried.',
    session: checkSession(),
    ...over,
  };
}

function output(contractId: string, payload: Record<string, unknown>, more?: object) {
  return { shape: 'structured', contractId, summary: 'done', documents: [], payload, ...more };
}

export const draft = record({
  id: 'draft',
  activityType: DESIGN,
  agentId: 'agent-designer',
  outputData: output('detailed_design@1', DRAFT_DESIGN),
  startedAt: '2026-01-01T00:00:00Z',
});

export function reviewOne(over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return record({
    id: 'review-1',
    activityType: REVIEW,
    agentId: 'agent-reviewer',
    inputData: { reviewed: { recordId: 'draft' }, parameters: { cycle: 1 } },
    outputData: output('detailed_design_review@1', REVISED_DESIGN, {
      reviewAndDo: true,
      summary: 'Revised for independent review',
    }),
    reviewTurn: {
      flow: FLOW,
      turn: 1,
      role: 'review',
      producer: DESIGN,
      reviewer: REVIEW,
      outcome: 'revised',
      revisionOf: null,
      evidence: evidence('observed'),
    },
    transcript: [
      { turn: 1, type: 'assistant', text: 'Reading the design.' },
      { turn: 2, type: 'tool_use', toolName: 'run_experiment' },
      { turn: 4, type: 'tool_use', toolName: 'run_experiment' },
      { turn: 5, type: 'tool_use', toolName: 'list_files' },
    ],
    comments: [
      {
        id: 'note-1',
        authorType: 'agent',
        authorId: 'agent-reviewer',
        commentText: 'The draft retried once; three with a backoff is what the request asks for.',
        isResolved: false,
        createdAt: '2026-01-01T00:04:00Z',
      },
    ],
    session: {
      model: 'claude-review',
      tokensInput: 30_000,
      tokensOutput: 2000,
      apiCostUsd: 0.6,
      provenance: 'estimated',
      usage: { ...CHECK_USAGE, estimatedUsd: 0.6, tokens: { in: 30_000, cached: 0, out: 2000 } },
    },
    startedAt: '2026-01-01T00:02:00Z',
    completedAt: '2026-01-01T00:05:00Z',
    ...over,
  });
}

export const publication = record({
  id: 'publish-1',
  activityType: DESIGN,
  agentId: 'agent-reviewer',
  inputData: { parameters: { cycle: 1 } },
  outputData: output('detailed_design@1', REVISED_DESIGN),
  reviewTurn: {
    flow: FLOW,
    turn: 1,
    role: 'publish',
    producer: DESIGN,
    reviewer: REVIEW,
    outcome: null,
    revisionOf: 'review-1',
    evidence: null,
  },
  session: null,
  startedAt: '2026-01-01T00:05:10Z',
  completedAt: '2026-01-01T00:05:11Z',
});

export function reviewTwo(over?: Partial<ActivityRecordRow>): ActivityRecordRow {
  return record({
    id: 'review-2',
    activityType: REVIEW,
    agentId: 'agent-second',
    inputData: { reviewed: { recordId: 'publish-1' }, parameters: { cycle: 2 } },
    outputData: output(
      'detailed_design_review@1',
      { verdict: 'approve', revisionId: 2, comments: [], conditions: [], mustAnswer: [] },
      { decision: 'approved' },
    ),
    reviewTurn: {
      flow: FLOW,
      turn: 2,
      role: 'review',
      producer: DESIGN,
      reviewer: REVIEW,
      outcome: 'approved',
      revisionOf: null,
      evidence: null,
    },
    transcript: [{ turn: 1, type: 'assistant', text: 'Reading the revision.' }],
    comments: [
      {
        id: 'deferred-1',
        authorType: 'agent',
        authorId: 'agent-second',
        commentText: 'The backoff ceiling is not set. Left for planning.',
        isResolved: false,
        createdAt: '2026-01-01T00:09:00Z',
        disposition: { kind: 'deferred', deliveryId: 'publish-1' },
      },
      {
        id: 'note-2',
        authorType: 'agent',
        authorId: 'agent-second',
        commentText: 'This will be deferred to a later stage, the reviewer wrote in prose.',
        isResolved: false,
        createdAt: '2026-01-01T00:09:30Z',
      },
    ],
    startedAt: '2026-01-01T00:06:00Z',
    completedAt: '2026-01-01T00:10:00Z',
    ...over,
  });
}

export const AGENTS = [
  { id: 'agent-designer', name: 'Designer' },
  { id: 'agent-reviewer', name: 'First reviewer' },
  { id: 'agent-second', name: 'Second reviewer' },
];

export function reviewAndFixSnapshot(
  records: {
    readonly first?: ActivityRecordRow;
    readonly second?: ActivityRecordRow | null;
    readonly published?: boolean;
  } = {},
  costs: ReadonlyMap<string, RecordCost> = new Map(),
): CrSnapshot {
  const first = records.first ?? reviewOne();
  const second = records.second === undefined ? reviewTwo() : records.second;
  const published = records.published !== false && first.reviewTurn?.outcome === 'revised';
  const roundOne = [first, ...(published ? [publication] : [])];
  const all = [draft, ...roundOne, ...(second === null || !published ? [] : [second])];
  const refs = (list: readonly ActivityRecordRow[]) =>
    list.map((r) => ({ ...ref(r), cost: costs.get(r.id) ?? null }));
  const costOf = (list: readonly ActivityRecordRow[]) =>
    sumRollups(list.map((r) => rollupOfRecord(costs.get(r.id) ?? null)));
  const placed = (id: string, number: number, list: readonly ActivityRecordRow[], cycle?: number) =>
    round(id, number, list, {
      ...(cycle !== undefined && { gateCycle: cycle }),
      records: refs(list),
      cost: costOf(list),
    });
  const later = second === null || !published ? [] : [second];
  const gateRounds = [
    placed('gate-r1', 1, roundOne, 1),
    ...later.map((r) => placed('gate-r2', 2, [r], 2)),
  ];
  return snapshot({
    workflowDefinition: definition([DESIGN_STEP, DESIGN_GATE]),
    crActivityRecords: all,
    resolvedAgents: [
      resolvedAgent({ activityType: DESIGN, agentId: 'agent-designer', agentName: 'Designer' }),
      resolvedAgent({
        activityType: REVIEW,
        agentId: 'agent-reviewer',
        agentName: 'First reviewer',
      }),
    ],
    currentRunId: 'run-1',
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s3', [placed('design-r1', 1, [draft])], { stepIndex: 3, cost: costOf([draft]) }),
          runStep('s4', gateRounds, {
            kind: 'gate_cycle',
            stepIndex: 4,
            cost: costOf([...roundOne, ...later]),
          }),
        ],
        { current: true, cost: costOf(all) },
      ),
    ],
  });
}

export function classicSnapshot(): CrSnapshot {
  const design = record({
    id: 'classic-design',
    activityType: DESIGN,
    agentId: 'agent-designer',
    outputData: output('detailed_design@1', DRAFT_DESIGN),
  });
  const rejected = record({
    id: 'classic-review-1',
    activityType: REVIEW,
    agentId: 'agent-reviewer',
    inputData: { parameters: { cycle: 1 } },
    outputData: output(
      'detailed_design_review@1',
      {
        verdict: 'revise',
        revisionId: 1,
        comments: [{ id: 'c1', comment: 'Retry three times.', kind: 'must_fix' }],
        conditions: [],
        mustAnswer: [],
      },
      { decision: 'rejected' },
    ),
    comments: [
      {
        id: 'legacy-note',
        authorType: 'agent',
        authorId: 'agent-reviewer',
        commentText: 'Deferred to planning, says an old note in prose.',
        isResolved: false,
        createdAt: '2026-01-01T00:03:00Z',
      },
    ],
  });
  const revised = record({
    id: 'classic-design-2',
    activityType: DESIGN,
    agentId: 'agent-designer',
    inputData: { parameters: { cycle: 2 } },
    outputData: output('detailed_design@1', REVISED_DESIGN),
  });
  const approved = record({
    id: 'classic-review-2',
    activityType: REVIEW,
    agentId: 'agent-reviewer',
    inputData: { parameters: { cycle: 2 } },
    outputData: output(
      'detailed_design_review@1',
      { verdict: 'approve', revisionId: 2, comments: [], conditions: [], mustAnswer: [] },
      { decision: 'approved' },
    ),
  });
  return snapshot({
    workflowDefinition: definition([DESIGN_STEP, DESIGN_GATE]),
    crActivityRecords: [design, rejected, revised, approved],
    currentRunId: 'run-1',
    runs: [
      run(
        'run-1',
        1,
        [
          runStep('s3', [round('design-r1', 1, [design])], { stepIndex: 3 }),
          runStep(
            's4',
            [
              round('gate-r1', 1, [rejected], { gateCycle: 1 }),
              round('gate-r2', 2, [revised, approved], { gateCycle: 2 }),
            ],
            { kind: 'gate_cycle', stepIndex: 4 },
          ),
        ],
        { current: true },
      ),
    ],
  });
}

export function estimatedCost(usd: number, sessions: number): RecordCost {
  return recordWithUsage({
    usd,
    unpriced: false,
    chargedUsd: 0,
    estimatedUsd: usd,
    knownUsd: usd,
    sessions,
    unpricedSessions: 0,
    requests: sessions,
    unpricedRequests: 0,
    partial: false,
  });
}
