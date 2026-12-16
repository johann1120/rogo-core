// Suite: unit (vitest project `default`, no Docker).
// _plans/activity-data-model.md 3.2, 3.4 (inference half), 3.5: the PRODUCTION ActivityExecutor
// (its Prisma calls on the store stub, as executor-records.characterization.spec.ts runs it)
// places every record it inserts — run, round and seat — and takes the trigger of a seat's first
// attempt in a round from the round's `opened_by`. Every cause lands in the expected step, round
// and seat: first, send-back, redo after a failed record, redo after a successful one, resume,
// answer, carry-on, panel member, gate validator, Temporal retry, the final review's developer
// fix; a call from before Phase 2 is placed by inference (`source = 'inferred'`).

import type { PrismaClient } from '@prisma/client';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecuteActivityInput } from '../../../../src/change-requests/core/domain/inputs.js';
import type {
  RoundOpenedBy,
  RoundPathLevel,
  StepRound,
} from '../../../../src/change-requests/core/domain/run-history.js';
import { getCrStore } from '../../../../src/change-requests/core/ports/CrStore.port.js';
import { getRecordPlacement } from '../../../../src/change-requests/core/ports/RecordPlacement.port.js';
import { getRedoRequests } from '../../../../src/change-requests/core/ports/RedoRequests.port.js';
import type { ActivityExecutor } from '../../../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import { emitStepAttemptStarted } from '../../../../src/change-requests/infrastructure/agents/execution/attempt-facts.js';
import { getLogger } from '../../../../src/logger.js';
import { FakeEventPublisher } from '../../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { InMemoryStore } from '../../../../src/shared/core/ports/__fakes__/store.js';
import {
  type ActivityRecordRow,
  fakeUuid,
} from '../../../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../../../_helpers/change-requests.js';
import { executorOver } from '../../../_helpers/executor-over.js';
import { docRunHistory } from '../../../_helpers/store-runs.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../../integration/_setup.js';
import { storePrisma } from './store-prisma.js';

const STEP = 'default-cr-3';
const TYPE = 'solution_architect';
const VALIDATOR = 'design_review_l2';
const FINAL = 'default-cr-9';

interface Placed {
  runId?: string | null;
  roundId?: string | null;
  seatKind?: string | null;
  seatKey?: string | null;
  // The link on the attempt (one-cr-store 5.1).
  stepKey?: string | null;
  runNumber?: number | null;
  roundNumber?: number | null;
  seat?: string | null;
}

function level(stepKey: string, round: number, gateCycle: number): RoundPathLevel {
  return {
    stepKey,
    phaseNumber: null,
    stepIndex: Number(stepKey.split('-').at(-1)),
    kind: 'gate_cycle',
    round,
    gateCycle,
    phaseId: null,
  };
}

// What the workflow tells a call (Phase 2.2): run 1, the step's round, why it opened.
function told(
  round: number,
  cycle: number,
  openedBy: RoundOpenedBy,
  redoRequestId?: string,
  stepKey = STEP,
): Partial<ExecuteActivityInput> {
  return {
    cycle,
    run: 1,
    placement: [level(stepKey, round, cycle)],
    openedBy,
    ...(redoRequestId !== undefined && { redoRequestId }),
  };
}

// The run history the harness's CR store documents hold (one-cr-store 6.1).
let placementMemory: InMemoryStore | undefined;
function placementStore() {
  if (placementMemory === undefined) throw new Error('no harness');
  return docRunHistory(placementMemory);
}

function roundOf(record: Placed | undefined): StepRound {
  const round = placementStore().rounds.find((r) => r.id === record?.roundId);
  if (round === undefined) throw new Error('record has no round');
  return round;
}

function stepKeyOf(record: Placed | undefined): string | undefined {
  const round = roundOf(record);
  return placementStore().steps.find((s) => s.id === round.runStepId)?.stepKey;
}

describe('activity-data-model 3.2–3.5: the executor places every record', () => {
  let harness: TestHarness;
  let prisma: PrismaClient;
  let executor: ActivityExecutor;
  let crId: string;
  let correlationId: string;

  const run = (input: Partial<ExecuteActivityInput>) =>
    executor.execute({
      correlationId,
      activityType: TYPE,
      changeRequestId: crId,
      stepId: STEP,
      ...input,
    });

  const records = (): (ActivityRecordRow & Placed)[] =>
    [...harness.store.activityRecords.values()].filter((r) => r.changeRequestId === crId);

  const triggers = () =>
    harness.audit
      .ofType('step.attempt_started')
      .map((event) => event.payload as Record<string, unknown>);

  const failed = (record: ActivityRecordRow | undefined) => {
    if (record === undefined) throw new Error('no record');
    harness.store.activityRecords.set(record.id, {
      ...record,
      status: 'failed',
      errorMessage: 'boom',
    });
  };

  const appliedRedo = async () => {
    const request = await getRedoRequests().create({
      changeRequestId: crId,
      stepIndex: 3,
      phaseId: null,
      stepKey: `${STEP}--`,
      label: 'Redo',
      instructions: null,
      updateBase: false,
      replaces: null,
      requestedBy: 'tester',
    });
    // Applied a moment after the rounds before it opened (the store's clock is milliseconds).
    await getRedoRequests().stamp(request.id, {
      appliedAt: new Date(Date.now() + 5),
      outcome: 'applied',
    });
    return request;
  };

  beforeEach(async () => {
    harness = buildTestApp();
    placementMemory = harness.store;
    prisma = storePrisma(harness.store);
    executor = executorOver(new FakeEventPublisher(harness.store), prisma);
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Place records', requirements: '# Place\n' },
      'tester',
    );
    crId = cr.id;
    correlationId = `corr_${fakeUuid()}`;
    await getRecordPlacement().openRun({
      changeRequestId: crId,
      cause: { kind: 'start' },
      startedBy: 'tester',
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('first: run 1, round 1 of the workflow step, the single seat, source workflow; trigger first', async () => {
    await run(told(1, 1, 'first'));

    const [record] = records();
    const round = roundOf(record);
    expect(record?.runId).toBe(placementStore().runs[0]?.id);
    expect([stepKeyOf(record), round.number, round.openedBy, round.source]).toEqual([
      STEP,
      1,
      'first',
      'workflow',
    ]);
    expect([record?.seatKind, record?.seatKey]).toEqual(['single', 'main']);
    // The link written with the placement, by the CR store (one-cr-store 5.1).
    expect([record?.stepKey, record?.runNumber, record?.roundNumber, record?.seat]).toEqual([
      STEP,
      1,
      1,
      'single:main',
    ]);
    // The step key readers use until Phase 5 is unchanged.
    expect(record?.inputData?.['stepKey']).toBe(`${STEP}--${TYPE}/cycle-1`);
    expect(triggers()[0]).toMatchObject({ trigger: 'first', attemptOfStep: 1 });
  });

  it('send-back: round 2 of the same step, its gate cycle kept; trigger send_back', async () => {
    await run(told(1, 1, 'first'));
    await run(told(2, 2, 'send_back'));

    const [first, second] = records();
    expect(roundOf(second)).toMatchObject({ number: 2, openedBy: 'send_back', gateCycle: 2 });
    expect([second?.stepKey, second?.roundNumber]).toEqual([STEP, 2]);
    expect(stepKeyOf(second)).toBe(stepKeyOf(first));
    expect(triggers()[1]).toMatchObject({ trigger: 'send_back', attemptOfStep: 1 });
  });

  it('redo after a FAILED record: the redo’s round, trigger redo with its number — not resume', async () => {
    await run(told(1, 1, 'first'));
    failed(records()[0]);
    const redo = await appliedRedo();
    await run(told(2, 1, 'redo', redo.id));

    const [, redone] = records();
    expect(roundOf(redone)).toMatchObject({ number: 2, openedBy: 'redo', redoRequestId: redo.id });
    expect(triggers()[1]).toMatchObject({ trigger: 'redo', redoNumber: redo.number });
    expect(triggers()[1]).not.toHaveProperty('previousRecordId');
  });

  it('redo after a SUCCESSFUL record: the redo’s round, trigger redo', async () => {
    await run(told(1, 1, 'first'));
    const redo = await appliedRedo();
    await run(told(2, 1, 'redo', redo.id));

    expect(roundOf(records()[1])).toMatchObject({ number: 2, openedBy: 'redo' });
    expect(triggers()[1]).toMatchObject({ trigger: 'redo', redoNumber: redo.number });
  });

  it('resume: a new record in the same round, trigger resume, attempt 2 of the round', async () => {
    await run(told(1, 1, 'first'));
    const [first] = records();
    failed(first);
    await run(told(1, 1, 'first'));

    const [, resumed] = records();
    expect(resumed?.id).not.toBe(first?.id);
    expect(resumed?.roundId).toBe(first?.roundId);
    expect(triggers()[1]).toMatchObject({
      trigger: 'resume',
      attemptOfStep: 2,
      previousRecordId: first?.id,
    });
  });

  it('answer and carry-on: a later attempt in the round, its trigger from the attempt', async () => {
    await run(told(1, 1, 'first'));
    const [first] = records();
    const round = { roundId: roundOf(first).id, seat: { kind: 'single', key: 'main' } } as const;
    const args = {
      changeRequestId: crId,
      activityRecordId: 'later-attempt',
      activityType: TYPE,
      phaseId: null,
      stepId: `${STEP}--${TYPE}`,
      stepKey: `${STEP}--${TYPE}/cycle-1`,
      cycle: 1,
      temporalAttempt: 1,
      priorCommentCount: 0,
    };
    const answered = await emitStepAttemptStarted(getCrStore().attempts, {
      ...args,
      answerTo: 'ask-1',
      round: { ...round, told: { openedBy: 'first', redoRequestId: null } },
    });
    const carried = await emitStepAttemptStarted(getCrStore().attempts, {
      ...args,
      carriedOn: true,
      round: { ...round, told: { openedBy: 'first', redoRequestId: null } },
    });
    expect(answered).toMatchObject({ trigger: 'answer', attemptOfStep: 2 });
    expect(carried).toMatchObject({ trigger: 'carry_on', attemptOfStep: 2 });
  });

  it('D4: when the round cannot be read, the opening the workflow told stands in', async () => {
    const unreadable = { find: () => Promise.reject(new Error('db down')) };
    const trigger = await emitStepAttemptStarted(unreadable, {
      changeRequestId: crId,
      activityRecordId: 'rec',
      activityType: TYPE,
      phaseId: null,
      stepId: `${STEP}--${TYPE}`,
      stepKey: `${STEP}--${TYPE}/cycle-2`,
      cycle: 2,
      temporalAttempt: 1,
      priorCommentCount: 0,
      round: {
        roundId: 'round',
        seat: { kind: 'single', key: 'main' },
        told: { openedBy: 'send_back', redoRequestId: null },
      },
    });
    expect(trigger).toMatchObject({ trigger: 'send_back' });
  });

  it('panel members: one round, each its own seat', async () => {
    for (const key of ['m1', 'm2']) {
      await run({
        ...told(1, 1, 'first'),
        panel: { role: 'member', key, agentId: TEST_IDS.nullAgentId },
      });
    }
    const [m1, m2] = records();
    expect(m1?.roundId).toBe(m2?.roundId);
    expect(records().map((r) => [r.seatKind, r.seatKey])).toEqual([
      ['panel_member', 'm1'],
      ['panel_member', 'm2'],
    ]);
    expect(placementStore().rounds).toHaveLength(1);
    expect(triggers().map((t) => t['trigger'])).toEqual(['first', 'first']);
  });

  it('gate validator: the producer’s round, its own activity type, trigger the round’s', async () => {
    await run(told(2, 2, 'send_back'));
    await run({ ...told(2, 2, 'send_back'), activityType: VALIDATOR });

    const [producer, validator] = records();
    expect(validator?.activityType).toBe(VALIDATOR);
    expect(validator?.roundId).toBe(producer?.roundId);
    expect([validator?.seatKind, validator?.seatKey]).toEqual(['single', 'main']);
    expect(triggers()[1]).toMatchObject({ trigger: 'send_back', attemptOfStep: 1 });
  });

  it('Temporal retry: the same record keeps its placement; nothing is placed again', async () => {
    const recordId = fakeUuid();
    await run({ ...told(1, 1, 'first'), recordId, attempt: 1 });
    const before = records()[0]?.roundId;
    // Even a retry told another round keeps the record where it was.
    await run({ ...told(2, 2, 'send_back'), recordId, attempt: 2 });

    expect(records()).toHaveLength(1);
    expect(records()[0]?.roundId).toBe(before);
    expect(records()[0]?.attemptNumber).toBe(2);
    expect(placementStore().rounds).toHaveLength(1);
  });

  it("the final review's developer fix: the final review's step and round, not a phase's", async () => {
    await run({
      ...told(1, 1, 'first', undefined, FINAL),
      stepId: FINAL,
      activityType: 'cr_reviewer',
    });
    // The developer as the final review's producer: its run may fail in this stub; it is placed
    // in its insert all the same.
    await run({
      ...told(2, 2, 'send_back', undefined, FINAL),
      stepId: FINAL,
      activityType: 'developer',
    }).catch(() => null);

    const reviewer = records().find((r) => r.activityType === 'cr_reviewer');
    const developer = records().find((r) => r.activityType === 'developer');
    expect(stepKeyOf(developer)).toBe(FINAL);
    expect(stepKeyOf(developer)).toBe(stepKeyOf(reviewer));
    expect(roundOf(developer)).toMatchObject({ number: 2, openedBy: 'send_back' });
    const step = placementStore().steps.find((s) => s.id === roundOf(developer).runStepId);
    expect(step?.parentRoundId).toBeNull();
  });

  describe('a call from before Phase 2 (no run, no placement): placed by inference', () => {
    it('lands in the current run, source inferred; a send-back and a redo open the next rounds', async () => {
      await run({ cycle: 1 });
      await run({ cycle: 1 });
      await run({ cycle: 2 });
      const redo = await appliedRedo();
      await run({ cycle: 1 });

      const rounds = records().map((r) => roundOf(r));
      expect(rounds.map((r) => [r.number, r.openedBy, r.source])).toEqual([
        [1, 'first', 'inferred'],
        [1, 'first', 'inferred'],
        [2, 'send_back', 'inferred'],
        [3, 'redo', 'inferred'],
      ]);
      expect(rounds[3]?.redoRequestId).toBe(redo.id);
      expect(records().every((r) => stepKeyOf(r) === STEP)).toBe(true);
      expect(records().every((r) => r.runId === placementStore().runs[0]?.id)).toBe(true);
      // Trigger of each round's first attempt is its opening; the second record of round 1 resumes.
      expect(triggers().map((t) => t['trigger'])).toEqual(['first', 'resume', 'send_back', 'redo']);
    });

    it('a change request with no run: the record is inserted unplaced and the activity runs', async () => {
      const other = await createCrWithBranch(
        { repositoryId: TEST_IDS.repositoryId, title: 'No run', requirements: '# None\n' },
        'tester',
      );
      const result = await executor.execute({
        correlationId,
        activityType: TYPE,
        changeRequestId: other.id,
        stepId: STEP,
        cycle: 1,
      });
      const row = [...harness.store.activityRecords.values()].find(
        (r) => r.changeRequestId === other.id,
      ) as (ActivityRecordRow & Placed) | undefined;
      expect(result.result.status).toBe('success');
      expect(row?.roundId ?? null).toBeNull();
    });
  });
});

// The intake is the one record outside runs and rounds (plan 3.6): never placed, and no
// placement warning, whether or not its change request has a run.
describe('activity-data-model 3.2: the intake is never placed', () => {
  const base = getLogger() as unknown as Record<symbol, unknown>;
  let original: unknown;
  let lines: Record<string, unknown>[];
  let harness: TestHarness;
  let executor: ActivityExecutor;

  beforeEach(() => {
    harness = buildTestApp();
    placementMemory = harness.store;
    executor = executorOver(new FakeEventPublisher(harness.store), storePrisma(harness.store));
    lines = [];
    original = base[pino.symbols.streamSym];
    base[pino.symbols.streamSym] = {
      write: (chunk: string) => {
        lines.push(JSON.parse(chunk) as Record<string, unknown>);
      },
    };
  });
  afterEach(() => {
    base[pino.symbols.streamSym] = original;
    vi.restoreAllMocks();
    resetAllPorts();
  });

  const intakeOn = async (withRun: boolean) => {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Intake', requirements: '# Intake\n' },
      'tester',
    );
    if (withRun) {
      await getRecordPlacement().openRun({
        changeRequestId: cr.id,
        cause: { kind: 'start' },
        startedBy: 'tester',
      });
    }
    const place = vi.spyOn(getRecordPlacement(), 'place');
    // The intake's own run may not finish in this stub; its record is inserted before it runs.
    await executor
      .execute({
        correlationId: `corr_${fakeUuid()}`,
        activityType: 'request_intake',
        changeRequestId: cr.id,
        stepId: 'intake',
        cycle: 1,
      })
      .catch(() => null);
    const row = [...harness.store.activityRecords.values()].find(
      (r) => r.changeRequestId === cr.id,
    ) as (ActivityRecordRow & Placed) | undefined;
    return { row, place };
  };

  it.each([
    ['a draft with no run', false],
    ['a change request with a run', true],
  ] as const)('on %s: no run, round or seat, no placement warning', async (_name, withRun) => {
    const { row, place } = await intakeOn(withRun);
    expect(row?.activityType).toBe('request_intake');
    expect([row?.runId, row?.roundId, row?.seatKind, row?.seatKey].map((v) => v ?? null)).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(place).not.toHaveBeenCalled();
    expect(placementStore().rounds).toHaveLength(0);
    expect(lines.filter((line) => String(line['msg']).startsWith('executor.placement.'))).toEqual(
      [],
    );
  });
});
