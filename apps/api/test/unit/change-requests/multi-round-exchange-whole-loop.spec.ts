import type { FindingResponse, ReviseFileChangesInput } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  type SessionSeat,
  seatSessionKey,
} from '../../../src/agent-execution/core/domain/session-anchor.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { HeadlessSessionDriver } from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { NO_SUBMITS } from '../../../src/change-requests/core/domain/submit-evidence.js';
import { roundSessionModeOf } from '../../../src/change-requests/core/levels/session-continuity.js';
import {
  type FailedEntry,
  verifierFailedEntry,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  outOfBoundsOf,
  reviseScopeFindings,
} from '../../../src/change-requests/core/review-protocol/revise-scope-rule.js';
import {
  activityCompletionChecks,
  READY_FOR_REVIEW_CHECK_ID,
} from '../../../src/change-requests/core/structured-contract/completion/ready-for-review.js';
import {
  SELF_REVIEW_CHECK_ID,
  withWorkBinding,
  workChangedSinceAccepted,
} from '../../../src/change-requests/core/structured-contract/completion/self-review.js';
import { contractForRun } from '../../../src/change-requests/core/structured-contract/for-run.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  mergeRevise,
  REVISE_STALE_BASE,
} from '../../../src/change-requests/core/structured-contract/revise-merge.js';
import { emptyValidationRecord } from '../../../src/change-requests/core/structured-contract/validation-record.js';
import { earlierRoundsOf } from '../../../src/change-requests/infrastructure/agents/execution/round-sessions.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

import {
  burdenOf,
  DEVELOPER_ROUND_1,
  EXCHANGE_BASE_RECORD,
  EXCHANGE_FAILED_LIST,
  EXCHANGE_FILES,
  EXCHANGE_FINDING,
  type ExchangeSubmit,
  REVIEWER_ROUND_1,
  REVIEWER_ROUND_2,
} from './_multi-round-exchange.js';

const PHASE_0 = {
  developer: { fields: 154, repeated: 73, handoffs: 4 },
  reviewer: { fields: 40, repeated: 4, handoffs: 2 },
};

const DEVELOPER_1 = {
  summary: DEVELOPER_ROUND_1.summary,
  steps: DEVELOPER_ROUND_1.steps,
  documentConformance: DEVELOPER_ROUND_1.documentConformance,
};

const DEVELOPER_1_STORED = {
  ...DEVELOPER_1,
  fileChanges: DEVELOPER_ROUND_1.fileChanges,
  reportVersion: 2,
};

type Revise = Pick<ReviseFileChangesInput, 'base' | 'summary'> & {
  responses: Omit<FindingResponse, 'parts'>[];
};

const DEVELOPER_2: Revise = {
  base: { recordId: EXCHANGE_BASE_RECORD, digest: payloadDigest(DEVELOPER_1_STORED) },
  responses: [
    {
      id: EXCHANGE_FINDING.id,
      status: 'fixed',
      proof: `${EXCHANGE_FILES.spec} — a question change returns the list to the top`,
    },
  ],
  summary: ['Clear and every question change return the question list to the top.'],
};

const DEVELOPER_2_AFTER_SELF_REVIEW: Revise = {
  ...DEVELOPER_2,
  responses: [
    {
      id: EXCHANGE_FINDING.id,
      status: 'fixed',
      proof: `${EXCHANGE_FILES.spec} — a question change returns the list to the top, the early return included`,
    },
  ],
};

const EXCHANGE_NOW: readonly ExchangeSubmit[] = [
  { role: 'developer', round: 1, turn: 'submit', payload: DEVELOPER_1 },
  { role: 'reviewer', round: 1, turn: 'submit', payload: REVIEWER_ROUND_1 },
  { role: 'developer', round: 2, turn: 'submit', payload: DEVELOPER_2 },
  { role: 'developer', round: 2, turn: 'submit', payload: DEVELOPER_2_AFTER_SELF_REVIEW },
  { role: 'reviewer', round: 2, turn: 'submit', payload: REVIEWER_ROUND_2 },
];

const SHARED_FIX = [
  { path: EXCHANGE_FILES.scroll, status: 'added' },
  { path: EXCHANGE_FILES.clear, status: 'modified' },
  { path: EXCHANGE_FILES.change, status: 'modified' },
  { path: EXCHANGE_FILES.spec, status: 'modified' },
];

const quiet = (): void => undefined;
const none = () => Promise.resolve(null);

let whole: StructuredContract;
let revise: StructuredContract;
let review: StructuredContract;

function reviseCtx(
  treeChanges: readonly { path: string; status: string }[] = SHARED_FIX,
  failedList: readonly FailedEntry[] = EXCHANGE_FAILED_LIST,
): Record<string, unknown> {
  return {
    revise: {
      baseRecordId: EXCHANGE_BASE_RECORD,
      baseDigest: payloadDigest(DEVELOPER_1_STORED),
      basePayload: DEVELOPER_1_STORED,
      failedList,
      baseTree: 'tree-1',
    },
    reviewProtocol: { findingProtocol: 2 },
    pathExists: () => true,
    plannedStepIds: ['S1', 'S2'],
    reviseWork: { treeChanges },
  };
}

function merged(envelope: unknown, ctx = reviseCtx()): unknown {
  const result = mergeRevise(revise, ctx, envelope);
  if (result.kind !== 'merged') throw new Error(JSON.stringify(result));
  return (revise.storedSchema ?? revise.schema).parse(revise.schema.parse(result.payload));
}

function codesOf(envelope: unknown, ctx = reviseCtx()): string[] {
  return reviseScopeFindings(revise, merged(envelope, ctx), ctx).map((finding) => finding.code);
}

function shownToReviewer(envelope: unknown, ctx = reviseCtx()): string[] {
  return (outOfBoundsOf(revise, merged(envelope, ctx), ctx) ?? []).map((part) => part.part);
}

function turnsAfter(contract: StructuredContract, submitted: unknown, gateContext: unknown) {
  const record = withWorkBinding(
    emptyValidationRecord(null),
    { digest: payloadDigest(submitted), tree: 'tree-2' },
    '2026-12-23T00:00:00.000Z',
  );
  return activityCompletionChecks(contract)
    .filter((check) => check.id === SELF_REVIEW_CHECK_ID || check.id === READY_FOR_REVIEW_CHECK_ID)
    .map((check) =>
      check.check({
        validation: record,
        trigger: 'end_turn',
        limits: { followUpsLeft: 1 } as never,
        activityType: 'developer',
        submitTool: 'submit_file_changes',
        submitted,
        gateContext,
        rejections: [],
        submits: NO_SUBMITS,
        finalText: '',
        followUpsSent: [],
        run: { stepParameters: {}, priorOutputs: {} },
      }),
    )
    .map((finding) => finding?.checkId);
}

const DEVELOPER_SEAT: SessionSeat = {
  changeRequestId: 'cr',
  stepId: 'phases--P1--developer',
  phaseId: 'P1',
  cycle: 1,
  activityType: 'developer',
  member: null,
};
const REVIEWER_SEAT: SessionSeat = {
  ...DEVELOPER_SEAT,
  stepId: 'phases--P1--code_review_l2',
  activityType: 'code_review_l2',
};

function sessions(frozen: Record<string, string>) {
  const leases = new InMemorySessionLeaseStore();
  const anchors = new InMemoryHostedSessionStore(() => leases);
  const driver = new HeadlessSessionDriver({
    anchors: () => anchors,
    leases: () => leases,
    logger: { info: quiet, warn: quiet, debug: quiet } as never,
  });
  const calls: RunParams[] = [];
  let made = 0;
  const inner: IHeadlessAgentRunner = {
    run: async (params) => {
      calls.push(params);
      made += 1;
      const session =
        params.resume === undefined || params.forkSession === true
          ? `session-${String(made)}`
          : params.resume;
      await params.onSessionStarted?.({
        providerSessionId: session,
        link: { harness: 'claude_code', model: params.model, cwd: params.cwd, lookOnly: false },
      });
      return {
        finalText: 'done',
        sessionId: session,
        model: params.model,
        usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
        totalCostUsd: 0,
        numTurns: 1,
        durationMs: 5,
        stopReason: 'end_turn',
        transcript: [],
        turns: [],
      };
    },
  };
  const run = async (seat: SessionSeat, cycle: number, brief: string) => {
    const at = { ...seat, cycle };
    const resume = roundSessionModeOf(frozen, seat.activityType) === 'resume';
    const result = await driver.drive(
      inner,
      {
        seat: at,
        agentId: `agent-${seat.activityType}`,
        harness: 'claude_code',
        activityRecordId: `${seat.activityType}-${String(cycle)}`,
        ...(resume && {
          rounds: { earlier: earlierRoundsOf(at), accepted: () => Promise.resolve(true) },
        }),
      },
      { prompt: brief, cwd: '/wt', model: 'claude-opus-5-5', authMode: 'none' },
    );
    const params = calls.at(-1);
    if (params === undefined) throw new Error('the runner never ran');
    return { session: result.sessionId, resumed: params.resume, prompt: params.prompt };
  };
  return { run, anchors };
}

const frozenFor = (doer: string, reviewer: string): Record<string, string> => ({
  'review-and-ship.sessions.developer.doer': doer,
  'review-and-ship.sessions.developer.reviewer': reviewer,
});

beforeAll(async () => {
  resetStructuredContracts();
  registerActivityContracts();
  whole = await contractForRun('developer@1', 'cr', none, { findingProtocol: 2 });
  revise = await contractForRun('developer@1', 'cr', none, { revise: true, findingProtocol: 2 });
  review = await contractForRun('code_review@1', 'cr', none, { findingProtocol: 2 });
});

describe('the whole exchange, as it runs now', () => {
  it('is written in the shapes each role submits', () => {
    expect(whole.schema.safeParse(DEVELOPER_1).success).toBe(true);
    expect(revise.advertisedSchema?.safeParse(DEVELOPER_2).success).toBe(true);
    expect(revise.advertisedSchema?.safeParse(DEVELOPER_2_AFTER_SELF_REVIEW).success).toBe(true);
    expect(review.schema.safeParse(REVIEWER_ROUND_1).success).toBe(true);
    expect(review.schema.safeParse(REVIEWER_ROUND_2).success).toBe(true);
  });

  it('the developer answers the finding once; Rogo reads the shared fix from the tree', () => {
    expect(codesOf(DEVELOPER_2)).toEqual([]);
    expect(shownToReviewer(DEVELOPER_2)).toEqual([EXCHANGE_FILES.scroll, EXCHANGE_FILES.change]);
  });

  it('asks one self-review after each accepted report, and never a ready turn', () => {
    expect(turnsAfter(whole, DEVELOPER_1, { plannedStepIds: [] })).toStrictEqual([
      SELF_REVIEW_CHECK_ID,
    ]);
    const ctx = reviseCtx();
    expect(turnsAfter(revise, merged(DEVELOPER_2, ctx), ctx)).toStrictEqual([SELF_REVIEW_CHECK_ID]);
  });

  it('the self-review’s fix is never handed over unreported: the report is sent again and bound to the tree', () => {
    const accepted = merged(DEVELOPER_2);
    const bound = withWorkBinding(
      emptyValidationRecord(null),
      { digest: payloadDigest(accepted), tree: 'tree-2' },
      '2026-12-23T00:00:00.000Z',
    );
    expect(workChangedSinceAccepted(bound, accepted, 'tree-2')).toBe(false);
    expect(workChangedSinceAccepted(bound, accepted, 'tree-3')).toBe(true);
    expect(codesOf(DEVELOPER_2_AFTER_SELF_REVIEW)).toEqual([]);
    const again = merged(DEVELOPER_2_AFTER_SELF_REVIEW);
    const rebound = withWorkBinding(
      bound,
      { digest: payloadDigest(again), tree: 'tree-3' },
      '2026-12-23T00:05:00.000Z',
    );
    expect(workChangedSinceAccepted(rebound, again, 'tree-3')).toBe(false);
  });
});

describe('the same safety outcomes as at phase 0', () => {
  it('refuses a stale base', () => {
    const result = mergeRevise(revise, reviseCtx(), {
      ...DEVELOPER_2,
      base: { recordId: EXCHANGE_BASE_RECORD, digest: 'stale' },
    });
    expect(result).toMatchObject({ kind: 'refused', code: REVISE_STALE_BASE });
  });

  it('refuses a revision that leaves a finding unanswered', () => {
    expect(codesOf({ ...DEVELOPER_2, responses: [] })).toContain('invalid_finding_response');
  });

  it('refuses a finding called fixed when the tree did not change', () => {
    expect(codesOf(DEVELOPER_2, reviseCtx([]))).toContain('invalid_finding_response');
  });

  it('shows the reviewer an unrelated change the developer never mentions', () => {
    const ctx = reviseCtx([...SHARED_FIX, { path: EXCHANGE_FILES.unrelated, status: 'modified' }]);
    expect(codesOf(DEVELOPER_2, ctx)).toEqual([]);
    expect(shownToReviewer(DEVELOPER_2, ctx)).toContain(EXCHANGE_FILES.unrelated);
  });

  it('accepts a dispute that changes nothing', () => {
    const dispute = {
      base: DEVELOPER_2.base,
      responses: [
        { id: EXCHANGE_FINDING.id, status: 'disputed', proof: 'The request covers Clear only.' },
      ],
    };
    expect(codesOf(dispute, reviseCtx([]))).toEqual([]);
  });

  it('refuses an approval that carries a blocking finding', () => {
    expect(review.schema.safeParse({ ...REVIEWER_ROUND_1, verdict: 'approve' }).success).toBe(
      false,
    );
  });
});

describe('fresh and resumed roles', () => {
  it.each([
    ['fresh', 'fresh'],
    ['fresh', 'resume'],
    ['resume', 'fresh'],
    ['resume', 'resume'],
  ] as const)('doer %s, reviewer %s: the same briefs, each role on its own session', async (doer, reviewer) => {
    const s = sessions(frozenFor(doer, reviewer));
    const developer1 = await s.run(DEVELOPER_SEAT, 1, 'developer brief, round 1');
    const reviewer1 = await s.run(REVIEWER_SEAT, 1, 'reviewer brief, round 1');
    const developer2 = await s.run(DEVELOPER_SEAT, 2, 'developer brief, round 2');
    const reviewer2 = await s.run(REVIEWER_SEAT, 2, 'reviewer brief, round 2');

    expect([developer1.resumed, reviewer1.resumed]).toEqual([undefined, undefined]);
    expect(developer2.resumed).toBe(doer === 'resume' ? developer1.session : undefined);
    expect(reviewer2.resumed).toBe(reviewer === 'resume' ? reviewer1.session : undefined);
    expect(new Set([developer1.session, reviewer1.session]).size).toBe(2);

    expect(developer2.prompt.endsWith('developer brief, round 2')).toBe(true);
    expect(reviewer2.prompt.endsWith('reviewer brief, round 2')).toBe(true);
    expect(developer2.prompt === 'developer brief, round 2').toBe(doer === 'fresh');

    expect(codesOf(DEVELOPER_2)).toEqual([]);
    expect(codesOf({ ...DEVELOPER_2, responses: [] })).toContain('invalid_finding_response');
  });

  it('a check-only round re-runs the developer alone and leaves the reviewer’s session where it was', async () => {
    const s = sessions(frozenFor('resume', 'resume'));
    await s.run(DEVELOPER_SEAT, 1, 'developer brief, round 1');
    const reviewer1 = await s.run(REVIEWER_SEAT, 1, 'reviewer brief, round 1');
    const developer2 = await s.run(DEVELOPER_SEAT, 2, 'developer brief, round 2');
    expect(await s.anchors.get(seatSessionKey({ ...REVIEWER_SEAT, cycle: 2 }))).toBeNull();
    const reviewer3 = await s.run(REVIEWER_SEAT, 3, 'reviewer brief, round 3');
    expect(reviewer3.resumed).toBe(reviewer1.session);
    expect(reviewer3.resumed).not.toBe(developer2.session);
  });

  it('a failed check is one entry the developer fixes with no finding to answer', () => {
    const check = verifierFailedEntry({
      validator: 'local_verification',
      recordId: 'record-check-1',
      outputData: { comments: `${EXCHANGE_FILES.spec}: expected scrollTop 0, received 240` },
    });
    const ctx = reviseCtx([{ path: EXCHANGE_FILES.change, status: 'modified' }], [check]);
    const fix = {
      base: DEVELOPER_2.base,
      responses: [],
      summary: ['The early return now resets the list too.'],
    };
    expect(revise.advertisedSchema?.safeParse(fix).success).toBe(true);
    expect(codesOf(fix, ctx)).toEqual([]);
  });
});

describe('what each role writes, against phase 0', () => {
  it('counts the exchange with the phase 0 method', () => {
    const now = {
      developer: burdenOf(EXCHANGE_NOW, 'developer'),
      reviewer: burdenOf(EXCHANGE_NOW, 'reviewer'),
    };
    expect(now).toMatchInlineSnapshot(`
      {
        "developer": {
          "fields": 22,
          "handoffs": 3,
          "repeated": 5,
        },
        "reviewer": {
          "fields": 38,
          "handoffs": 2,
          "repeated": 3,
        },
      }
    `);
    for (const [counted, before] of [
      [now.developer, PHASE_0.developer],
      [now.reviewer, PHASE_0.reviewer],
    ] as const) {
      expect(counted.fields).toBeLessThanOrEqual(before.fields);
      expect(counted.repeated).toBeLessThanOrEqual(before.repeated);
      expect(counted.handoffs).toBeLessThanOrEqual(before.handoffs);
    }
  });
});
