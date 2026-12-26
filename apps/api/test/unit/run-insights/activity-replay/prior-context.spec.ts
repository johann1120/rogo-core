import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { workflowIdFor } from '../../../../src/change-requests/core/domain/workflow-id.js';
import { initialBudgetContinuation } from '../../../../src/change-requests/core/structured-contract/budget-continuation-state.js';
import {
  historicalImage,
  recoveredDocument,
} from '../../../../src/run-insights/core/activity-replay/historical-image.js';
import { sourceSchema } from '../../../../src/run-insights/core/activity-replay/manifest.js';
import {
  continuation,
  historicalContext,
  reconcile,
  workspaceSelection,
} from '../../../../src/run-insights/core/activity-replay/preparation.js';
import { attemptSchema } from '../../../../src/run-insights/core/domain/replay-attempt.js';

function fixture() {
  const cr = randomUUID(),
    run = randomUUID(),
    agent = randomUUID();
  const id = randomUUID(),
    reviewer = randomUUID(),
    revise = randomUUID();
  const time = '2026-01-01T00:00:00.000Z';
  const tree = 'b'.repeat(40);
  const owner = {
    activityRecordId: id,
    changeRequestId: cr,
    activityType: 'developer',
    cycle: 1,
    workflowId: workflowIdFor(cr),
    executionEpoch: 1,
    generation: 9,
    stepKey: 'gate',
    seat: { kind: 'single' as const, key: 'main' },
  };
  const state = {
    ...initialBudgetContinuation(owner, 1),
    phase: 'final',
    acceptedRevision: 1,
    activeSubmissionRevision: 1,
  };
  const producer = attemptSchema.parse({
    id,
    attempt: 1,
    run,
    runNumber: 2,
    phase: null,
    step: 'developer',
    stepKey: 'gate',
    cycle: 1,
    seat: 'single:main',
    head: 'a'.repeat(40),
    delivered: null,
    input: {
      completionGeneration: 9,
      budgetContinuationOwner: owner,
      execution: { agentId: agent, model: 'fixture', harness: 'claude_code' },
    },
    output: {
      identity: { side: 'doer', recordId: id, levelId: 'developer' },
      delivered: { documents: [], deliveredTree: tree },
      run: { budgetContinuation: state },
    },
    trigger: { trigger: 'first', priorCommentCount: 0, cycle: 1, temporalAttempt: 1 },
    agent,
    deployment: null,
    caps: null,
    documents: null,
    started: time,
    ended: time,
    status: 'success',
    sessions: [{ model: 'fixture', harness: 'claude_code' }],
  });
  const reviewed = { level: 'developer', recordId: id };
  const failedList = [
    {
      source: 'reviewer',
      deliveryRecordId: id,
      producer: 'developer',
      reviewer: 'review',
      obligationId: null,
      ledgerDigest: null,
      reason: 'private finding',
      toHold: null,
      anchor: null,
      findingId: null,
    },
  ];
  const comments = 'private feedback';
  const review = attemptSchema.parse({
    ...producer,
    id: reviewer,
    step: 'review',
    input: {
      completionGeneration: 9,
      reviewed,
      phaseDeliveries: { level: 'developer', references: [reviewed] },
      parameters: { cycle: 1 },
    },
    output: {
      identity: { side: 'reviewer', recordId: reviewer },
      reviewed: { recordId: id, delivered: tree, upstream: [] },
      decision: 'rejected',
      comments,
      failedList,
    },
  });
  const revision = attemptSchema.parse({
    ...producer,
    id: revise,
    cycle: 2,
    trigger: { trigger: 'send_back', cycle: 2, priorCommentCount: 1 },
    input: { failedList, completionGeneration: 9 },
    output: null,
  });
  const round = {
    id: randomUUID(),
    number: 1,
    openedBy: 'first',
    phaseId: null,
    gateCycle: 1,
    redoRequestId: null,
    openedAt: time,
    source: 'workflow',
  };
  const step = {
    id: randomUUID(),
    kind: 'gate_cycle',
    stepKey: 'gate',
    phaseNumber: null,
    stepIndex: 0,
    parentRoundId: null,
    rounds: [round, { ...round, id: randomUUID(), number: 2, gateCycle: 2, openedBy: 'send_back' }],
  };
  const docRun = {
    id: run,
    number: 2,
    reason: 'restart',
    redoRequestId: null,
    startedAt: time,
    startedBy: null,
    endedAt: null,
    endReason: null,
    source: 'workflow',
    steps: [step],
  };
  const placement = {
    stepKey: 'gate',
    kind: 'gate_cycle',
    phaseNumber: null,
    stepIndex: 0,
    phaseId: null,
    round: 1,
    gateCycle: 1,
  };
  const scheduled = {
    ...review.input,
    parameters: {},
    activityType: 'review',
    changeRequestId: cr,
    recordId: reviewer,
    workflowId: owner.workflowId,
    attempt: 1,
    run: 2,
    cycle: 1,
    placement: [placement],
    independence: { producerActivityType: 'developer' },
  };
  const source = sourceSchema.parse({
    cr,
    number: 1,
    repository: randomUUID(),
    customer: randomUUID(),
    cutoff: time,
    schemaVersion: 'fixture',
    clone: 'sample',
    generation: 9,
    version: 10,
    document: { runs: [docRun], comments: [{ activityRecordId: reviewer, commentText: comments }] },
    request: {},
    definitions: null,
    settings: null,
    attempts: [producer, review, revision],
    sealed: [
      {
        id: reviewer,
        attempt: 1,
        generation: 9,
        digest: null,
        evidence: null,
        scheduled,
        gaps: [],
      },
    ],
  });
  return { source, producer, review, revision, tree, state, owner, scheduled, placement };
}

it('separates a single owned budget segment from proof of a fresh provider session', () => {
  const { source, producer, state, owner } = fixture();
  const inspect = (data: unknown) =>
    historicalContext(source, { ...producer, output: { run: { budgetContinuation: data } } })
      .ownership;
  expect(historicalContext(source, producer)).toMatchObject({
    ownership: 'single segment',
    sessions: [{ assignmentMatches: true }],
    gaps: [],
  });
  expect(continuation(producer, 'unknown')).toBe('unknown');
  expect(inspect({ ...state, owner: { ...owner, activityRecordId: randomUUID() } })).toBe(
    'conflicting',
  );
  expect(inspect({ ...state, segment: 2 })).toBe('continued');
  expect(inspect({ ...state, acceptedRevision: 2 })).toBe('conflicting');
});

it('uses exact prior references without exposing the current verdict or future outcomes', () => {
  const { source, review, producer, tree } = fixture();
  const context = historicalContext(source, review);
  expect(context.records.map((r) => r.record)).toEqual([producer.id, producer.id]);
  expect(workspaceSelection(source, review).tree).toBe(tree);
  expect(JSON.stringify(context)).not.toContain('private feedback');
  expect(historicalContext(source, { ...review, output: { comments: 'changed' } })).toEqual(
    context,
  );
  for (const patch of [
    { phase: randomUUID() },
    { run: randomUUID() },
    { status: 'failed' },
    { ended: '2026-01-02T00:00:00.000Z' },
  ]) {
    const changed = { ...source, attempts: [{ ...producer, ...patch }, review] };
    expect(() => workspaceSelection(changed, review)).toThrow('reviewed delivery');
    expect(historicalContext(changed, review).gaps).toContain(
      'missing or conflicting reviewed record',
    );
  }
});

it('links the exact rejected tree, failed entries and matching CR comment without publishing text', () => {
  const { source, producer, review, revision, tree } = fixture();
  const context = historicalContext(source, revision);
  expect(context.revision).toMatchObject({
    producer: producer.id,
    reviewer: review.id,
    tree,
    failedCount: 1,
  });
  expect(JSON.stringify(context)).not.toContain('private');
  expect(workspaceSelection(source, revision).tree).toBe(tree);
  expect(historicalContext({ ...source, document: {} }, revision).revision).toBeNull();
  expect(
    historicalContext(
      {
        ...source,
        attempts: [producer, { ...review, output: { ...review.output, failedList: [] } }, revision],
      },
      revision,
    ).revision,
  ).toBeNull();
  expect(() =>
    workspaceSelection({ ...source, attempts: [producer, { ...producer, attempt: 2 }] }, revision),
  ).toThrow('preceding producer');
});

it('checks the scheduled attempt against stored parameters, workflow placement and phase facts', () => {
  const { source, review, scheduled, placement } = fixture();
  expect(reconcile(source, review)).toEqual([]);
  const check = (patch: Record<string, unknown>) =>
    reconcile(
      {
        ...source,
        sealed: source.sealed?.map((s) => ({ ...s, scheduled: { ...scheduled, ...patch } })),
      },
      review,
    );
  for (const [key, value] of Object.entries({
    cycle: 2,
    workflowId: 'foreign',
    run: 3,
    attempt: 2,
    phaseDeliveries: null,
    priorComments: ['extra'],
    parameters: { other: 1 },
    independence: { producerActivityType: 'other' },
    placement: [{ ...placement, round: 2 }],
  })) {
    expect(check({ [key]: value })).toContain(key);
  }
  expect(
    reconcile({ ...source, sealed: [...(source.sealed ?? []), ...(source.sealed ?? [])] }, review),
  ).toEqual(['conflicting scheduled input']);
});

it('verifies the role of every upstream and step source and refuses a future match by id', () => {
  const { source, producer, review } = fixture();
  const input = {
    upstream: [{ recordId: producer.id, level: 'developer' }],
    stepSources: [
      { activityType: 'developer', recordId: producer.id },
      { activityType: 'optional', recordId: null, skipped: true },
    ],
  };
  expect(historicalContext(source, { ...review, input }).records.map((r) => r.part)).toEqual([
    'upstream',
    'stepSources',
  ]);
  const conflicting = {
    upstream: [{ recordId: producer.id, level: 'wrong' }],
    stepSources: [{ activityType: 'wrong', recordId: producer.id }],
  };
  expect(historicalContext(source, { ...review, input: conflicting }).records).toEqual([]);
  const future = { ...producer, ended: '2026-01-01T00:00:01.000Z' };
  expect(
    historicalContext({ ...source, attempts: [future, review] }, { ...review, input }).records,
  ).toEqual([]);
});

it('reconstructs the revision call from its prior records while keeping outcome and provider state unavailable', () => {
  const { source, producer, revision } = fixture();
  const attempt = {
    ...revision,
    input: {
      ...revision.input,
      changeRequestId: source.cr,
      activityType: revision.step,
      completionGeneration: 9,
    },
    output: { later: 'future answer' },
  };
  const result = historicalImage(source, attempt, ['scheduled workflow input']);
  expect(result.live).toBe(false);
  expect(result.input).toMatchObject({
    recordId: revision.id,
    priorComments: ['private feedback'],
  });
  expect(result.records.map((r) => r.id)).toEqual([producer.id]);
  expect(result.gaps).toContain('scheduled prior comment text and framing');
  expect(JSON.stringify(result)).not.toContain('future answer');
  expect(() =>
    historicalImage(
      source,
      { ...attempt, input: { ...attempt.input, changeRequestId: randomUUID() } },
      [],
    ),
  ).toThrow('conflicting');
});

it('keeps restored document paths inside the CR and makes the missing title block explicit', () => {
  const { source, producer, review } = fixture();
  const file = '_rogo/change-requests/CR-1-test/design/design.md';
  const design = {
    ...producer,
    output: {
      ...producer.output,
      delivered: { documents: [file], renderedDocuments: { 'design.md': '## Evidence' } },
    },
  };
  const target = {
    ...review,
    input: {
      changeRequestId: source.cr,
      activityType: review.step,
      upstream: [{ recordId: design.id, level: 'developer' }],
    },
  };
  const result = historicalImage({ ...source, attempts: [design, target] }, target, []);
  expect(result.documents).toEqual([
    { file, content: '## Evidence', record: design.id, provenance: 'retained sections' },
  ]);
  expect(result.gaps).toContain('design title blocks and unretained sections');
  expect(
    recoveredDocument.safeParse({ ...result.documents[0], file: file.replace('design/', '../') })
      .success,
  ).toBe(false);
});
