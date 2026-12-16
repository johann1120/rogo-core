/* eslint-disable @typescript-eslint/require-await -- Async port fakes keep thrown errors as rejected promises. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import type {
  BudgetContinuationOwner,
  BudgetContinuationSource,
} from '../../../src/agent-execution/core/ports/BudgetContinuations.port.js';
import type {
  RunParams,
  RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { HeadlessRunError } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { runPartialOf } from '../../../src/agent-execution/core/ports/run-partial.js';
import { SessionAnchorWriteError } from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import { takeSessionSaveFailure } from '../../../src/agent-execution/core/ports/session-save-failures.js';
import type { BudgetHostOptions } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/budget-continuation.js';
import {
  aggregateContinuationRuns,
  continuationReportRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/continuation-accounting.js';
import {
  createHeadlessHost,
  noRun,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { HeadlessSessionDriver } from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  registerArtifactPersister,
  resetArtifactPersister,
} from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import type { ICrEvidence } from '../../../src/change-requests/core/ports/CrEvidence.port.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  initialBudgetContinuation,
  parsedBudgetContinuation,
} from '../../../src/change-requests/core/structured-contract/budget-continuation-state.js';
import {
  buildSubmitTool,
  createEngine,
  DraftState,
  type EngineRunContext,
  type StructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { createBudgetContinuations } from '../../../src/change-requests/infrastructure/agents/execution/budget-continuations.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import type { WorkflowUpdateInput } from '../../../src/shared/core/ports/WorkflowEngine.port.js';
import { TestStepComments } from '../../_helpers/store-records.js';

const owner: BudgetContinuationOwner = {
  workflowId: 'wf',
  changeRequestId: 'cr',
  generation: 1,
  executionEpoch: 2,
  stepKey: 'phase-1/implementation',
  cycle: 1,
  activityType: 'developer',
  activityRecordId: 'rec',
  seat: { kind: 'single', key: 'seat' },
};
const schema = z.object({
  steps: z.array(z.object({ step: z.string(), status: z.enum(['done', 'blocked']) })),
});
type Payload = z.infer<typeof schema>;
const partial: Payload = {
  steps: [
    { step: 'a', status: 'done' },
    { step: 'b', status: 'blocked' },
  ],
};
const final: Payload = {
  steps: [
    { step: 'a', status: 'done' },
    { step: 'b', status: 'done' },
  ],
};
let store: ReturnType<typeof createInMemoryStore>;
let persister: FakeArtifactPersister;
function contract(): StructuredContract<Payload, object> {
  return {
    id: 'budget_test@1',
    activityType: 'developer',
    serverName: 'test',
    submitTool: 'submit',
    schema,
    budgetContinuation: {
      openPlannedSteps: (payload) =>
        ['a', 'b'].some((id) => !payload.steps.some((s) => s.step === id && s.status === 'done')),
    },
    buildGateContext: async () => ({}),
    gate: (payload) => (payload.steps.length === 2 ? null : 'All declared steps are required'),
    render: () => [],
    toOutput: (payload) => ({
      shape: 'structured',
      contractId: 'budget_test@1',
      documents: [],
      summary: 'result',
      payload,
    }),
    buildTools: (input) => {
      const state = new DraftState<Payload>('budget_test@1');
      return {
        state,
        sessionTools: {
          serverName: 'test',
          tools: [
            buildSubmitTool({
              contract: { schema, submitTool: 'submit' },
              description: 'submit',
              inputSchemaShape: schema.shape,
              state,
              activityRecordId: input.activityRecordId,
              persister: input.persister,
            }),
          ],
        },
      };
    },
    allowedTools: [],
    disallowedTools: [],
    scenarios: ['minimal'],
    nullPayload: () => final,
  };
}
function context(): EngineRunContext {
  return {
    activityRecordId: 'rec',
    changeRequestId: 'cr',
    phaseId: null,
    planPhaseId: null,
    activityType: 'developer',
    crNumber: 1,
    crSlug: 'test',
    crTitle: 'test',
    worktreePath: '/w',
    crDocsDir: '/w/docs',
    stepKey: 'display-only',
    priorOutputs: {},
    stepParameters: {},
    documents: null,
    today: '2026-10-23',
    agentId: 'agent',
  };
}
function engine() {
  return createEngine({
    persister,
    comments: new TestStepComments(store),
    audit: new FakeAuditEmitter(),
  });
}
function evidenceStore(): ICrEvidence {
  const rows = new Map<string, { id: string; kind: string; payload: Record<string, unknown> }>();
  return {
    async save(input) {
      const key = `${input.changeRequestId}:${input.generation}:${input.key}`;
      const old = rows.get(key);
      if (old !== undefined && JSON.stringify(old.payload) !== JSON.stringify(input.payload))
        throw new Error('immutable conflict');
      const id = old?.id ?? `ref-${rows.size}`;
      rows.set(key, { id, kind: input.kind, payload: structuredClone(input.payload) });
      return { id, createdAt: new Date().toISOString() };
    },
    async findByKey(cr, generation, key) {
      return structuredClone(rows.get(`${cr}:${generation}:${key}`) ?? null);
    },
    async load(_cr, id) {
      const row = [...rows.values()].find((row) => row.id === id);
      if (row === undefined) throw new Error('unavailable');
      return structuredClone(row.payload);
    },
  };
}
function delegate(accepted = true) {
  const reserve = vi.fn(async (input: WorkflowUpdateInput) => {
    const source = input.args[0] as BudgetContinuationSource;
    return accepted
      ? {
          accepted: true,
          sourceId: source.sourceId,
          ordinal: 1,
          reservationId: 'reservation',
          generation: owner.generation,
        }
      : { accepted: false, sourceId: source.sourceId, reason: 'limit' };
  });
  return {
    delegate: createBudgetContinuations({
      evidence: evidenceStore(),
      workflow: {
        update: async <T>(input: WorkflowUpdateInput): Promise<T> => (await reserve(input)) as T,
      },
      assertOwner: () => Promise.resolve(),
      maxBytes: 1_000_000,
      updateDeadlineMs: 1000,
    }),
    reserve,
  };
}
async function submit(params: RunParams, payload: Payload) {
  const tool = params.sessionTools?.tools.find((tool) => tool.name === 'submit');
  if (tool === undefined) throw new Error('no submit');
  return tool.handler(payload, {
    callId: 'call',
    emitEvent: ignoreToolEvent,
    awaitOwnerAnswer: async () => ({ pending: false, answers: [] }),
  });
}
async function nudge(params: RunParams) {
  const snapshot = { trigger: 'turn_budget' as const, turns: [], finalText: '' };
  expect(await params.onTurnEnd?.(snapshot)).toContain('almost all');
  await params.onFollowUpDisposition?.(snapshot, 'sent');
}
function host(
  run: (params: RunParams) => Promise<RunResult>,
  supplied = delegate(),
  overrides: Partial<BudgetHostOptions> = {},
) {
  return {
    supplied,
    host: createHeadlessHost(
      { run },
      { prompt: 'go', cwd: '/w', model: 'm', authMode: 'none', subscription: { holder: 'rec' } },
      undefined,
      undefined,
      { maxRejectedSubmits: 3, maxFollowUps: 3, softDeadlineMarginMs: 0 },
      {
        context: { owner, delegate: supplied.delegate },
        deadlineAt: Date.now() + 60_000,
        agentSessionId: 'session',
        priceSegment: async (run) => run,
        ...overrides,
      },
    ),
  };
}
beforeEach(() => {
  store = createInMemoryStore();
  persister = new FakeArtifactPersister(store);
  registerArtifactPersister(persister);
  registerPriorOutputReader(new FakePriorOutputReader());
  registerDecisionMemory(new FakeDecisionMemory());
  store.activityRecords.set('rec', {
    id: 'rec',
    changeRequestId: 'cr',
    phaseId: null,
    activityType: 'developer',
    agentId: null,
    status: 'running',
    attemptNumber: 1,
    maxAttempts: 1,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: 'c',
    startedAt: new Date(),
    completedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});
afterEach(() => {
  resetArtifactPersister();
  resetPriorOutputReader();
  resetDecisionMemory();
});

it('real accepted submit + preview reserves once and final replaces the partial', async () => {
  let drives = 0;
  const { host: running, supplied } = host(async (params) => {
    drives += 1;
    if (drives === 1) {
      await nudge(params);
      await submit(params, partial);
      expect(await params.sessionEndReason?.()).toBe('budget_continuation');
      expect((await persister.readOutputData('rec'))?.['shape']).toBe('structured_draft');
      expect(
        await params.onTurnEnd?.({ trigger: 'end_turn', turns: [], finalText: '' }),
      ).toBeNull();
    } else {
      expect(params.continuationBrief?.message).toContain('every declared step');
      await submit(params, final);
    }
    return {
      ...noRun(),
      usage: { inputTokens: drives, outputTokens: 1, totalTokens: drives + 1 },
      totalCostUsd: drives / 10,
    };
  });
  const outcome = await engine().runActivity(
    { contract: contract(), activityRole: 'coder' },
    running,
    context(),
  );
  expect(outcome).toMatchObject({ delivered: true, output: { payload: final } });
  expect(drives).toBe(2);
  expect(supplied.reserve).toHaveBeenCalledTimes(1);
  expect(running.lastRun().usage.totalTokens).toBe(5);
  expect(running.lastRun().totalCostUsd).toBeCloseTo(0.3);
});
it.each([
  ['unnudged', partial, false],
  ['all done', final, true],
] as const)('%s uses no reservation', async (_name, payload, nudged) => {
  const { host: running, supplied } = host(async (params) => {
    if (nudged) await nudge(params);
    await submit(params, payload);
    return noRun();
  });
  expect(
    (
      await engine().runActivity(
        { contract: contract(), activityRole: 'coder' },
        running,
        context(),
      )
    ).delivered,
  ).toBe(true);
  expect(supplied.reserve).not.toHaveBeenCalled();
});
it('refused partial survives real preview + fresh hydration and neither engine shortcut delivers it', async () => {
  const { host: running } = host(async (params) => {
    await nudge(params);
    await submit(params, partial);
    return noRun();
  }, delegate(false));
  expect(
    await engine().runActivity({ contract: contract(), activityRole: 'coder' }, running, context()),
  ).toMatchObject({ delivered: false, budgetContinuationStop: { kind: 'limit' } });
  const asked = vi.fn(async () => ({
    payload: partial,
    degraded: false,
    reason: 'budget' as const,
  }));
  expect(
    (
      await engine().runActivity(
        { contract: contract(), activityRole: 'coder' },
        { obtainSubmission: asked },
        context(),
      )
    ).delivered,
  ).toBe(false);
  expect(asked).toHaveBeenCalledOnce();
  const hydrated = new DraftState<Payload>('budget_test@1');
  hydrated.hydrate(await persister.readOutputData('rec'));
  expect(hydrated.submitted()).toEqual(partial);
  expect(hydrated.finalDeliverable()).toBeUndefined();
});
it('explicit null active revision ignores shallow-merged old submission; malformed ownership fails closed', () => {
  const state = new DraftState<Payload>('budget_test@1');
  state.hydrate({
    shape: 'structured_draft',
    contractId: 'budget_test@1',
    submitted: partial,
    budgetContinuation: { ...initialBudgetContinuation(owner, 100), acceptedRevision: 1 },
  });
  expect(state.submitted()).toBeUndefined();
  expect(() => {
    state.configureBudgetContinuation({ ...owner, executionEpoch: 3 }, 1000, () => true);
  }).toThrow('physical execution');
  expect(() =>
    parsedBudgetContinuation({
      ...initialBudgetContinuation(owner, 100),
      phase: 'accepted_partial',
    }),
  ).toThrow();
});
it('aggregate rebases drive indices, unions paths, preserves unknown cost and never sums cumulative cost', () => {
  const sum = aggregateContinuationRuns([accountingRun(0.1), accountingRun(null)]);
  expect(sum?.totalCostUsd).toBeNull();
  expect(sum?.sessionCostUsd).toBe(99);
  expect(sum?.turns.map((turn) => turn.index)).toEqual([1, 2]);
  expect(sum?.transcript.map((entry) => entry.turn)).toEqual([1, 2]);
  expect(sum?.transcriptFiles).toEqual(['/one']);
  expect(sum?.requests?.map((request) => [request.index, request.prompt])).toEqual([
    [1, 1],
    [2, 2],
  ]);
});

it('fresh host recovers immutable partial after evidence-save crash without changing source or double-charging old drives', async () => {
  const supplied = delegate();
  const persist = supplied.delegate.persistPartial.bind(supplied.delegate);
  const save = vi
    .spyOn(supplied.delegate, 'persistPartial')
    .mockImplementationOnce(async (header, snapshot) => {
      await persist(header, snapshot);
      throw new Error('crash after evidence save');
    });
  const first = host(async (params) => {
    await nudge(params);
    await submit(params, partial);
    return {
      ...noRun(),
      usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 },
      totalCostUsd: 0.4,
    };
  }, supplied);
  await expect(
    engine().runActivity({ contract: contract(), activityRole: 'coder' }, first.host, context()),
  ).rejects.toThrow('crash after evidence save');
  const old = await persister.readOutputData('rec');
  expect(old?.['budgetContinuation']).toMatchObject({
    phase: 'accepted_partial',
    source: null,
    acceptedRevision: 1,
  });
  const repair = vi.fn(() => Promise.resolve());
  const fresh = host(
    async (params) => {
      await submit(params, final);
      return {
        ...noRun(),
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        totalCostUsd: 0.1,
      };
    },
    supplied,
    { agentSessionId: 'new-session', repairSegment: repair },
  );
  expect(
    (
      await engine().runActivity(
        { contract: contract(), activityRole: 'coder' },
        fresh.host,
        context(),
      )
    ).delivered,
  ).toBe(true);
  expect(save).toHaveBeenCalledOnce();
  expect(supplied.reserve).toHaveBeenCalledOnce();
  expect(repair).toHaveBeenCalledWith('session', [
    expect.objectContaining({ run: expect.objectContaining({ totalCostUsd: 0.4 }) }),
  ]);
  expect(fresh.host.lastRun().usage.totalTokens).toBe(2);
  expect((await persister.readOutputData('rec'))?.['budgetContinuation']).toMatchObject({
    acceptedRevision: 2,
  });
});

it('accepted write followed by preview failure prevents fallback and still requires a reservation', async () => {
  const supplied = delegate();
  const original = persister.mergeOutputData.bind(persister);
  const writes = vi
    .spyOn(persister, 'mergeOutputData')
    .mockImplementation(async (recordId, patch) => {
      if (
        'deliverablePreview' in patch &&
        (patch['budgetContinuation'] as { phase?: string }).phase === 'accepted_partial'
      )
        throw new Error('preview failed');
      return original(recordId, patch);
    });
  let drives = 0;
  const running = host(async (params) => {
    drives += 1;
    if (drives === 1) {
      await nudge(params);
      await expect(submit(params, partial)).rejects.toThrow('preview failed');
      expect(params.subscription?.acceptedSubmission?.()).toBe(true);
      throw new Error('provider failed after accepted write');
    }
    await submit(params, final);
    return noRun();
  }, supplied);
  // The authoritative callback is present even without a fallback chain once subscription
  // context is provided by the model agent. Here the direct runner has no subscription seam.
  const result = await engine().runActivity(
    { contract: contract(), activityRole: 'coder' },
    running.host,
    context(),
  );
  expect(result.delivered).toBe(true);
  expect(drives).toBe(2);
  expect(supplied.reserve).toHaveBeenCalledOnce();
  writes.mockRestore();
});

it('a rejected submit neither increments accepted revision nor reserves, and a final missing a declared row remains refused', async () => {
  let drives = 0;
  const { host: running, supplied } = host(async (params) => {
    drives += 1;
    await nudge(params);
    await expect(submit(params, { steps: [] })).rejects.toThrow('All declared steps');
    if (drives === 1) await submit(params, partial);
    return noRun();
  });
  const outcome = await engine().runActivity(
    { contract: contract(), activityRole: 'coder' },
    running,
    context(),
  );
  expect(outcome.delivered).toBe(false);
  expect(drives).toBe(2);
  expect(supplied.reserve).toHaveBeenCalledOnce();
  expect((await persister.readOutputData('rec'))?.['budgetContinuation']).toMatchObject({
    acceptedRevision: 1,
    activeSubmissionRevision: null,
  });
});
it('deadline cannot be renewed after an accepted partial', async () => {
  const original = Date.now();
  const time = vi.spyOn(Date, 'now').mockReturnValue(original);
  try {
    const { host: running, supplied } = host(async (params) => {
      await nudge(params);
      await submit(params, partial);
      time.mockReturnValue(original + 61_000);
      return noRun();
    });
    expect(
      await engine().runActivity(
        { contract: contract(), activityRole: 'coder' },
        running,
        context(),
      ),
    ).toMatchObject({ delivered: false, budgetContinuationStop: { kind: 'deadline' } });
    expect(supplied.reserve).not.toHaveBeenCalled();
    expect((await persister.readOutputData('rec'))?.['budgetContinuation']).toMatchObject({
      originalDeadlineAt: original + 60_000,
    });
  } finally {
    time.mockRestore();
  }
});
it('late dropped nudge does not count as sent or classify an ordinary open submission as a partial', async () => {
  const { host: running, supplied } = host(async (params) => {
    const snapshot = { trigger: 'turn_budget' as const, turns: [], finalText: '' };
    await params.onTurnEnd?.(snapshot);
    await params.onFollowUpDisposition?.(snapshot, 'dropped');
    await submit(params, partial);
    return noRun();
  });
  expect(
    (
      await engine().runActivity(
        { contract: contract(), activityRole: 'coder' },
        running,
        context(),
      )
    ).delivered,
  ).toBe(true);
  expect(supplied.reserve).not.toHaveBeenCalled();
  expect(running.lastRun().followUpChecks).toEqual([]);
});
it('a saved final still shortcuts a fresh runner while repairing only old completed segment reports', async () => {
  const supplied = delegate();
  let drives = 0;
  const first = host(async (params) => {
    drives += 1;
    if (drives === 1) await nudge(params);
    await submit(params, drives === 1 ? partial : final);
    return noRun();
  }, supplied);
  await engine().runActivity(
    { contract: contract(), activityRole: 'coder' },
    first.host,
    context(),
  );
  const run = vi.fn(async () => noRun());
  const repair = vi.fn(() => Promise.resolve());
  const retry = host(run, supplied, { agentSessionId: 'new-session', repairSegment: repair });
  expect(
    (
      await engine().runActivity(
        { contract: contract(), activityRole: 'coder' },
        retry.host,
        context(),
      )
    ).delivered,
  ).toBe(true);
  expect(run).not.toHaveBeenCalled();
  expect(repair).toHaveBeenCalledWith('session', expect.any(Array));
});

it('matched fallback preserves segment1 files and draft, reverting only segment2 work', async () => {
  const { continuationBaselineFactory } = await import(
    '../../../src/change-requests/infrastructure/agents/execution/continuation-baseline.js'
  );
  const supplied = delegate();
  let files = '';
  let drives = 0;
  const captureBaseline = continuationBaselineFactory({
    context: { owner, delegate: supplied.delegate },
    persister,
    repositoryId: 'repo',
    git: {
      snapshotWorktree: async () => ({ head: 'head', tree: files || 'empty', index: 'index' }),
      restoreWorktree: async (_repo, _cr, snapshot) => {
        files = snapshot.tree === 'empty' ? '' : snapshot.tree;
      },
    },
  });
  const running = host(
    async (params) => {
      drives += 1;
      if (drives === 1) {
        files = 'A';
        await nudge(params);
        await submit(params, partial);
      } else {
        files = 'AB';
        await persister.mergeOutputData('rec', {
          toolCalls: [{ tool: 'report_step', input: { step: 'failed-B' } }],
        });
        await params.subscription?.restoreWorkspace?.();
        expect(files).toBe('A');
        expect((await persister.readOutputData('rec'))?.['toolCalls']).not.toContainEqual({
          tool: 'report_step',
          input: { step: 'failed-B' },
        });
        expect((await persister.readOutputData('rec'))?.['budgetContinuation']).toMatchObject({
          segment: 2,
          activeSubmissionRevision: null,
        });
        files = 'AC';
        await submit(params, final);
      }
      return noRun();
    },
    supplied,
    { captureBaseline },
  );
  expect(
    (
      await engine().runActivity(
        { contract: contract(), activityRole: 'coder' },
        running.host,
        context(),
      )
    ).delivered,
  ).toBe(true);
  expect(files).toBe('AC');
  expect(drives).toBe(2);
});

it('fresh fallback factory completes an interrupted file/draft restore before another prompt', async () => {
  const { continuationBaselineFactory } = await import(
    '../../../src/change-requests/infrastructure/agents/execution/continuation-baseline.js'
  );
  const supplied = delegate();
  const state = new DraftState<Payload>('budget_test@1');
  state.configureBudgetContinuation(owner, Date.now() + 60_000, () => true);
  await persister.mergeOutputData('rec', state.draftPatch());
  let files = 'A';
  let crash = true;
  const git = {
    snapshotWorktree: async () => ({ head: 'head', tree: files, index: 'index' }),
    restoreWorktree: async (_repo: string, _cr: string, snapshot: { tree: string }) => {
      files = snapshot.tree;
      if (crash) {
        crash = false;
        throw new Error('process died between restore halves');
      }
    },
  };
  const firstFactory = continuationBaselineFactory({
    context: { owner, delegate: supplied.delegate },
    persister,
    repositoryId: 'repo',
    git,
  });
  const baseline = await firstFactory(state.draftPatch(), 1);
  files = 'AB';
  await persister.mergeOutputData('rec', {
    toolCalls: [{ tool: 'report_step', input: { step: 'B' } }],
  });
  await expect(baseline.restoreWorkspace()).rejects.toThrow('between restore halves');
  expect((await persister.readOutputData('rec'))?.['budgetContinuationBaseline']).toMatchObject({
    restoring: true,
  });
  const freshState = new DraftState<Payload>('budget_test@1');
  freshState.hydrate(await persister.readOutputData('rec'));
  const freshFactory = continuationBaselineFactory({
    context: { owner, delegate: supplied.delegate },
    persister,
    repositoryId: 'repo',
    git,
  });
  await freshFactory(freshState.draftPatch(), 1);
  expect(files).toBe('A');
  expect((await persister.readOutputData('rec'))?.['toolCalls']).toEqual([]);
  expect((await persister.readOutputData('rec'))?.['budgetContinuationBaseline']).toMatchObject({
    restoring: false,
  });
});

it('immutable evidence decoder refuses tampering, foreign owners, wrong purpose, oversize and stale owner after await', async () => {
  const evidence = evidenceStore();
  let current = true;
  const bound = createBudgetContinuations({
    evidence,
    workflow: {
      update: async <T>(): Promise<T> => {
        throw new Error('unused');
      },
    },
    assertOwner: async () => {
      if (!current) throw new Error('stale owner');
    },
    maxBytes: 100_000,
    updateDeadlineMs: 100,
  });
  const header = {
    sourceId: 'rec:submission:1',
    owner,
    contractId: 'budget_test@1',
    draftRevision: 1,
    segment: 1,
    originalDeadlineAt: Date.now() + 60_000,
  };
  const snapshot = {
    payload: partial,
    draft: {
      contractId: 'budget_test@1',
      submitted: partial,
      budgetContinuation: {
        ...initialBudgetContinuation(owner, header.originalDeadlineAt),
        acceptedRevision: 1,
        activeSubmissionRevision: 1,
        phase: 'accepted_partial',
        nudges: [{ segment: 1, checkId: 'submit-before-turn-cap', status: 'sent' }],
      },
    },
    report: {},
    agentSessionId: 'session',
  };
  expect(await bound.findPartial(header)).toBeNull();
  const ref = await bound.persistPartial(header, snapshot);
  await expect(bound.load(ref, { ...owner, cycle: 2 })).rejects.toThrow('owner or digest');
  await expect(bound.loadCheckpoint(ref, owner)).rejects.toThrow();
  const originalLoad = evidence.load.bind(evidence);
  vi.spyOn(evidence, 'load').mockImplementationOnce(async (cr, id) => {
    const value = await originalLoad(cr, id);
    return { ...value, payload: final };
  });
  await expect(bound.load(ref, owner)).rejects.toThrow('digest');
  vi.spyOn(evidence, 'load').mockImplementationOnce(async (cr, id) => {
    const value = await originalLoad(cr, id);
    current = false;
    return value;
  });
  await expect(bound.load(ref, owner)).rejects.toThrow('stale owner');
  const tiny = createBudgetContinuations({
    evidence,
    workflow: {
      update: async <T>(): Promise<T> => {
        throw new Error('unused');
      },
    },
    assertOwner: () => Promise.resolve(),
    maxBytes: 10,
    updateDeadlineMs: 100,
  });
  await expect(tiny.persistPartial(header, snapshot)).rejects.toThrow('storage bound');
});

it('raw close replaces routing fields while its immutable checkpoint restores the stopped partial on a fresh engine', async () => {
  const { checkpointContinuationOutput } = await import(
    '../../../src/change-requests/infrastructure/agents/execution/continuation-checkpoint.js'
  );
  const { registerBudgetContinuationResolver, resetBudgetContinuationResolver } = await import(
    '../../../src/change-requests/infrastructure/agents/execution/budget-continuations.js'
  );
  const supplied = delegate(false);
  registerBudgetContinuationResolver(() => supplied.delegate);
  try {
    const first = host(async (params) => {
      await nudge(params);
      await submit(params, partial);
      return noRun();
    }, supplied);
    await engine().runActivity(
      { contract: contract(), activityRole: 'coder' },
      first.host,
      context(),
    );
    const replacement = (await checkpointContinuationOutput(
      'rec',
      {
        status: 'blocked',
        outputData: { shape: 'raw', summary: 'cap', rawOutput: 'partial retained' },
        artifacts: [],
      },
      persister,
      owner,
    )) as Record<string, unknown>;
    expect(replacement).toMatchObject({
      shape: 'raw',
      budgetContinuationCheckpoint: { version: 1 },
    });
    expect(replacement).not.toHaveProperty('submitted');
    expect(replacement).not.toHaveProperty('payload');
    const row = store.activityRecords.get('rec');
    if (row === undefined) throw new Error('missing fixture');
    row.outputData = replacement;
    const obtainSubmission = vi.fn(async () => ({ payload: partial, degraded: false }));
    const outcome = await engine().runActivity(
      { contract: contract(), activityRole: 'coder' },
      { obtainSubmission },
      { ...context(), budgetContinuations: { owner, delegate: supplied.delegate } },
    );
    expect(outcome.delivered).toBe(false);
    expect(obtainSubmission).toHaveBeenCalledOnce();
    expect((await persister.readOutputData('rec'))?.['budgetContinuation']).toMatchObject({
      phase: 'stopped',
    });
    expect((await persister.readOutputData('rec'))?.['budgetContinuationCheckpoint']).toBeNull();
  } finally {
    resetBudgetContinuationResolver();
  }
});

function ignoreLine(): void {
  // The driver's lines are not what this spec reads.
}
function ignoreToolEvent(): void {
  /* No viewer in the in-process host fixture. */
}

function accountingRun(cost: number | null): RunResult {
  return {
    ...noRun(),
    totalCostUsd: cost,
    sessionCostUsd: 99,
    numTurns: 1,
    turns: [{ index: 1, textBytes: 0, toolCalls: [], startedAt: '', endedAt: '' }],
    transcript: [{ turn: 1, type: 'assistant' }],
    transcriptFiles: ['/one'],
    requests: [
      {
        index: 1,
        prompt: 1,
        provider: 'route',
        model: 'm',
        answeredModel: null,
        responseId: null,
        stopReason: 'end_turn',
        uncachedInputTokens: 1,
        cachedInputTokens: 0,
        outputTokens: 1,
        toolCalls: [],
        retries: 0,
        startedAt: '',
        firstTokenAt: null,
        endedAt: '',
        error: null,
        costUsd: cost,
        costSource: null,
      },
    ],
  };
}

it('second-drive failure retains completed reporting on the original error and leaves unknown cost unknown', async () => {
  let drives = 0;
  const failing = new HeadlessRunError(new Error('second drive failed'), {
    ...noRun(),
    usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 },
    totalCostUsd: null,
  });
  const running = host(async (params) => {
    drives += 1;
    if (drives === 2) throw failing;
    await nudge(params);
    await submit(params, partial);
    return {
      ...noRun(),
      usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 },
      totalCostUsd: 0.2,
    };
  });
  let observed: unknown;
  try {
    await engine().runActivity(
      { contract: contract(), activityRole: 'coder' },
      running.host,
      context(),
    );
  } catch (error) {
    observed = error;
  }
  expect(observed).toBe(failing);
  expect(runPartialOf(observed)?.usage.totalTokens).toBe(10);
  expect(runPartialOf(observed)?.totalCostUsd).toBeNull();
  expect(running.supplied.reserve).toHaveBeenCalledOnce();
});

it('an uncertain offered-only nudge retains the accepted partial without buying another drive', async () => {
  const running = host(async (params) => {
    await params.onTurnEnd?.({ trigger: 'turn_budget', turns: [], finalText: '' });
    await submit(params, partial);
    return noRun();
  });
  expect(
    await engine().runActivity(
      { contract: contract(), activityRole: 'coder' },
      running.host,
      context(),
    ),
  ).toMatchObject({ delivered: false, budgetContinuationStop: { kind: 'ownership' } });
  expect(running.supplied.reserve).not.toHaveBeenCalled();
  expect((await persister.readOutputData('rec'))?.['budgetContinuation']).toMatchObject({
    phase: 'stopped',
    receipt: { accepted: false, reason: 'unavailable' },
  });
});

it('prices each completed drive on its own route before flattening requests', async () => {
  let drives = 0;
  const price = vi.fn(async (run: RunResult) => ({
    ...run,
    totalCostUsd: run.provider === 'route-one' ? 0.2 : 0.3,
    ...(run.requests === undefined
      ? {}
      : {
          requests: run.requests.map((request) => ({ ...request, provider: run.provider ?? null })),
        }),
  }));
  const running = host(
    async (params) => {
      drives += 1;
      if (drives === 1) await nudge(params);
      await submit(params, drives === 1 ? partial : final);
      return { ...accountingRun(null), provider: drives === 1 ? 'route-one' : 'route-two' };
    },
    delegate(),
    { priceSegment: price },
  );
  expect(
    (
      await engine().runActivity(
        { contract: contract(), activityRole: 'coder' },
        running.host,
        context(),
      )
    ).delivered,
  ).toBe(true);
  expect(price.mock.calls.map(([run]) => run.provider)).toEqual(['route-one', 'route-two']);
  expect(running.host.lastRun().totalCostUsd).toBe(0.5);
  expect(
    running.host
      .lastRun()
      .requests?.map((request) => [request.provider, request.index, request.prompt]),
  ).toEqual([
    ['route-one', 1, 1],
    ['route-two', 2, 2],
  ]);
});

it('immutable reporting honors content capture and always scrubs secrets without changing usage', () => {
  const report = {
    ...accountingRun(0.2),
    finalText: 'ghp_abcdefghijklmnopqrstuvwxyz',
    turns: [
      { index: 1, text: 'private work', textBytes: 12, toolCalls: [], startedAt: '', endedAt: '' },
    ],
    transcript: [{ turn: 1, type: 'assistant' as const, text: 'private work' }],
  };
  const metadata = continuationReportRun(report, false);
  expect(metadata.finalText).toBe('');
  expect(metadata.turns[0]).not.toHaveProperty('text');
  expect(metadata.transcript[0]).not.toHaveProperty('text');
  expect(continuationReportRun(report, true).finalText).toBe('[REDACTED]');
  expect(metadata.usage).toEqual(report.usage);
});

// cr-diagnosis-finds-the-cause 1b.3/1b.4, through the real session driver: CR-12's developer step
// submitted an accepted partial with its budget pending, and the continuation's anchor could not
// be saved. The save is bookkeeping: the step goes on — the next segment resumes from the
// ordinary end that was written, and delivers its final — and the failure is noted for the record.
it('a continuation anchor that cannot be saved never fails the accepted work: the next segment resumes and delivers', async () => {
  const leases = new InMemorySessionLeaseStore();
  const anchors = new InMemoryHostedSessionStore(() => leases);
  const write = anchors.writeAnchor.bind(anchors);
  vi.spyOn(anchors, 'writeAnchor').mockImplementation(async (key, epoch, patch) => {
    if (patch.endReason === 'budget_continuation') throw new Error('check constraint refused');
    return write(key, epoch, patch);
  });
  const driver = new HeadlessSessionDriver({
    anchors: () => anchors,
    leases: () => leases,
    logger: { info: ignoreLine, warn: ignoreLine, debug: ignoreLine } as never,
    sleep: () => Promise.resolve(),
  });
  const seen: RunParams[] = [];
  const inner = {
    run: async (params: RunParams): Promise<RunResult> => {
      seen.push(params);
      await params.onSessionStarted?.({
        providerSessionId: params.resume ?? 'provider-session',
        link: { harness: 'claude_code', model: params.model, cwd: params.cwd, lookOnly: false },
      });
      if (seen.length === 1) {
        await nudge(params);
        await submit(params, partial);
      } else {
        await submit(params, final);
      }
      return noRun();
    },
  };
  const seat = {
    changeRequestId: 'cr',
    stepId: 'physical--developer',
    phaseId: null,
    cycle: 1,
    activityType: 'developer',
    member: null,
  };
  const driven = driver.runner(inner, {
    seat,
    agentId: 'agent',
    harness: 'claude_code',
    activityRecordId: 'rec',
  });
  takeSessionSaveFailure('rec');
  const { host: running, supplied } = host((params) => driven.run(params));

  const outcome = await engine().runActivity(
    { contract: contract(), activityRole: 'coder' },
    running,
    context(),
  );

  expect(outcome).toMatchObject({ delivered: true, output: { payload: final } });
  expect(seen).toHaveLength(2);
  expect(supplied.reserve).toHaveBeenCalledOnce();
  // The second segment resumed from the `interrupted` end the first drive wrote instead.
  expect(seen[1]?.resume).toBe('provider-session');
  expect(seen[1]?.prompt).toContain('every declared step');
  const noted = takeSessionSaveFailure('rec');
  expect(noted).toBeInstanceOf(SessionAnchorWriteError);
  expect((noted as Error).cause).toMatchObject({ message: 'check constraint refused' });
});
