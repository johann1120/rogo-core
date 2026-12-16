import type { CompletionBinding, CompletionHandoff, CompletionRoute } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { IHeadlessAgentRunner } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import {
  createHeadlessHost,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { retainedCompletionResult } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { scopeCompletionCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import { assessCompletion } from '../../../src/change-requests/core/doer-reviewer/completion-assessment.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import {
  readDoerDelivery,
  writeDoerDelivery,
} from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import { parkOfStepOutcome } from '../../../src/change-requests/core/domain/step-park-outcome.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  buildSubmitTool,
  type CompletionContext,
  type CompletionFinding,
  createEngine,
  createFinalizeHost,
  DraftState,
  type EngineRunContext,
  type StructuredContract,
  toolWireName,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const ID = 'fixture_handoff@1';
const SERVER = 'fixture_handoff';
const SUBMIT = 'submit_fixture_handoff';
const RECORD = 'record-1';
const schema = z.object({
  summary: z.string(),
  steps: z.array(z.object({ step: z.string(), status: z.literal('blocked') })),
});
type Payload = z.infer<typeof schema>;
const payload: Payload = {
  summary: 'README line delivered; environment needs recovery.',
  steps: [{ step: 'S1', status: 'blocked' }],
};
const declaration = deliveryContract({ contractId: ID, side: 'doer', payloadSchema: schema });

function handoff(
  fingerprint = 'inputs-1',
  capability: CompletionRoute = 'environment_recovery',
): CompletionHandoff {
  const binding: CompletionBinding = {
    generation: 1,
    deliveries: [{ level: 'fixture', recordId: RECORD }],
    planRevision: 'plan-1',
    conditionSetRevision: 'completion-v1',
    tree: 'readme-tree',
    treeExclusion: 'delivery-v1',
    verificationProfile: 'quick',
    settings: 'settings-1',
    commands: ['pnpm check'],
    environment: 'env-1',
    verificationFingerprint: fingerprint,
  };
  return {
    kind: 'handoff_incomplete',
    assessment: assessCompletion({
      transition: 'finish_attempt',
      targetAttempt: RECORD,
      binding,
      authorizations: [],
      conditions: [
        {
          id: 'verification:quick',
          source: { kind: 'verification', id: 'quick', revision: 'v1' },
          owner: { level: 'fixture', recordId: RECORD, capability },
          transitions: ['finish_attempt'],
          proof: 'execution',
          enforcement: 'mandatory',
          admission: 'existing',
          unknown: 'block',
          permittedWork: capability === 'repair_here' ? ['README.md'] : [],
        },
      ],
      evidence: [
        {
          conditionId: 'verification:quick',
          sourceRecordId: RECORD,
          receiptId: 'receipt-1',
          state: 'failed',
          attribution: capability === 'repair_here' ? 'candidate' : 'environment',
          reason:
            capability === 'repair_here'
              ? 'README has a demonstrated regression.'
              : 'The immutable base lacks the executable.',
          binding,
        },
      ],
    }),
  };
}

let store: ReturnType<typeof createInMemoryStore>;
let persister: FakeArtifactPersister;

const context: EngineRunContext = {
  activityRecordId: RECORD,
  changeRequestId: 'cr-1',
  phaseId: null,
  planPhaseId: null,
  activityType: 'fixture_handoff',
  crNumber: 1,
  crSlug: 'handoff',
  crTitle: 'README line',
  worktreePath: '/nonexistent/worktree',
  crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-handoff',
  stepKey: 'step-1/cycle-1',
  priorOutputs: {},
  stepParameters: {},
  documents: null,
  today: '2026-11-13',
  agentId: 'fixture-agent',
  generation: 1,
};

function contract(
  next: (context: CompletionContext) => CompletionFinding | null,
  preparedContext: object = {},
): StructuredContract<Payload, object> {
  return {
    id: ID,
    activityType: 'fixture_handoff',
    serverName: SERVER,
    submitTool: SUBMIT,
    schema,
    buildTools: (input) => {
      const state = new DraftState<Payload>(ID);
      return {
        state,
        sessionTools: {
          serverName: SERVER,
          tools: [
            buildSubmitTool({
              contract: { schema, submitTool: SUBMIT },
              description: 'Submit the report.',
              inputSchemaShape: schema.shape,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
              state,
            }),
          ],
        },
      };
    },
    buildGateContext: () => Promise.resolve({}),
    prepareGate: () => Promise.resolve(preparedContext),
    gate: () => null,
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => payload,
    toOutput: (submitted) =>
      writeDoerDelivery(
        declaration,
        { summary: submitted.summary, payload: submitted },
        { identity: {} },
      ),
    ioCompletionChecks: [
      {
        id: 'fixture.verification',
        check: async (ctx, workspace) => {
          await workspace.verification(1000);
          return next(ctx);
        },
      },
    ],
    allowedTools: [toolWireName(SERVER, SUBMIT)],
    disallowedTools: [],
  };
}

function world(
  next: (context: CompletionContext) => CompletionFinding | null,
  options: {
    unavailable?: boolean;
    maxFollowUps?: number;
    runnerBoundAfter?: number;
    preparedContext?: object;
  } = {},
) {
  let modelCalls = 0;
  let verificationCalls = 0;
  const answers: (string | null)[] = [];
  const runner: IHeadlessAgentRunner = {
    async run(params) {
      modelCalls++;
      const submit = params.sessionTools?.tools.find((tool) => tool.name === SUBMIT);
      if (submit === undefined) throw new Error('submit tool absent');
      await submit.handler(payload, {
        callId: 'call-1',
        emitEvent: vi.fn(),
      } as unknown as SessionToolContext);
      const snapshot = { trigger: 'end_turn' as const, turns: [], finalText: 'Submitted.' };
      for (let turn = 0; turn < 5; turn++) {
        const answer = (await params.onTurnEnd?.(snapshot)) ?? null;
        answers.push(answer);
        if (answer === null || turn + 1 === options.runnerBoundAfter) break;
      }
      // A late callback after handoff cannot run another command or send another nudge.
      await params.onFollowUpBoundReached?.(snapshot);
      return { ...noRun(), followUps: answers.filter((answer) => answer !== null).length };
    },
  };
  const workspace = {
    verification: () => {
      verificationCalls++;
      if (options.unavailable === true)
        return Promise.reject(new Error('verification transport unavailable'));
      return Promise.resolve({ packageManager: 'pnpm', checks: [] });
    },
  };
  const base = {
    prompt: 'Add a README line.',
    cwd: '/fixture',
    model: 'fixture',
    authMode: 'none' as const,
  };
  const makeHost = () =>
    createHeadlessHost(runner, base, undefined, workspace, {
      maxRejectedSubmits: 14,
      maxFollowUps: options.maxFollowUps ?? 10,
    });
  const engine = createEngine({
    persister,
    comments: new TestStepComments(store),
    audit: new FakeAuditEmitter(),
  });
  const spec = { contract: contract(next, options.preparedContext), activityRole: 'fixture' };
  return { makeHost, engine, spec, counts: () => ({ modelCalls, verificationCalls, answers }) };
}

beforeEach(() => {
  store = createInMemoryStore();
  persister = new FakeArtifactPersister(store);
  registerArtifactPersister(persister);
  registerDecisionMemory(new FakeDecisionMemory());
  registerPriorOutputReader(new FakePriorOutputReader());
  store.activityRecords.set(RECORD, {
    id: RECORD,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: 'fixture_handoff',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});
afterEach(() => {
  resetArtifactPersister();
  resetDecisionMemory();
  resetPriorOutputReader();
});

describe('retained completion handoff through the real host and engine', () => {
  it('retains prepared mandatory scope evidence before any verification command or broader repair', async () => {
    const source = handoff('scope-inputs', 'person_correction').assessment;
    if (source.conditions === undefined || source.evidence === undefined)
      throw new Error('fixture facts missing');
    const scopeCompletion = assessCompletion({
      transition: 'finish_attempt',
      targetAttempt: RECORD,
      binding: source.binding,
      conditions: source.conditions.map((condition) => ({
        ...condition,
        source: { ...condition.source, kind: 'scope' },
      })),
      evidence: source.evidence,
      authorizations: [],
    });
    const rig = world(() => null, { preparedContext: { scopeCompletion } });
    rig.spec.contract.completionChecks = [scopeCompletionCheck];
    const result = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(result.delivered).toBe(true);
    if (!result.delivered) throw new Error(result.message);
    expect(result.completionHandoff?.assessment).toMatchObject({
      eligible: false,
      unresolved: [{ owner: { capability: 'person_correction' } }],
    });
    expect(rig.counts()).toMatchObject({ modelCalls: 1, verificationCalls: 0, answers: [null] });
    expect(readDoerDelivery(store.activityRecords.get(RECORD)?.outputData).payload).toEqual(
      payload,
    );
  });
  it('uses the accepted submit’s prepared facts for completion instead of the initial gate context', async () => {
    const observed: unknown[] = [];
    const preparedContext = { source: 'delivered tree', revision: 'accepted-scope' };
    const rig = world(
      (ctx) => {
        observed.push(ctx.gateContext);
        return null;
      },
      { preparedContext },
    );
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome.delivered).toBe(true);
    expect(observed).toEqual([preparedContext]);
    expect(rig.counts()).toMatchObject({ modelCalls: 1, verificationCalls: 1 });
  });
  it('retains one accepted report and its failed evidence, then parks on the existing recovery route', async () => {
    const owned = handoff();
    const rig = world(() => ({
      checkId: 'fixture.verification',
      message: 'Environment recovery is required.',
      handoff: owned,
    }));
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) throw new Error(outcome.message);
    expect(rig.counts()).toEqual({ modelCalls: 1, verificationCalls: 1, answers: [null] });
    expect(outcome.completionHandoff).toEqual(owned);
    const read = readDoerDelivery(store.activityRecords.get(RECORD)?.outputData);
    expect(read.payload).toEqual(payload);
    expect(read.completion).toEqual({
      assessments: [owned.assessment],
      handoff: owned,
      current: owned.assessment.inputDigest,
    });
    expect(read.delivered.payloadDigest).not.toBeNull();
    const result = retainedCompletionResult(outcome);
    expect(result?.status).toBe('blocked');
    expect(result?.parkOutcome).toEqual({ kind: 'failure', reason: 'environment' });
    expect(result?.errorMessage).toContain('immutable base');
    expect(
      parkOfStepOutcome(result?.parkOutcome ?? { kind: 'failure', reason: 'unknown' }),
    ).toMatchObject({ kind: 'environment', allowedInputs: ['resume', 'redo'] });
  });

  it('allows one bounded diagnosis, then retains unchanged non-repairable evidence without no_progress', async () => {
    const owned = handoff();
    const rig = world(() => ({
      checkId: 'fixture.verification',
      message: 'Diagnose only within the declared README scope.',
      handoffOnRepeat: owned,
    }));
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome).toMatchObject({ delivered: true, completionHandoff: owned });
    expect(rig.counts()).toEqual({
      modelCalls: 1,
      verificationCalls: 2,
      answers: ['Diagnose only within the declared README scope.', null],
    });
  });

  it('changed evidence binding starts the existing repeat tracker again', async () => {
    let turn = 0;
    const rig = world(() => ({
      checkId: 'fixture.verification',
      message: 'Bounded diagnosis.',
      handoffOnRepeat: handoff(++turn === 1 ? 'inputs-1' : 'inputs-2'),
    }));
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome.delivered).toBe(true);
    expect(rig.counts()).toEqual({
      modelCalls: 1,
      verificationCalls: 3,
      answers: ['Bounded diagnosis.', 'Bounded diagnosis.', null],
    });
  });

  it('retains the current diagnosis when changed inputs exhaust its existing allowance', async () => {
    let turn = 0;
    const rig = world(
      () => ({
        checkId: 'fixture.verification',
        message: 'Bounded diagnosis.',
        handoffOnRepeat: handoff(`inputs-${String(++turn)}`),
      }),
      { maxFollowUps: 1 },
    );
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome).toMatchObject({ delivered: true, completionHandoff: handoff('inputs-2') });
    expect(rig.counts()).toEqual({
      modelCalls: 1,
      verificationCalls: 2,
      answers: ['Bounded diagnosis.', null],
    });
  });

  it('retains pending diagnosis at the runner ceiling without starting another command', async () => {
    const owned = handoff();
    const rig = world(
      () => ({
        checkId: 'fixture.verification',
        message: 'Bounded diagnosis.',
        handoffOnRepeat: owned,
      }),
      { runnerBoundAfter: 1 },
    );
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome).toMatchObject({ delivered: true, completionHandoff: owned });
    expect(rig.counts()).toEqual({
      modelCalls: 1,
      verificationCalls: 1,
      answers: ['Bounded diagnosis.'],
    });
  });

  it('retains an accepted submission and explicitly records unavailable execution', async () => {
    const rig = world(() => null, { unavailable: true });
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome.delivered).toBe(true);
    if (!outcome.delivered) throw new Error(outcome.message);
    const read = readDoerDelivery(outcome.output);
    expect(read.payload).toEqual(payload);
    expect(read.completion).toBeUndefined();
    expect(read.run.validationRecord).toMatchObject({
      completionUnavailable: [
        {
          checkId: 'fixture.verification',
          reason: 'verification transport unavailable',
          disposition: 'execution_unavailable',
          trigger: 'end_turn',
        },
      ],
    });
    expect(rig.counts()).toEqual({ modelCalls: 1, verificationCalls: 1, answers: [null] });
  });

  it('unavailable recovery verification keeps the existing handoff parked', async () => {
    const owned = handoff();
    const options = { unavailable: false };
    const rig = world(
      () => ({ checkId: 'fixture.verification', message: 'Recover environment.', handoff: owned }),
      options,
    );
    await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    options.unavailable = true;
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome).toMatchObject({ delivered: true, completionHandoff: owned });
    expect(rig.counts()).toEqual({ modelCalls: 1, verificationCalls: 2, answers: [null] });
  });

  it('revalidates after recovery without a new model run, retaining original failed facts', async () => {
    const owned = handoff();
    let finding: CompletionFinding | null = {
      checkId: 'fixture.verification',
      message: 'Recover environment.',
      handoff: owned,
    };
    const rig = world(() => finding);
    const first = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(first).toMatchObject({ delivered: true, completionHandoff: owned });
    finding = null;
    const resumed = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(resumed.delivered).toBe(true);
    if (!resumed.delivered) throw new Error(resumed.message);
    expect(resumed.completionHandoff).toBeUndefined();
    expect(retainedCompletionResult(resumed)).toBeNull();
    expect(readDoerDelivery(resumed.output).completion).toEqual({
      assessments: [owned.assessment],
    });
    expect(rig.counts()).toEqual({ modelCalls: 1, verificationCalls: 2, answers: [null] });
  });

  it('a host without revalidation cannot silently accept a saved handoff', async () => {
    const owned = handoff();
    const rig = world(() => ({
      checkId: 'fixture.verification',
      message: 'Recover environment.',
      handoff: owned,
    }));
    await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    const resumed = await rig.engine.runActivity(rig.spec, createFinalizeHost(payload), context);
    expect(resumed).toMatchObject({ delivered: true, completionHandoff: owned });
    expect(rig.counts()).toEqual({ modelCalls: 1, verificationCalls: 1, answers: [null] });
  });
  it('recovery that exposes a real regression retains its current scoped action', async () => {
    const original = handoff();
    let finding: CompletionFinding = {
      checkId: 'fixture.verification',
      message: 'Recover environment.',
      handoff: original,
    };
    const rig = world(() => finding);
    await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    const current = handoff('inputs-2', 'repair_here');
    finding = {
      checkId: 'fixture.verification',
      message: 'Repair the README regression.',
      assessment: current.assessment,
    };
    const outcome = await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    expect(outcome).toMatchObject({ delivered: true, completionHandoff: current });
    if (!outcome.delivered) throw new Error(outcome.message);
    expect(readDoerDelivery(outcome.output).completion?.assessments).toEqual([
      original.assessment,
      current.assessment,
    ]);
    expect(retainedCompletionResult(outcome)?.errorMessage).toContain(
      'README has a demonstrated regression',
    );
    expect(rig.counts()).toEqual({ modelCalls: 1, verificationCalls: 2, answers: [null] });
  });

  it.each([
    'malformed',
    'wrong_contract',
  ] as const)('refuses a %s retained record before revalidation', async (fault) => {
    const owned = handoff();
    const rig = world(() => ({
      checkId: 'fixture.verification',
      message: 'Recover environment.',
      handoff: owned,
    }));
    await rig.engine.runActivity(rig.spec, rig.makeHost(), context);
    const record = store.activityRecords.get(RECORD);
    if (record?.outputData == null) throw new Error('delivery absent');
    if (fault === 'malformed') record.outputData['completion'] = { assessments: 'not evidence' };
    else record.outputData['contractId'] = 'another_contract@1';
    await expect(rig.engine.runActivity(rig.spec, rig.makeHost(), context)).rejects.toThrow(
      fault === 'malformed' ? 'unreadable' : 'different delivery contract',
    );
    expect(rig.counts()).toEqual({ modelCalls: 1, verificationCalls: 1, answers: [null] });
  });
  it('merges refreshed contract assessments with saved history through the writer on repeated finalization', async () => {
    const previous = handoff('previous-inputs').assessment;
    const fresh = handoff('current-inputs').assessment;
    const rig = world(() => null);
    rig.spec.contract.toOutput = (submitted) =>
      writeDoerDelivery(
        declaration,
        { summary: submitted.summary, payload: submitted },
        { identity: {}, completion: { assessments: [fresh] } },
      );
    const row = store.activityRecords.get(RECORD);
    if (row === undefined) throw new Error('record absent');
    row.outputData = writeDoerDelivery(
      declaration,
      { summary: payload.summary, payload },
      {
        identity: {},
        completion: { assessments: [previous] },
      },
    );
    for (let repeat = 0; repeat < 2; repeat++) {
      const outcome = await rig.engine.runActivity(rig.spec, createFinalizeHost(payload), context);
      expect(outcome.delivered).toBe(true);
      if (!outcome.delivered) throw new Error(outcome.message);
      const delivery = readDoerDelivery(outcome.output);
      expect(delivery.completion).toEqual({ assessments: [previous, fresh] });
      expect(delivery.payload).toEqual(payload);
      expect(outcome.completionHandoff).toBeUndefined();
    }
    expect(rig.counts()).toEqual({ modelCalls: 0, verificationCalls: 0, answers: [] });
  });
});
