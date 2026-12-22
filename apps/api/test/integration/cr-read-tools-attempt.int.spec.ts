// _plans/cr-diagnosis-finds-the-cause.md 2.2-2.4: `explain_cr` tells the failed attempt's story —
// `attempt` (how the run ended, its turns, submits and cost, and whether the failure came after
// it) and `problem.causeChain` (the record's `error_detail`) — the sentences name the innermost
// cause, and `answer_cr_now` prints `run` and `cause` under `says`. With neither recorded, or an
// older api that sends neither, the block is the baseline's (cr-read-tools.baseline.spec.ts).

import { randomUUID } from 'node:crypto';

import type { ExplainCrResult, FindCrMatch } from '@rogo/api-schemas';
import { crStatusSchema, explainCrResultSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FakeCrAttemptReader } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrAttemptReader.js';
import { renderCrNow } from '../../src/change-requests/core/agent-interface/answers/cr.js';
import { getCrAttemptReader } from '../../src/change-requests/core/agent-interface/CrAttemptReader.port.js';
import {
  explainCr,
  type OperationsSystem,
} from '../../src/change-requests/features/agent-interface/read-tools.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const OPS = {
  kind: 'system',
  id: 'ops-system',
  customerId: null,
} as unknown as OperationsSystem;

const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const RECORD = 'ar-failed';
const REASON = 'Interrupted: the run lost its session lease while the step ran';
const STORE_ERROR = 'new row for relation "hosted_sessions" violates check constraint';
const CHAIN = [
  { name: 'AbortError', message: REASON },
  {
    name: 'SessionAnchorWriteError',
    message: 'session lease lost for k (epoch 1): the session could not be saved after the run',
  },
  { name: 'PrismaClientUnknownRequestError', message: STORE_ERROR, code: 'P2010' },
];

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetAllPorts();
});

// A change request parked on its failed developer step, as the baseline's step_failed case.
async function parkedOnFailedStep(): Promise<string> {
  const cr = await seedChangeRequest(h, { title: 'Stuck', status: 'blocked' });
  const now = new Date();
  h.store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: cr.id,
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'failed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: REASON,
    correlationId: 'corr-worker',
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  h.store.eventLog.push({
    id: randomUUID(),
    eventType: 'cr.blocked',
    changeRequestId: cr.id,
    correlationId: 'corr',
    occurredAt: now,
    entityType: 'change_request',
    entityId: cr.id,
    eventData: { reason: REASON, blockKind: 'error', stepIndex: 2, gate: null },
    createdAt: now,
  });
  installStoredCrFixture(h.store, cr.id);
  return cr.id;
}

function recordTheAttempt(errorDetail: unknown = CHAIN): void {
  (getCrAttemptReader() as FakeCrAttemptReader).set({
    activityRecordId: RECORD,
    status: 'failed',
    errorDetail,
    submitAttempts: null,
    submitRejections: null,
    sessions: [
      {
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        stopReason: 'end_turn',
        numTurns: 61,
        costUsd: 3.7,
        startedAt: new Date(),
      },
    ],
    turnsRecorded: 61,
    toolCalls: [
      {
        activityRecordId: RECORD,
        name: 'mcp__rogo_developer__submit_file_changes',
        calls: 1,
        rejected: 0,
      },
    ],
  });
}

function crNowOf(result: ExplainCrResult): string[] {
  const match: FindCrMatch = {
    changeRequestId: result.changeRequestId,
    displayNumber: result.displayNumber,
    title: result.title,
    repositoryId: TEST_IDS.repositoryId,
    repositoryName: 'Test Repository',
    customerId: CUSTOMER,
    status: crStatusSchema.parse(result.status),
  };
  return renderCrNow(
    { match, explained: result, logs: null },
    { env: 'local', readAt: '2026-10-18T22:14:00.000Z', apiSha: 'abc1234', webUrl: 'https://web' },
  )
    .replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\dZ/g, '<minute>')
    .split('\n');
}

const BASELINE_HEAD = [
  '── rogo cr-now · local · CR-1 ──',
  'CR-1        Stuck',
  'repository  Test Repository',
  'status      blocked',
  'state       stuck',
  'step        solution architect',
  'since       <minute>',
  'says        failed at solution architect (attempt 1)',
];
const BASELINE_TAIL = (id: string): string[] => [
  'waits on    step_failed · solution_architect',
  'next        act (also next_actions)',
  'pr          —',
  'errors      —',
  `open        https://web/change-requests/${id}`,
  'read at     <minute> · api abc1234',
  '── end ──',
];

describe('explain_cr tells the attempt’s story', () => {
  it('the run, the cause chain, and sentences that name the innermost cause', async () => {
    const id = await parkedOnFailedStep();
    recordTheAttempt();
    const result = await explainCr(OPS, { changeRequestId: id }, EVERYONE);
    expect(explainCrResultSchema.parse(result)).toBeTruthy();

    expect(result.attempt).toEqual({
      activityRecordId: RECORD,
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      stopReason: 'end_turn',
      turns: 61,
      turnsRecorded: 61,
      submits: 1,
      rejectedSubmits: 0,
      costUsd: 3.7,
      failedAfterRun: true,
    });
    expect(result.problem?.causeChain).toEqual(CHAIN);
    expect(result.problem?.causeChain?.at(-1)?.message).toBe(STORE_ERROR);

    const factsSays = `CR-1 is parked: a step failed at solution architect on attempt 1: ${REASON}. The cause: ${STORE_ERROR}.`;
    expect(result.facts?.says).toBe(factsSays);
    expect(result.says).toBe(
      // The facts' sentence already names the cause; the problem's sentence does not repeat it.
      `${factsSays} It parked at solution_architect: ${REASON}. ` +
        'Its run (claude_code, claude-sonnet-5-5) ended end_turn after 61 turns, 1 submit, $3.70; the failure came after the run. ' +
        `The workflow: ${REASON}.`,
    );
    // The cause key does not move with the cause's words.
    expect(result.facts?.cause?.key).toBe(
      `${id}:step_failed:activityType=solution_architect|attempt=1|failedRecordId=${RECORD}|phase=-`,
    );

    expect(crNowOf(result)).toEqual([
      ...BASELINE_HEAD,
      'run         end_turn · 61 turns · 1 submit · $3.70 · failed after the run',
      `cause       ${STORE_ERROR} [P2010]`,
      ...BASELINE_TAIL(id),
    ]);
  });

  it('a cause chain without a session: the cause line, no run line', async () => {
    const id = await parkedOnFailedStep();
    (getCrAttemptReader() as FakeCrAttemptReader).set({
      activityRecordId: RECORD,
      status: 'failed',
      errorDetail: CHAIN,
      submitAttempts: null,
      submitRejections: null,
      sessions: [],
      turnsRecorded: 0,
      toolCalls: [],
    });
    const result = await explainCr(OPS, { changeRequestId: id }, EVERYONE);
    expect(result.attempt).toBeNull();
    expect(crNowOf(result)).toEqual([
      ...BASELINE_HEAD,
      `cause       ${STORE_ERROR} [P2010]`,
      ...BASELINE_TAIL(id),
    ]);
  });

  it('nothing recorded: attempt and causeChain null, the says and the block the baseline’s', async () => {
    const id = await parkedOnFailedStep();
    const result = await explainCr(OPS, { changeRequestId: id }, EVERYONE);
    expect(result.attempt).toBeNull();
    expect(result.problem?.causeChain).toBeNull();
    expect(result.says).toBe(
      `CR-1 is parked: a step failed at solution architect on attempt 1: ${REASON}. It parked at solution_architect: ${REASON}. The workflow: ${REASON}.`,
    );
    expect(crNowOf(result)).toEqual([...BASELINE_HEAD, ...BASELINE_TAIL(id)]);
  });

  it('an older api that sends neither field: the bridge parses it and prints the baseline block', async () => {
    const id = await parkedOnFailedStep();
    recordTheAttempt();
    const full = await explainCr(OPS, { changeRequestId: id }, EVERYONE);
    const wire = structuredClone(full) as Partial<ExplainCrResult>;
    delete wire.attempt;
    if (wire.problem != null) delete wire.problem.causeChain;
    const older = explainCrResultSchema.parse(wire);
    expect(older.attempt).toBeUndefined();
    expect(older.problem?.causeChain).toBeUndefined();
    expect(crNowOf(older)).toEqual([...BASELINE_HEAD, ...BASELINE_TAIL(id)]);
  });

  // run-logging-and-error-handling 2.11: a judge's reply over 1 KB whose telling part is at its
  // end — `problem.evidence` keeps it whole, the chain's links leave it out, the sentences and
  // the cr-now block print its first 1 KB and say it was cut.
  it('the judge’s evidence: whole in problem.evidence, cut with a note in the text', async () => {
    const id = await parkedOnFailedStep();
    const reply = `${'The answer cites the rule. '.repeat(60)}VERDICT: maybe`;
    const judged = [
      { name: 'ObligationJudgeUnavailableError', message: 'the judge could not judge' },
      { name: 'JudgeReplyInvalid', message: 'the reply is not JSON', evidence: reply },
    ];
    recordTheAttempt(judged);
    const result = await explainCr(OPS, { changeRequestId: id }, EVERYONE);
    expect(explainCrResultSchema.parse(result)).toBeTruthy();
    expect(result.problem?.evidence).toBe(reply);
    expect(result.problem?.causeChain).toEqual([
      judged[0],
      { name: 'JudgeReplyInvalid', message: 'the reply is not JSON' },
    ]);
    expect(result.says).toContain(`Its evidence: «${reply.slice(0, 1024).trimEnd()}»`);
    expect(result.says).toContain(
      `(cut at 1024 of ${String(reply.length)} characters; problem.evidence has it whole).`,
    );
    expect(result.says).not.toContain('VERDICT: maybe');

    const block = crNowOf(result);
    const cause = block.indexOf('cause       the reply is not JSON');
    expect(cause).toBeGreaterThan(0);
    expect(block[cause + 1]).toBe(`evidence    ${reply.slice(0, 1024).trimEnd()}`);
    expect(block[cause + 2]).toBe(
      `  … cut at 1024 of ${String(reply.length)} characters; explain_cr's problem.evidence has it whole`,
    );
  });

  it('a failed attempt read never fails the answer', async () => {
    const id = await parkedOnFailedStep();
    const reader = getCrAttemptReader() as FakeCrAttemptReader;
    reader.read = () => Promise.reject(new Error('db down'));
    const result = await explainCr(OPS, { changeRequestId: id }, EVERYONE);
    expect(result.attempt).toBeNull();
    expect(result.problem?.causeChain).toBeNull();
  });
});
