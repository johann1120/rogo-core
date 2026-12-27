import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WorkerInterruptedError } from '../../src/change-requests/core/domain/cancellation.js';
import {
  registerRunInterventions,
  resetRunInterventions,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';
import {
  registerStepIns,
  resetStepIns,
} from '../../src/change-requests/core/ports/StepIns.port.js';
import { isReviewRevision } from '../../src/change-requests/core/structured-contract/review-revision.js';
import {
  CODE_REVIEW,
  type CodeReviewScript,
  callTool,
  DeveloperFlowWorld,
  PHASE,
  REVIEW_STEP,
  SUBMIT_CODE_REVIEW,
} from '../_helpers/developer-flow-world.js';
import { TestRunInterventions } from '../_helpers/store-interventions.js';
import { TestStepIns } from '../_helpers/store-records.js';

const HALF = 'export const half = true;\n';
const DONE = 'export const fixed = true;\n';

let world: DeveloperFlowWorld;
let v0: string;

beforeEach(async () => {
  world = await DeveloperFlowWorld.open();
  v0 = await world.developed();
});

afterEach(() => {
  resetStepIns();
  resetRunInterventions();
  world.close();
});

const finish: CodeReviewScript = async (run) => {
  await world.edit(DONE);
  await callTool(run, SUBMIT_CODE_REVIEW, { revision: { summary: ['Fixed.'] } });
  return {};
};

const approves: CodeReviewScript = async (run) => {
  await callTool(run, SUBMIT_CODE_REVIEW, { approval: { summary: ['The work is sound.'] } });
  return {};
};

async function shutDownHalfWay(): Promise<void> {
  const shutdown = new AbortController();
  world.scripts.push(async () => {
    await world.edit(HALF);
    shutdown.abort(new WorkerInterruptedError());
    throw new WorkerInterruptedError();
  });
  await expect(
    world.execute(world.review(1, v0), { signal: shutdown.signal }),
  ).rejects.toBeInstanceOf(WorkerInterruptedError);
  expect(await world.fixedFile()).toBe(HALF);
}

async function finishes(input = world.review(1, v0)) {
  world.scripts.push(finish);
  const ran = await world.execute(input);
  expect(ran.result.status, ran.result.errorMessage).toBe('success');
  expect(isReviewRevision(ran.result.outputData)).toBe(true);
  expect(await world.fixedFile()).toBe(DONE);
  const last = world.calls.at(-1);
  if (last === undefined) throw new Error('the reviewer ran');
  return last;
}

describe('a fixing session that stops half way, through the executor', () => {
  it('a worker shutdown keeps its edits, and the resumed session goes on from them', async () => {
    await shutDownHalfWay();

    const resumed = await finishes();

    expect(resumed.params.resume).toBe('session-1');
    expect(resumed.fixedAtStart).toBe(HALF);
  });

  it('a hard death keeps its edits, and the resumed session goes on from them', async () => {
    await shutDownHalfWay();
    for (const row of world.sessions.rows.values()) row.endReason = null;

    const resumed = await finishes();

    expect(resumed.params.resume).toBe('session-1');
    expect(resumed.fixedAtStart).toBe(HALF);
  });

  it('a session the harness no longer has starts fresh, on the delivered tree', async () => {
    await shutDownHalfWay();
    world.runner.forget('session-1');

    const fresh = await finishes();

    expect(fresh.params.resume).toBeUndefined();
    expect(fresh.fixedAtStart).toBeNull();
  });

  it('a fresh executor with no session to resume puts the delivered tree back before it reads anything', async () => {
    await shutDownHalfWay();
    world.sessions.rows.clear();
    world.executor = world.freshExecutor();

    const fresh = await finishes();

    expect(fresh.params.resume).toBeUndefined();
    expect(fresh.fixedAtStart).toBeNull();
    expect(fresh.params.prompt).not.toContain('half = true');
  });

  it('a branch that moved under the review is refused, and nothing is put back', async () => {
    await shutDownHalfWay();
    world.moveBranch();
    const ran = await world
      .execute(world.review(1, v0))
      .then(({ result }) => result.errorMessage, String);

    expect(ran).toContain('The branch moved from');
    expect(world.calls).toHaveLength(1);
    expect(await world.fixedFile()).toBe(HALF);
  });

  it('a resumed session that approves over its own edits is refused, and the delivered tree is put back', async () => {
    await shutDownHalfWay();
    world.scripts.push(approves);
    const ran = await world.execute(world.review(1, v0));

    expect(world.calls.at(-1)?.params.resume).toBe('session-1');
    expect(ran.result.status).not.toBe('success');
    expect(await world.fixedFile()).toBeNull();
  });

  it('a resumed session that takes its edits back can approve the delivered tree', async () => {
    await shutDownHalfWay();
    world.scripts.push((...run) => {
      world.takeBack();
      return approves(...run);
    });
    const ran = await world.execute(world.review(1, v0));

    expect(world.calls.at(-1)?.params.resume).toBe('session-1');
    expect(ran.result.status, ran.result.errorMessage).toBe('success');
    expect(isReviewRevision(ran.result.outputData)).toBe(false);
    expect(await world.fixedFile()).toBeNull();
  });

  it('a person steps in and carries it on: the edits stay for the resumed session', async () => {
    const stepIns = new TestStepIns();
    const interventions = new TestRunInterventions();
    registerStepIns(stepIns);
    registerRunInterventions(interventions);
    const slot = `phase-1--${REVIEW_STEP}--${CODE_REVIEW}/cycle-1`;
    const steer = await stepIns.create({
      changeRequestId: world.crId,
      activityRecordId: v0,
      stepKey: slot,
      phaseId: PHASE,
      mode: 'steer',
      requestedBy: 'ann',
      conversationId: null,
      outcome: 'pending',
    });
    await interventions.request(world.crId, slot, { stepInId: steer.id, by: 'ann', at: 'now' });
    world.scripts.push(async (_run, _params, context) => {
      expect(context.stepKey).toBe(slot);
      await world.edit(HALF);
      return { stopReason: 'stepped_in' };
    });

    const stopped = await world.execute(world.review(1, v0));

    expect(stopped.result.steppedIn, stopped.result.errorMessage).toMatchObject({ by: 'ann' });
    expect(await world.fixedFile()).toBe(HALF);
    await stepIns.transition(steer.id, ['stopped'], 'carried_on', {
      carryOnMessage: 'Finish it.',
      carriedOnBy: 'Ann',
      carriedOnAt: new Date('2026-01-02T00:00:00.000Z'),
    });

    const resumed = await finishes();

    expect(resumed.params.resume).toBe('session-1');
    expect(resumed.fixedAtStart).toBe(HALF);
  });

  it('a question to the person keeps the edits, and the answer resumes the session on them', async () => {
    const asks = world.enableAsking();
    let askId = '';
    world.scripts.push(async (run) => {
      await world.edit(HALF);
      const asked = await callTool(run, 'ask_person', {
        items: [
          {
            kind: 'question',
            id: 'q1',
            question: 'Which formatter?',
            why: 'The code uses two.',
            affects: ['src/change.ts'],
            context: 'The design names none.',
            options: [
              { id: 'a', label: 'Shared', detail: '', recommended: true, reason: 'One format' },
              { id: 'b', label: 'Own', detail: '' },
            ],
          },
        ],
      });
      askId = String(asked['askId']);
      return {};
    });

    const waiting = await world.execute(world.review(1, v0));

    expect(waiting.result.status, waiting.result.errorMessage).toBe('waiting');
    expect(await world.fixedFile()).toBe(HALF);
    await asks.storeAnswers(
      askId,
      [{ itemId: 'q1', answer: { optionId: 'a' } }],
      'ann',
      new Date('2026-01-02T00:00:00.000Z'),
    );

    const resumed = await finishes({ ...world.review(1, v0), answerTo: askId });

    expect(resumed.params.resume).toBe('session-1');
    expect(resumed.fixedAtStart).toBe(HALF);
  });
});
