// A past CR's question rounds, read (obligation-list-review-and-scoped-revision 5.3). The question
// round is gone: a reviewer that asks is refused at submit (the review protocol's
// `review_questions_asked`, since 1.2), and no gate runs an answer run or re-runs an asking
// reviewer. What stays is reading the records such a round left: a provisional verdict that asked
// and the re-run that superseded it (`parameters.supersedesRecordId`). The reader leaves the
// superseded one out (`supersededRecordIds`, `deliveries.ts`), so only the re-run's verdict counts
// — what the specs below seed directly.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import type { ActivityRecordRow } from '../../../../src/change-requests/core/domain/activity-record.js';
import { supersededRecordIds } from '../../../../src/change-requests/core/review-protocol/deliveries.js';
import { protocolRunState } from '../../../../src/change-requests/core/review-protocol/history.js';
import type { EngineRunContext } from '../../../../src/change-requests/core/structured-contract/index.js';
import {
  createEngine,
  createFinalizeHost,
} from '../../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { getStructuredContract } from '../../../../src/change-requests/core/structured-contract/registry.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeActivityRecordRepository } from '../../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeCoChangeIndex } from '../../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeReviewFollowUps } from '../../../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../../src/shared/core/ports/__fakes__/store.js';
import { specRunTools } from '../../../_helpers/run-tools.js';
import { commentsIn, TestStepComments } from '../../../_helpers/store-records.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures');
const ARCHITECT = JSON.parse(
  readFileSync(path.join(FIXTURES, 'prior-outputs/cr-3/solution_architect.json'), 'utf8'),
) as Record<string, unknown>;
const DESIGN = ARCHITECT['payload'] as Record<string, unknown>;

const SECTION = 'risks#risk-register';
const CR = 'cr-1';
const RUN = 'record-run';
const L2 = 'design_review_l2';
const QUESTION = { id: 'q1', text: 'Which key makes the retry idempotent?' };

let store: InMemoryStore;
let followUps: FakeReviewFollowUps;
let at = 0;

beforeAll(() => {
  registerActivityContracts();
});

beforeEach(() => {
  store = createInMemoryStore();
  followUps = new FakeReviewFollowUps();
  at = Date.parse('2026-10-15T10:00:00.000Z');
  registerDecisionMemory(new FakeDecisionMemory());
  registerCoChangeIndex(new FakeCoChangeIndex());
});

afterEach(() => {
  resetDecisionMemory();
  resetCoChangeIndex();
});

function record(
  id: string,
  activityType: string,
  inputData: Record<string, unknown>,
  outputData: Record<string, unknown> | null,
  status = 'success',
): ActivityRecordRow {
  at += 60_000;
  const row: ActivityRecordRow = {
    id,
    changeRequestId: CR,
    phaseId: null,
    activityType,
    agentId: 'agent-1',
    status,
    attemptNumber: 1,
    maxAttempts: 3,
    inputData,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: new Date(at),
    completedAt: status === 'success' ? new Date(at) : null,
    createdAt: new Date(at),
    updatedAt: new Date(at),
  };
  store.activityRecords.set(id, row);
  return row;
}

function context(over: Partial<EngineRunContext> = {}): EngineRunContext {
  return {
    activityRecordId: RUN,
    changeRequestId: CR,
    phaseId: null,
    planPhaseId: null,
    activityType: L2,
    crNumber: 3,
    crSlug: 'payments',
    crTitle: 'Payments',
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-3-payments',
    stepKey: 'default-cr-3--design_review_l2/cycle-1',
    priorOutputs: { solution_architect: { ...ARCHITECT, documentConformance: [] } },
    stepParameters: { assuranceLevel: 2 },
    documents: null,
    today: '2026-10-15',
    agentId: 'agent-1',
    ...over,
  };
}

function engine() {
  return createEngine({
    ...specRunTools(),
    persister: new FakeArtifactPersister(store),
    comments: new TestStepComments(store),
    audit: new FakeAuditEmitter(),
    reviewProtocol: {
      history: new FakeActivityRecordRepository(store),
      followUps,
    },
  });
}

function seedOpening(): void {
  record(
    'r1',
    'solution_architect',
    { stepKey: 'default-cr-2--solution_architect/cycle-1' },
    { contractId: 'solution_design@1', payload: DESIGN },
  );
  record(RUN, L2, { stepKey: 'default-cr-3--design_review_l2/cycle-1' }, null, 'running');
}

const MUST_FIX = {
  id: 'c1',
  doc: 'risks.md',
  sectionId: SECTION,
  comment: ['The retry writes the row twice.'],
  kind: 'must_fix',
  toHold: 'Name the idempotency key.',
};

// A provisional revise that asks before it is final.
const ASKING = { verdict: 'revise', revisionId: 1, comments: [MUST_FIX], questions: [QUESTION] };

async function deliver(over: Partial<EngineRunContext> = {}): Promise<Record<string, unknown>> {
  seedOpening();
  const outcome = await engine().runActivity(
    { contract: getStructuredContract('design_review@1'), activityRole: 'reviewer' },
    createFinalizeHost(ASKING),
    context(over),
  );
  expect(outcome.delivered, outcome.delivered ? '' : outcome.message).toBe(true);
  return outcome.delivered ? outcome.output : {};
}

describe('a reviewer that asks before its verdict', () => {
  it("an agent's review that asks is refused at the gate — no provisional verdict is delivered", async () => {
    seedOpening();
    const outcome = await engine().runActivity(
      { contract: getStructuredContract('design_review@1'), activityRole: 'reviewer' },
      createFinalizeHost(ASKING),
      context(),
    );
    expect(outcome.delivered).toBe(false);
    expect(outcome.delivered ? '' : outcome.message).toMatch(/questions \(q1\)/);
  });

  it("a person's review that asks is delivered, with no questions marker on its output", async () => {
    const output = await deliver({ submittedBy: 'person', agentId: null });
    expect(output['questions']).toBeUndefined();
  });
});

function design(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { contractId: 'solution_design@1', payload: { ...DESIGN, ...extra } };
}

// Two rounds of disagreement on T1 at the design gate (as `engine.spec.ts` seeds it), as the
// retired review threads recorded them: the reviewer in round 3 defers a new out-of-scope concern.
function seedDisagreement(): void {
  record(
    'd1',
    'solution_architect',
    { stepKey: 'default-cr-2--solution_architect/cycle-1' },
    design(),
  );
  record('v1', L2, { stepKey: 'default-cr-3--design_review_l2/cycle-1' }, review([MUST_FIX]));
  record(
    'd2',
    'solution_architect',
    { stepKey: 'default-cr-3--solution_architect/cycle-2' },
    design({ replies: [{ threadId: 'T1', kind: 'disagree', reason: 'Keyed already.' }] }),
  );
  record(
    'v2',
    L2,
    { stepKey: 'default-cr-3--design_review_l2/cycle-2' },
    {
      contractId: 'design_review@1',
      payload: {
        verdict: 'revise',
        revisionId: 2,
        comments: [],
        closes: [{ threadId: 'T1', outcome: 'still_open', why: 'Not by a key.' }],
      },
    },
  );
  record(
    'd3',
    'solution_architect',
    { stepKey: 'default-cr-3--solution_architect/cycle-3' },
    design({ replies: [{ threadId: 'T1', kind: 'disagree', reason: 'It is the row id.' }] }),
  );
}

// The round-3 verdict: T1 still open, and an out-of-scope concern.
function round3Verdict(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    verdict: 'revise',
    revisionId: 3,
    closes: [{ threadId: 'T1', outcome: 'still_open', why: 'Still not keyed.' }],
    comments: [
      {
        id: 'c2',
        doc: 'risks.md',
        sectionId: SECTION,
        comment: ['The audit log has no retention.'],
        kind: 'suggestion',
        outOfScope: true,
      },
    ],
    ...extra,
  };
}

const ROUND3 = { stepKey: 'default-cr-3--design_review_l2/cycle-3' };

async function runRound3(
  id: string,
  payload: Record<string, unknown>,
  stepParameters: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  record(id, L2, { ...ROUND3, parameters: stepParameters }, null, 'running');
  const outcome = await engine().runActivity(
    { contract: getStructuredContract('design_review@1'), activityRole: 'reviewer' },
    createFinalizeHost(payload),
    context({
      activityRecordId: id,
      stepKey: ROUND3.stepKey,
      // The revision under review is the round's (`revisionId: 3`).
      stepParameters: { cycle: 3, ...stepParameters },
    }),
  );
  expect(outcome.delivered, outcome.delivered ? '' : outcome.message).toBe(true);
  const row = store.activityRecords.get(id);
  if (row !== undefined) {
    at += 60_000;
    store.activityRecords.set(id, { ...row, status: 'success', completedAt: new Date(at) });
  }
  return outcome.delivered ? outcome.output : {};
}

// A provisional verdict stored before obligation-list-review 1.2: an agent's round-3 review that
// asked, marked, its side effects left to the re-run.
function seedProvisional(): void {
  record(
    'p1',
    L2,
    { ...ROUND3, parameters: { assuranceLevel: 2 } },
    {
      contractId: 'design_review@1',
      payload: round3Verdict({ questions: [QUESTION] }),
      questions: [QUESTION],
    },
  );
}

describe('a provisional verdict stored before the question round was removed, and its re-run', () => {
  it('an asking submission is refused now: it files no step comment and no follow-up', async () => {
    seedDisagreement();
    record('p1', L2, { ...ROUND3, parameters: { assuranceLevel: 2 } }, null, 'running');
    const outcome = await engine().runActivity(
      { contract: getStructuredContract('design_review@1'), activityRole: 'reviewer' },
      createFinalizeHost(round3Verdict({ questions: [QUESTION] })),
      context({ activityRecordId: 'p1', stepKey: ROUND3.stepKey, stepParameters: { cycle: 3 } }),
    );

    expect(outcome.delivered).toBe(false);
    expect(followUps.filed).toEqual([]);
    expect(commentsIn(store)).toEqual([]);
  });

  it('the re-run that supersedes a stored one does all of them, once', async () => {
    seedDisagreement();
    seedProvisional();
    const output = await runRound3('p2', round3Verdict(), {
      assuranceLevel: 2,
      reviewAnswers: [{ questionId: 'q1', question: QUESTION.text, text: 'The row id.' }],
      supersedesRecordId: 'p1',
    });

    expect(output['questions']).toBeUndefined();
    // Nothing escalates by thread any more (5.4); the out-of-scope finding is the follow-up.
    expect(output['escalate']).toBeUndefined();
    expect(followUps.filed.map((f) => [f.ref, f.text])).toEqual([
      ['c2.r3', 'The audit log has no retention.'],
    ]);
    expect(commentsIn(store).map((c) => c.activityRecordId)).toEqual(['p2']);
  });

  it('a concern the provisional verdict deferred and the re-run dropped is never filed', async () => {
    seedDisagreement();
    seedProvisional();
    // The answer settled scope: the re-run drops the concern and continues T1 instead.
    const continued = { ...MUST_FIX, id: 'c3', threadId: 'T1' };
    await runRound3('p2', round3Verdict({ comments: [continued], closes: [] }), {
      assuranceLevel: 2,
      reviewAnswers: [{ questionId: 'q1', question: QUESTION.text, text: 'Kept 30 days.' }],
      supersedesRecordId: 'p1',
    });

    expect(followUps.filed).toEqual([]);
  });
});

function review(comments: unknown[]): Record<string, unknown> {
  return {
    contractId: 'design_review@1',
    payload: { verdict: comments.length > 0 ? 'revise' : 'approve', revisionId: 1, comments },
  };
}

describe("the gate's history", () => {
  it('leaves out a provisional verdict its re-run superseded', () => {
    record(
      'r1',
      'solution_architect',
      { stepKey: 'default-cr-2--solution_architect/cycle-1' },
      { contractId: 'solution_design@1', payload: DESIGN },
    );
    record('r2', L2, { stepKey: 'default-cr-3--design_review_l2/cycle-1' }, review([MUST_FIX]));
    record(
      'r3',
      L2,
      {
        stepKey: 'default-cr-3--design_review_l2/cycle-1',
        parameters: { supersedesRecordId: 'r2' },
      },
      review([]),
    );
    const records = [...store.activityRecords.values()];
    expect([...supersededRecordIds(records)]).toEqual(['r2']);
    const state = protocolRunState({
      changeRequestId: CR,
      stepKey: 'default-cr-3--solution_architect/cycle-2',
      activityType: 'solution_architect',
      activityRecordId: null,
      side: 'doer',
      submittedBy: 'agent',
      records,
      lookup: protocolContractLookup,
    });
    // The provisional verdict is no delivery: only the re-run's verdict counts.
    expect(state.deliveries.map((d) => d.record.id)).toEqual(['r1', 'r3']);
  });

  it('without a re-run the verdict is a delivery', () => {
    record(
      'r1',
      'solution_architect',
      { stepKey: 'default-cr-2--solution_architect/cycle-1' },
      { contractId: 'solution_design@1', payload: DESIGN },
    );
    record(
      'r2',
      L2,
      { stepKey: 'default-cr-3--design_review_l2/cycle-1' },
      {
        contractId: 'design_review@1',
        payload: { verdict: 'revise', revisionId: 1, comments: [MUST_FIX] },
      },
    );
    const state = protocolRunState({
      changeRequestId: CR,
      stepKey: 'default-cr-3--solution_architect/cycle-1',
      activityType: 'solution_architect',
      activityRecordId: null,
      side: 'doer',
      submittedBy: 'agent',
      records: [...store.activityRecords.values()],
      lookup: protocolContractLookup,
    });
    expect(state.deliveries.map((d) => d.record.id)).toEqual(['r1', 'r2']);
  });
});
