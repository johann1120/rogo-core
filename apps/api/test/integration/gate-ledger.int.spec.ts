// The gate comment ledger, shadow (_plans/jev/jev-pilots-implementation.md 5.2, 5.3, 5.5), on the
// harness's fakes with a fake decision model wired in and the production adapters around them: a
// seeded change request's design gate in a temp worktree, read through `GitGateTrails` over the
// harness's change request service. Four parallel reviewers of round 2 share one row per item and
// their builds are the builds a box without a route returns, while the model hangs; then the
// decisions consumer — as the api wires it, with the park triage beside the ledger — labels the
// rows from the gate's verdict, whichever way the reviewers delivered.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configureDecide } from '../../src/change-requests/core/decide/decide.js';
import { GateLedgerOutcomes } from '../../src/change-requests/core/decide/gate-ledger/outcomes.js';
import { ParkOutcomes } from '../../src/change-requests/core/decide/park-triage/outcomes.js';
import { ParkTriage } from '../../src/change-requests/core/decide/park-triage/ParkTriage.js';
import {
  FakeDecisionModel,
  type ScriptedDecision,
} from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import { registerDecisionModel } from '../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import {
  registerGateTrails,
  resetGateTrails,
} from '../../src/change-requests/core/decide/ports/GateTrails.port.js';
import { crDocsDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import type {
  WorkflowEvent,
  WorkflowEventType,
} from '../../src/change-requests/core/domain/workflow.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { CrHistoryInput } from '../../src/change-requests/core/ports/CrHistoryBuilder.port.js';
import { GitGateTrails } from '../../src/change-requests/infrastructure/agents/execution/GitGateTrails.js';
import { GateHistoryBuilder } from '../../src/change-requests/infrastructure/agents/execution/gate-history-builder.js';
import { DecisionsConsumer } from '../../src/change-requests/infrastructure/events/DecisionsConsumer.js';
import { registerModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import { NullDecisionModel } from '../../src/models/infrastructure/providers/NullDecisionModel.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import {
  DESIGN_GATE,
  DESIGN_OPENING,
  type DeliveryMode,
  design,
  designReview,
  file,
  must,
  resultJson,
  stubGit,
  type TrailFile,
  writeTrail,
} from '../_helpers/gate-trail.js';

import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});
const logger = pino({ level: 'silent' });
const LENSES = [
  'design_review_l2',
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
];

const C1 = {
  id: 'c1',
  sectionId: 'design#approach',
  comment: ['The retry has no bound.', 'Name the bound and where it is enforced.'],
  kind: 'must_fix' as const,
};
const S1 = {
  id: 's1',
  sectionId: 'design#interfaces',
  comment: ['Name who may call the retry endpoint.'],
  kind: 'must_fix' as const,
};

const ROUND_1: TrailFile[] = [
  file(
    DESIGN_OPENING,
    1,
    'result.json',
    resultJson(design(['Retry with backoff.'], 'Sender')),
    100,
  ),
  file(
    `${DESIGN_GATE}--design_review_l2`,
    1,
    'result.json',
    resultJson(designReview('revise', [C1])),
    110,
  ),
  file(
    `${DESIGN_GATE}--design_review_security`,
    1,
    'result.json',
    resultJson(designReview('revise', [S1])),
    111,
  ),
  file(
    `${DESIGN_GATE}--design_review_ops`,
    1,
    'result.json',
    resultJson(designReview('approve')),
    112,
  ),
  file(
    `${DESIGN_GATE}--design_review_cost`,
    1,
    'result.json',
    resultJson(designReview('approve')),
    113,
  ),
  file(
    `${DESIGN_GATE}--solution_architect`,
    2,
    'result.json',
    resultJson(design(['At most three.'], 'Sender')),
    120,
  ),
];

function round2(mode: DeliveryMode, l2: Record<string, unknown>): TrailFile[] {
  return LENSES.map((type, i) =>
    file(
      `${DESIGN_GATE}--${type}`,
      2,
      'result.json',
      resultJson(type === 'design_review_l2' ? l2 : designReview('approve'), mode),
      130 + i,
    ),
  );
}

// A reply that waits until the spec opens it.
function held(): { reply: ScriptedDecision; open: () => void } {
  const opened: (() => void)[] = [];
  const gate = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    reply: async (request) => {
      await gate;
      return await new FakeDecisionModel().decide(request);
    },
    open: () => {
      for (const open of opened) open();
    },
  };
}

describe('gate comment ledger (jev Phase 5) on the harness', () => {
  let h: TestHarness;
  let crId: string;
  let steps: string;
  let docs: string;
  let worktree: string;
  let consumer: DecisionsConsumer;

  const rows = () => [...h.decisionLog.rows.values()];
  const outcomeLabels = () =>
    [...h.decisionLog.labels.values()]
      .filter((l) => l.source === 'outcome')
      .map((l) => ({ value: l.value, by: l.labelledBy, question: l.questionId }));

  async function trail(files: readonly TrailFile[]): Promise<void> {
    stubGit({ worktree, steps, commits: await writeTrail(worktree, files, steps, crId) });
  }

  function run(activityType: string): CrHistoryInput {
    return {
      activityType,
      activityRole: 'reviewer',
      crDocsDirRel: docs,
      stepKey: `${DESIGN_GATE}--${activityType}/cycle-2`,
      phaseId: null,
      repositoryId: 'repo-1',
      changeRequestId: crId,
      changeRequestBranch: 'feature/cr',
      worktreePath: worktree,
      stepParameters: { assuranceLevel: 2 },
      reviewComments: [],
    };
  }

  const at = (type: WorkflowEventType, data: Record<string, unknown>): WorkflowEvent => ({
    type,
    correlationId: 'corr-1',
    changeRequestId: crId,
    occurredAt: new Date().toISOString(),
    data,
  });

  // Round 2's four reviewers build at once, as the gate starts them, and the ledger answers.
  async function askedByFourReviewers(): Promise<GateHistoryBuilder> {
    const builder = new GateHistoryBuilder();
    await Promise.all(LENSES.map((type) => builder.build(run(type))));
    await builder.settled();
    return builder;
  }

  beforeEach(async () => {
    h = buildTestApp();
    const seeded = await seedChangeRequest(h, { status: 'design_review' });
    crId = seeded.id;
    const cr = must(await getChangeRequestService().findById(crId));
    docs = crDocsDirRel(cr.crNumber, cr.slug);
    steps = `${docs}/steps`;
    worktree = await mkdtemp(path.join(tmpdir(), 'gate-ledger-int-'));
    const uses = new FakeModelUses([JEV]);
    await uses.set(
      'decide.gate_comment_addressed',
      { entryId: 'e-jev', fallbackEntryIds: [] },
      'test',
    );
    registerModelUses(uses);
    registerGateTrails(new GitGateTrails());
    configureDecide({
      timeoutMs: 1000,
      maxInFlight: 8,
      act: [],
      captureContent: false,
      random: () => 0,
    });
    consumer = new DecisionsConsumer(
      new ParkTriage({ logger, captureContent: false }),
      new ParkOutcomes({ logger }),
      new GateLedgerOutcomes({ logger }),
    );
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      h.app.close(() => {
        resolve();
      });
    });
    resetAllPorts();
    resetGateTrails();
    await rm(worktree, { recursive: true, force: true });
  });

  it("four parallel reviewers share one row per item; their builds are a routeless box's, while the model hangs", async () => {
    await trail(ROUND_1);
    // A box with no route to the model: nothing asked, nothing written.
    registerDecisionModel(new NullDecisionModel());
    const routeless = new GateHistoryBuilder();
    const expected = await Promise.all(LENSES.map((type) => routeless.build(run(type))));
    await routeless.settled();
    expect(rows()).toHaveLength(0);

    const model = new FakeDecisionModel();
    const gate = held();
    model.script('typesafe/jev-1.13.0', gate.reply, gate.reply, gate.reply, gate.reply);
    registerDecisionModel(model);
    const builder = new GateHistoryBuilder();
    const built = await Promise.all(LENSES.map((type) => builder.build(run(type))));
    expect(built).toEqual(expected);
    await expect.poll(() => rows().length).toBe(2);
    expect(rows().every((r) => r.outcome === 'pending')).toBe(true);

    gate.open();
    await builder.settled();
    expect(rows().map((r) => r.outcome)).toEqual(['ok', 'ok']);
    const asked = model.requests.flatMap((r) =>
      Object.keys(r.state).filter((k) => k.startsWith('item_')),
    );
    expect(asked).toHaveLength(2);
    expect(new Set(asked).size).toBe(2);
    expect(rows().every((r) => r.changeRequestId === crId && r.subject.kind === 'ledger')).toBe(
      true,
    );
  });

  it.each([
    'headless',
    'hosted',
    'user_session',
  ] as const)('%s reviewers: the passed round labels every row yes', async (mode) => {
    registerDecisionModel(new FakeDecisionModel());
    await trail(ROUND_1);
    await askedByFourReviewers();
    await trail([...ROUND_1, ...round2(mode, designReview('approve'))]);
    await consumer.consume(
      at('cr.activity.started', { activityType: 'detailed_design', phaseId: null }),
    );
    expect(outcomeLabels()).toEqual([
      { value: true, by: 'outcome:gate-passed', question: 'addressed' },
      { value: true, by: 'outcome:gate-passed', question: 'addressed' },
    ]);
  });

  it.each([
    'headless',
    'hosted',
    'user_session',
  ] as const)('%s reviewers: the rejection that repeats an item labels it no', async (mode) => {
    registerDecisionModel(new FakeDecisionModel());
    await trail(ROUND_1);
    await askedByFourReviewers();
    await trail([...ROUND_1, ...round2(mode, designReview('revise', [{ ...C1, id: 'c4' }]))]);
    await consumer.consume(
      at('cr.gate.cycle.iterated', {
        cycle: 2,
        accumulated: ['[cycle 2][design_review_l2] must_fix design#approach'],
        decisions: ['rejected', 'approved', 'approved', 'approved'],
      }),
    );
    expect(outcomeLabels()).toEqual([
      { value: false, by: 'outcome:item-repeated', question: 'addressed' },
    ]);
    const labelled = [...h.decisionLog.labels.values()][0];
    const row = rows().find((r) => r.id === labelled?.decisionId);
    expect(row?.stateSummary).toContain('The retry has no bound.');
  });
});
