import { ActivityFailure, RetryState, TimeoutFailure } from '@temporalio/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG_AGENT_IDS } from '../../src/agent-execution/core/assignments/global-default-policy.js';
import { SUBSCRIPTION_ASK_PERSON_ACTIVITIES } from '../../src/agent-execution/core/assignments/subscription-chain-policy.js';
import {
  reviewAndDoPrompt,
  reviewAndDoPromptFor,
} from '../../src/change-requests/core/doer-flows/doer-review-and-do/session.js';
import { FlowRefusedError } from '../../src/change-requests/core/doer-flows/shared/refused.js';
import type { ExecuteActivityInput } from '../../src/change-requests/core/domain/inputs.js';
import { isReviewRevision } from '../../src/change-requests/core/structured-contract/review-revision.js';
import type { ExecuteActivityFnResult } from '../../src/change-requests/infrastructure/temporal/activities/index.js';
import type { ActivityRecordRow } from '../../src/shared/core/ports/__fakes__/store.js';
import {
  FLOW,
  FlowWorld,
  flowTurnOf,
  type ModelCall,
  OPUS,
  PERSON,
  PRODUCER,
  type Script,
  SOL,
  SUBMIT_REVIEW,
} from '../_helpers/doer-flow-executor.js';

const L2 = 'detailed_design_review_l2';
const L3 = 'detailed_design_review_l3';
const FAST = CATALOG_AGENT_IDS.gptFast;
const CORRECTED = 'Corrected by the reviewer.';
const ASK_WIRE = 'mcp__rogo_detailed_design_review__ask_person';

type Json = Record<string, unknown>;

let world: FlowWorld;

afterEach(() => {
  world.close();
});

async function call(
  run: Parameters<Script>[0],
  tool: string,
  input: Json,
): Promise<Record<string, unknown>> {
  const answered = await run.invokeTool(tool, input);
  if (answered.outcome !== 'result') throw new Error(`${tool} refused: ${answered.message}`);
  return answered.value as Record<string, unknown>;
}

const approve: Script = async (run) => {
  await call(run, SUBMIT_REVIEW, { approval: {} });
};

function revise(notes: readonly string[] = []): Script {
  return async (run) => {
    for (const text of notes) await call(run, 'review_note', { text });
    await call(run, SUBMIT_REVIEW, {
      revision: { ...world.designPayload(), summary: [CORRECTED] },
    });
  };
}

function reviewTurn(reviewer: string, turn: number): Json {
  return {
    flow: FLOW,
    turn,
    producer: PRODUCER,
    reviewer,
    assignment: turn % 2 === 1 ? reviewer : PRODUCER,
    role: 'review',
  };
}

function publishTurn(reviewer: string, turn: number, revisionId: string): Json {
  return { ...reviewTurn(reviewer, turn), role: 'publish', revisionId };
}

function facts(row: ActivityRecordRow) {
  return {
    activityType: row.activityType,
    agentId: row.agentId,
    status: row.status,
    flowTurn: flowTurnOf(row),
    doerFlow: row.inputData?.['doerFlow'],
  };
}

function publications(): ActivityRecordRow[] {
  return world
    .gateAttempts()
    .filter((row) => row.activityType === PRODUCER && flowTurnOf(row)?.['role'] === 'publish');
}

function accepted(): ActivityRecordRow[] {
  return publications().filter((row) => row.status === 'success' && !row.deliveryError);
}

function reviewedOf(row: ActivityRecordRow | undefined): unknown {
  const reviewed = row?.inputData?.['reviewed'];
  return reviewed !== null && typeof reviewed === 'object'
    ? (reviewed as Json)['recordId']
    : undefined;
}

function summaryOf(row: ActivityRecordRow | undefined): unknown {
  const payload = row?.outputData?.['payload'];
  return payload !== null && typeof payload === 'object' ? (payload as Json)['summary'] : undefined;
}

function sessionsOf(calls: readonly ModelCall[]) {
  return calls.map((model) => ({
    agentId: model.agentId,
    activityType: model.activityType,
    session: model.params.sessionId,
    resume: model.params.resume,
    fork: model.params.forkSession,
    rounds: model.context.rounds,
  }));
}

function publishInput(
  reviewer: string,
  revisionId: string,
  over: Partial<ExecuteActivityInput> = {},
): ExecuteActivityInput {
  const review = world.reviewTurn(1, reviewer === L3 ? 3 : 2);
  if (review.flowTurn === undefined) throw new Error('a flow turn is expected');
  return {
    correlationId: review.correlationId,
    changeRequestId: world.crId,
    activityType: PRODUCER,
    stepId: world.gateStep().id,
    cycle: 2,
    flowTurn: { ...review.flowTurn, role: 'publish', revisionId },
    ...over,
  };
}

function heartbeatTimeout(): ActivityFailure {
  return new ActivityFailure(
    'timeout',
    'executeActivityFn',
    '1',
    RetryState.MAXIMUM_ATTEMPTS_REACHED,
    'worker',
    new TimeoutFailure('timeout', undefined, 'HEARTBEAT'),
  );
}

async function revised(): Promise<ExecuteActivityFnResult> {
  world = await FlowWorld.open();
  world.scripts.push(revise());
  const review = await world.execute(world.reviewTurn(1, 2));
  expect(review.result.status).toBe('success');
  expect(isReviewRevision(review.result.outputData)).toBe(true);
  return review;
}

function refusedPublications() {
  return publications().map((row) => [row.agentId, row.status, row.errorMessage]);
}

function nothingRan(): void {
  expect(world.gateAttempts()).toEqual([]);
  expect(world.modelCalls).toEqual([]);
  expect(world.designerCalls).toHaveLength(1);
  expect(world.store.interactiveTickets.size).toBe(0);
}

async function firstTurn(): Promise<ModelCall> {
  world.scripts.push(approve);
  const result = await world.gate();
  expect(result.status, result.errorMessage).toBe('success');
  const [model] = world.modelCalls;
  if (model === undefined) throw new Error('the reviewer ran');
  return model;
}

function toolsOf(model: ModelCall): string[] {
  return (model.params.sessionTools?.tools ?? []).map((tool) => tool.name);
}

describe('review and fix through the gate, the executor and the assignments', () => {
  it('an unchanged approval is one review record, with no publication and no designer call', async () => {
    world = await FlowWorld.open();
    world.scripts.push(approve);

    const result = await world.gate();

    expect(result.status, result.errorMessage).toBe('success');
    expect(world.gateAttempts().map((row) => facts(row))).toEqual([
      {
        activityType: L2,
        agentId: SOL,
        status: 'success',
        flowTurn: reviewTurn(L2, 1),
        doerFlow: FLOW,
      },
    ]);
    const [review] = world.gateAttempts();
    expect(review?.outputData?.['decision']).toBe('approved');
    expect(isReviewRevision(review?.outputData)).toBe(false);
    expect(reviewedOf(review)).toBe(world.designId);
    expect(publications()).toEqual([]);
    expect(world.dispatched.map((input) => [input.activityType, input.flowTurn?.role])).toEqual([
      [L2, 'review'],
    ]);
    expect(world.modelCalls.map((model) => [model.agentId, model.activityType])).toEqual([
      [SOL, L2],
    ]);
    expect(world.designerCalls).toEqual([
      { agentId: OPUS, recordId: world.designId, panel: undefined },
    ]);
    expect(world.scripts).toEqual([]);
  });

  it('a correction by the reviewer is published as one plain call, then the panel’s consolidator reviews it in a new session', async () => {
    world = await FlowWorld.open();
    const panel = [...world.store.activityAgents.values()].find(
      (row) => row.activityType === PRODUCER && row.assuranceLevel === null,
    );
    expect(panel).toMatchObject({ agentId: OPUS, panelMemberIds: [OPUS, SOL] });
    world.scripts.push(async (run, params) => {
      await call(run, 'review_note', { text: 'Checked the formatter.' });
      await call(run, 'review_note', {
        text: 'Rollout order is left to planning.',
        deferred: true,
      });
      await revise()(run, params);
    }, approve);

    const result = await world.gate();

    expect(result.status, result.errorMessage).toBe('success');
    const [first, publish, second] = world.gateAttempts();
    if (first === undefined || publish === undefined || second === undefined)
      throw new Error('three attempts are expected');
    expect(
      (world.store.crDocuments.get(world.crId)?.view.comments ?? []).map((note) => ({
        on: note.activityRecordId,
        text: note.commentText,
        disposition: note.disposition,
      })),
    ).toEqual([
      { on: first.id, text: 'Checked the formatter.', disposition: undefined },
      {
        on: first.id,
        text: 'Rollout order is left to planning.',
        disposition: { kind: 'deferred', deliveryId: reviewedOf(first) },
      },
    ]);
    expect(reviewedOf(first)).toEqual(expect.any(String));
    expect(world.gateAttempts().map((row) => facts(row))).toEqual([
      {
        activityType: L2,
        agentId: SOL,
        status: 'success',
        flowTurn: reviewTurn(L2, 1),
        doerFlow: FLOW,
      },
      {
        activityType: PRODUCER,
        agentId: SOL,
        status: 'success',
        flowTurn: publishTurn(L2, 1, first.id),
        doerFlow: FLOW,
      },
      {
        activityType: L2,
        agentId: OPUS,
        status: 'success',
        flowTurn: reviewTurn(L2, 2),
        doerFlow: FLOW,
      },
    ]);
    expect(isReviewRevision(first.outputData)).toBe(true);

    expect(world.dispatched.map((input) => [input.activityType, input.flowTurn?.role])).toEqual([
      [L2, 'review'],
      [PRODUCER, 'publish'],
      [L2, 'review'],
    ]);
    expect(world.dispatched.map((input) => input.panel)).toEqual([undefined, undefined, undefined]);
    expect(world.gateAttempts().map((row) => row.inputData?.['panel'])).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(world.panelResolutions.flat()).not.toContain(PRODUCER);
    expect(world.memberRuns).toEqual([]);
    expect(world.designerCalls).toEqual([
      { agentId: OPUS, recordId: world.designId, panel: undefined },
    ]);
    expect(world.modelCalls.map((model) => model.recordId)).toEqual([first.id, second.id]);

    expect(sessionsOf(world.modelCalls)).toEqual([
      {
        agentId: SOL,
        activityType: L2,
        session: 'session-1',
        resume: undefined,
        fork: undefined,
        rounds: undefined,
      },
      {
        agentId: OPUS,
        activityType: L2,
        session: 'session-2',
        resume: undefined,
        fork: undefined,
        rounds: undefined,
      },
    ]);
    expect(world.modelCalls[1]?.context.seat).not.toEqual(world.modelCalls[0]?.context.seat);
    expect(world.modelCalls[1]?.context.continuation).toBeUndefined();

    expect(accepted().map((row) => row.id)).toEqual([publish.id]);
    expect(
      world
        .attempts()
        .filter((row) => row.activityType === PRODUCER && row.status === 'success')
        .map((row) => row.id),
    ).toEqual([world.designId, publish.id]);
    expect(publish.outputData).toMatchObject({
      shape: 'structured',
      contractId: 'detailed_design@1',
    });
    expect(isReviewRevision(publish.outputData)).toBe(false);
    expect(summaryOf(publish)).toEqual([CORRECTED]);
    expect(reviewedOf(first)).toBe(world.designId);
    expect(reviewedOf(second)).toBe(publish.id);
    expect(world.modelCalls[1]?.context.reviewed).toEqual({
      level: PRODUCER,
      recordId: publish.id,
    });
    expect(JSON.stringify(world.modelCalls[1]?.context.priorOutputs)).toContain(CORRECTED);
    expect(second.outputData?.['decision']).toBe('approved');
  });

  it('a person as the designer at assurance level 3 never takes a turn: the every-level designer reviews the revision', async () => {
    const awaitVerdict = vi.fn(() => Promise.reject(new Error('unexpected human wait')));
    world = await FlowWorld.open({
      level: 3,
      before: (seeded) => {
        seeded.assign(PRODUCER, OPUS, []);
        seeded.assign(PRODUCER, PERSON, [], 3);
      },
    });
    expect(world.triage['assuranceLevel']).toBe(3);
    expect(world.record(world.designId).agentId).toBe(PERSON);
    world.scripts.push(revise(), approve);

    const result = await world.gate({ human: { awaitVerdict } });

    expect(result.status, result.errorMessage).toBe('success');
    const [first] = world.gateAttempts();
    expect(world.gateAttempts().map((row) => facts(row))).toEqual([
      {
        activityType: L3,
        agentId: SOL,
        status: 'success',
        flowTurn: reviewTurn(L3, 1),
        doerFlow: FLOW,
      },
      {
        activityType: PRODUCER,
        agentId: SOL,
        status: 'success',
        flowTurn: publishTurn(L3, 1, first?.id ?? ''),
        doerFlow: FLOW,
      },
      {
        activityType: L3,
        agentId: OPUS,
        status: 'success',
        flowTurn: reviewTurn(L3, 2),
        doerFlow: FLOW,
      },
    ]);
    expect(world.modelCalls.map((model) => model.agentId)).toEqual([SOL, OPUS]);
    expect(world.designerCalls).toEqual([
      { agentId: PERSON, recordId: world.designId, panel: undefined },
    ]);
    expect(world.gateAttempts().some((row) => row.agentId === PERSON)).toBe(false);
    expect(awaitVerdict).not.toHaveBeenCalled();
    expect(world.store.interactiveTickets.size).toBe(0);
    expect(accepted()).toHaveLength(1);
  });

  describe('no self-approval, through the executor', () => {
    it('refuses a publication by an agent other than the correcting reviewer', async () => {
      const review = await revised();
      world.assign(L2, FAST);

      await expect(world.execute(publishInput(L2, review.activityRecordId))).rejects.toThrow(
        'Correction must belong to the reviewer who revised this version',
      );

      expect(refusedPublications()).toEqual([
        [FAST, 'failed', 'Correction must belong to the reviewer who revised this version'],
      ]);
      expect(accepted()).toEqual([]);
      expect(world.modelCalls).toHaveLength(1);
      expect(world.designerCalls).toHaveLength(1);
    });

    it('refuses a revision id that is not the reviewer’s current correction', async () => {
      await revised();

      await expect(world.execute(publishInput(L2, world.designId))).rejects.toThrow(
        'Correction must belong to the reviewer who revised this version',
      );

      expect(refusedPublications()).toEqual([
        [SOL, 'failed', 'Correction must belong to the reviewer who revised this version'],
      ]);
      expect(accepted()).toEqual([]);
    });

    it('refuses a correction of a design that has since been replaced', async () => {
      const review = await revised();
      const replaced = await world.executor.execute({
        correlationId: 'corr_doer_flows_executor',
        changeRequestId: world.crId,
        activityType: PRODUCER,
        stepId: 'default-cr-4',
        cycle: 1,
      });
      expect(replaced.result.status).toBe('success');

      await expect(world.execute(publishInput(L2, review.activityRecordId))).rejects.toThrow(
        'Correction verdict is stale',
      );

      expect(refusedPublications()).toEqual([[SOL, 'failed', 'Correction verdict is stale']]);
      expect(accepted()).toEqual([]);
    });

    it('refuses a review by the author of the current revision', async () => {
      const review = await revised();
      const published = await world.execute(publishInput(L2, review.activityRecordId));
      expect(published.result.status).toBe('success');
      expect(world.record(published.activityRecordId).agentId).toBe(SOL);

      await expect(world.execute(world.reviewTurn(3, 2))).rejects.toThrow(
        'An independent reviewer and a delivered candidate are required',
      );

      const last = world.gateAttempts().at(-1);
      expect(last === undefined ? undefined : facts(last)).toEqual({
        activityType: L2,
        agentId: SOL,
        status: 'failed',
        flowTurn: reviewTurn(L2, 3),
        doerFlow: FLOW,
      });
      expect(world.modelCalls).toHaveLength(1);
      expect(accepted().map((row) => row.id)).toEqual([published.activityRecordId]);
    });
  });

  describe('an interruption at publication', () => {
    it('interrupted before it ran: the gate resumes at the publish turn and one delivery is accepted', async () => {
      world = await FlowWorld.open();
      world.scripts.push(revise(), approve);
      let interrupted = false;
      const around = (
        input: ExecuteActivityInput,
        execute: (input: ExecuteActivityInput) => Promise<ExecuteActivityFnResult>,
      ) => {
        if (input.flowTurn?.role !== 'publish' || interrupted) return execute(input);
        interrupted = true;
        return Promise.reject(heartbeatTimeout());
      };

      const first = await world.gate({ around });
      expect(first.interrupted?.cause).toBe('heartbeat');
      expect(publications()).toEqual([]);

      const second = await world.gate({ around });

      expect(second.status, second.errorMessage).toBe('success');
      expect(world.dispatched.map((input) => [input.activityType, input.flowTurn?.role])).toEqual([
        [L2, 'review'],
        [PRODUCER, 'publish'],
        [PRODUCER, 'publish'],
        [L2, 'review'],
      ]);
      expect(world.dispatched[2]?.flowTurn).toEqual(world.dispatched[1]?.flowTurn);
      expect(world.dispatched[2]?.flowTurn).toEqual(
        publishTurn(L2, 1, world.gateAttempts()[0]?.id ?? ''),
      );
      expect(
        world.gateAttempts().map((row) => [row.activityType, row.agentId, row.status]),
      ).toEqual([
        [L2, SOL, 'success'],
        [PRODUCER, SOL, 'success'],
        [L2, OPUS, 'success'],
      ]);
      expect(accepted()).toHaveLength(1);
      expect(reviewedOf(world.gateAttempts().at(-1))).toBe(accepted()[0]?.id);
      expect(world.modelCalls.map((model) => model.agentId)).toEqual([SOL, OPUS]);
      expect(world.designerCalls).toHaveLength(1);
    });

    it('its result lost and the call repeated with the same record id: one record, one accepted delivery', async () => {
      world = await FlowWorld.open();
      world.scripts.push(revise(), approve);
      const recordId = '0a000000-0000-4000-8000-0000000000aa';

      const result = await world.gate({
        around: async (input, execute) => {
          if (input.flowTurn?.role !== 'publish') return execute(input);
          const lost = await execute({ ...input, recordId, attempt: 1 });
          expect(lost.result.status).toBe('success');
          return execute({ ...input, recordId, attempt: 2 });
        },
      });

      expect(result.status, result.errorMessage).toBe('success');
      expect(
        publications().map((row) => [row.id, row.agentId, row.status, row.attemptNumber]),
      ).toEqual([[recordId, SOL, 'success', 2]]);
      expect(accepted()).toHaveLength(1);
      expect(summaryOf(accepted()[0])).toEqual([CORRECTED]);
      expect(reviewedOf(world.gateAttempts().at(-1))).toBe(recordId);
      expect(world.gateAttempts().at(-1)?.agentId).toBe(OPUS);
      expect(world.modelCalls.map((model) => model.agentId)).toEqual([SOL, OPUS]);
      expect(world.designerCalls).toHaveLength(1);
    });

    it('interrupted after it published: the resumed gate goes on to the fresh review of that one delivery', async () => {
      world = await FlowWorld.open();
      world.scripts.push(revise(), approve);
      let interrupted = false;
      const around = async (
        input: ExecuteActivityInput,
        execute: (input: ExecuteActivityInput) => Promise<ExecuteActivityFnResult>,
      ) => {
        if (input.flowTurn?.role !== 'publish' || interrupted) return execute(input);
        interrupted = true;
        const published = await execute(input);
        expect(published.result.status).toBe('success');
        throw heartbeatTimeout();
      };

      const first = await world.gate({ around });
      expect(first.interrupted?.cause).toBe('heartbeat');
      expect(accepted()).toHaveLength(1);

      const second = await world.gate({ around });

      expect(second.status, second.errorMessage).toBe('success');
      expect(accepted()).toHaveLength(1);
      expect(reviewedOf(world.gateAttempts().at(-1))).toBe(accepted()[0]?.id);
      expect(world.gateAttempts().at(-1)?.agentId).toBe(OPUS);
      expect(world.designerCalls).toHaveLength(1);
    });
  });

  it('a question to the person resumes the same turn with the answer, and its notes reach the next reviewer', async () => {
    world = await FlowWorld.open();
    const asks = world.enableAsking();
    const before = 'Before asking: the formatter choice is open.';
    const after = 'After the answer: switched to the shared formatter.';
    let askId = '';
    world.scripts.push(
      async (run) => {
        await call(run, 'review_note', { text: before });
        const asked = await call(run, 'ask_person', {
          items: [
            {
              kind: 'question',
              id: 'q1',
              question: 'Which formatter?',
              why: 'The design names two.',
              affects: ['design.formatter'],
              context: 'The brief names none.',
              options: [
                { id: 'a', label: 'Shared', detail: '', recommended: true, reason: 'One format' },
                { id: 'b', label: 'Own', detail: '' },
              ],
            },
          ],
        });
        askId = String(asked['askId']);
      },
      revise([after]),
      approve,
    );
    const awaitAnswer = vi.fn(async (_stepKey: string, id: string) => {
      await asks.storeAnswers(
        id,
        [{ itemId: 'q1', answer: { optionId: 'a' } }],
        'ann',
        new Date('2026-01-02T00:00:00.000Z'),
      );
    });

    const result = await world.gate({ human: { awaitAnswer } });

    expect(result.status, result.errorMessage).toBe('success');
    expect(askId).not.toBe('');
    expect(awaitAnswer).toHaveBeenCalledTimes(1);
    expect(awaitAnswer).toHaveBeenCalledWith(`default-cr-5--${L2}/cycle-1`, askId);
    const [asking, answered, publish, second] = world.gateAttempts();
    if (answered === undefined) throw new Error('the answered attempt is expected');
    expect(world.gateAttempts().map((row) => facts(row))).toEqual([
      {
        activityType: L2,
        agentId: SOL,
        status: 'asked',
        flowTurn: reviewTurn(L2, 1),
        doerFlow: FLOW,
      },
      {
        activityType: L2,
        agentId: SOL,
        status: 'success',
        flowTurn: reviewTurn(L2, 1),
        doerFlow: FLOW,
      },
      {
        activityType: PRODUCER,
        agentId: SOL,
        status: 'success',
        flowTurn: publishTurn(L2, 1, answered.id),
        doerFlow: FLOW,
      },
      {
        activityType: L2,
        agentId: OPUS,
        status: 'success',
        flowTurn: reviewTurn(L2, 2),
        doerFlow: FLOW,
      },
    ]);
    expect(asking?.outputData?.['decision']).toBeUndefined();
    expect(asking?.inputData?.['answerTo']).toBeUndefined();
    expect(answered.inputData?.['answerTo']).toBe(askId);
    expect(world.dispatched.map((input) => [input.flowTurn?.role, input.answerTo])).toEqual([
      ['review', undefined],
      ['review', askId],
      ['publish', undefined],
      ['review', undefined],
    ]);
    expect(world.dispatched[1]?.flowTurn).toEqual(world.dispatched[0]?.flowTurn);

    expect(sessionsOf(world.modelCalls)).toEqual([
      {
        agentId: SOL,
        activityType: L2,
        session: 'session-1',
        resume: undefined,
        fork: undefined,
        rounds: undefined,
      },
      {
        agentId: SOL,
        activityType: L2,
        session: undefined,
        resume: 'session-1',
        fork: undefined,
        rounds: undefined,
      },
      {
        agentId: OPUS,
        activityType: L2,
        session: 'session-2',
        resume: undefined,
        fork: undefined,
        rounds: undefined,
      },
    ]);
    expect(world.modelCalls[1]?.context.seat).toEqual(world.modelCalls[0]?.context.seat);
    expect(world.modelCalls[1]?.params.prompt).toContain(
      'On "Which formatter?" the person chose "Shared".',
    );
    expect((await asks.get(askId))?.deliveredAt).toBeInstanceOf(Date);

    expect(world.modelCalls[2]?.context.reviewHandoff).toEqual([before, after]);
    expect(world.modelCalls[2]?.params.prompt).toContain(before);
    expect(world.modelCalls[2]?.params.prompt).toContain(after);
    expect(world.modelCalls[0]?.context.reviewHandoff).toEqual([]);
    expect(reviewedOf(second)).toBe(publish?.id);
    expect(accepted().map((row) => row.id)).toEqual([publish?.id]);
    expect(world.designerCalls).toHaveLength(1);
  });

  it('every turn runs at the effort its agent row is configured with, at assurance level 3 too', async () => {
    world = await FlowWorld.open({
      level: 3,
      before: (seeded) => {
        for (const [id, effort] of [
          [SOL, 'low'],
          [OPUS, 'high'],
        ] as const) {
          const agent = seeded.store.agents.get(id);
          if (agent === undefined) throw new Error('the agent is seeded');
          seeded.store.agents.set(id, { ...agent, effort });
        }
      },
    });
    world.scripts.push(revise(), approve);

    const result = await world.gate();

    expect(result.status, result.errorMessage).toBe('success');
    expect(world.dispatched.map((input) => input.parameters?.['assuranceLevel'])).toEqual([
      3,
      undefined,
      3,
    ]);
    expect(
      world.modelCalls.map((model) => [
        model.agentId,
        model.activityType,
        model.config.effort,
        model.context.agentConfig.effort,
        model.params.effort,
      ]),
    ).toEqual([
      [SOL, L3, 'low', 'low', 'low'],
      [OPUS, L3, 'high', 'high', 'high'],
    ]);
    expect(
      world.gateAttempts().map((row) => {
        const execution = row.inputData?.['execution'] as Json;
        return [row.activityType, execution['agentId'], execution['effort']];
      }),
    ).toEqual([
      [L3, SOL, 'low'],
      [PRODUCER, SOL, 'low'],
      [L3, OPUS, 'high'],
    ]);
  });

  describe('an assignment review and fix cannot run with', () => {
    it('a person as the reviewer is refused before any runner is called', async () => {
      world = await FlowWorld.open();
      world.assign(L2, PERSON);
      world.scripts.push(revise(), approve);

      const refusal = await world.executor
        .execute(world.reviewTurn(1, 2))
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(FlowRefusedError);
      expect((refusal as Error).message).toContain(
        'Review and fix needs an agent as its reviewer at assurance level 2',
      );
      nothingRan();

      const result = await world.gate();

      expect(result.status).toBe('blocked');
      expect(result.failure?.type).toBe('FlowRefusedError');
      expect(world.dispatched.map((input) => [input.activityType, input.flowTurn?.role])).toEqual([
        [L2, 'review'],
      ]);
      nothingRan();
      expect(world.scripts).toHaveLength(2);
    });

    it('the designer and the reviewer as the same single agent are refused before any runner is called', async () => {
      world = await FlowWorld.open({
        before: (seeded) => {
          seeded.assign(PRODUCER, SOL, []);
        },
      });
      expect(world.record(world.designId).agentId).toBe(SOL);
      world.scripts.push(revise(), approve);

      const refusal = await world.executor
        .execute(world.reviewTurn(1, 2))
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(FlowRefusedError);
      expect((refusal as Error).message).toContain(
        "Review and fix needs a second agent, other than its reviewer, on the designer's assignment at assurance level 2",
      );
      nothingRan();

      const result = await world.gate();

      expect(result.status).toBe('blocked');
      expect(result.failure?.type).toBe('FlowRefusedError');
      expect(world.dispatched.map((input) => [input.activityType, input.flowTurn?.role])).toEqual([
        [L2, 'review'],
      ]);
      nothingRan();
      expect(world.scripts).toHaveLength(2);
    });
  });

  describe('the reviewer’s session', () => {
    it('with asking enabled lists ask_person, under the review-and-fix prompt', async () => {
      world = await FlowWorld.open();
      world.enableAsking();

      const model = await firstTurn();

      expect(model.context.reviewAndDoProducer).toBe(PRODUCER);
      expect(model.context.askPerson).toMatchObject({ maxPerStep: 3, askedSoFar: 0 });
      expect(model.params.systemPromptAppend?.startsWith(reviewAndDoPrompt)).toBe(true);
      expect(toolsOf(model)).toEqual(
        expect.arrayContaining([SUBMIT_REVIEW, 'check_submission', 'review_note', 'ask_person']),
      );
      expect(model.params.allowedTools).toContain(ASK_WIRE);
    });

    it('with asking disabled for the review has no ask_person, and its prompt says so', async () => {
      world = await FlowWorld.open();
      world.enableAsking(['solution_architect', 'detailed_design', 'developer']);

      const model = await firstTurn();

      expect(model.context.reviewAndDoProducer).toBe(PRODUCER);
      expect(model.context.askPerson).toBeUndefined();
      expect(model.params.systemPromptAppend?.startsWith(reviewAndDoPromptFor(false))).toBe(true);
      expect(model.params.systemPromptAppend).not.toContain('Use ask_person');
      expect(reviewAndDoPromptFor(true)).toBe(reviewAndDoPrompt);
      expect([...SUBSCRIPTION_ASK_PERSON_ACTIVITIES]).toEqual(expect.arrayContaining([L2]));
      expect(toolsOf(model)).toEqual(
        expect.arrayContaining([SUBMIT_REVIEW, 'check_submission', 'review_note']),
      );
      expect(toolsOf(model)).not.toContain('ask_person');
      expect(model.params.allowedTools).not.toContain(ASK_WIRE);
    });
  });
});
