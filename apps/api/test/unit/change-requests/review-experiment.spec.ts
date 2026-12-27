import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import {
  HeadlessRunError,
  type RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { reviewEvidenceStore } from '../../../src/change-requests/core/doer-flows/doer-review-and-do/evidence-store.js';
import {
  collectObservations,
  type EvidenceRun,
  firstReviewDelivery,
  observationOf,
} from '../../../src/change-requests/core/doer-flows/doer-review-and-do/observations.js';
import type { ReviewEvidenceSummary } from '../../../src/change-requests/core/domain/review-evidence.js';
import { FakeAskSandbox } from '../../../src/change-requests/core/ports/__fakes__/FakeAskWorkspace.js';
import {
  registerAskSandbox,
  resetAskWorkspace,
} from '../../../src/change-requests/core/ports/AskWorkspace.port.js';
import {
  registerChangeRequestService,
  resetChangeRequestService,
} from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import {
  registerCrRunTools,
  resetCrRunTools,
} from '../../../src/change-requests/core/run-tools/registry.js';
import { CrStoreEvidence } from '../../../src/change-requests/core/state/cr-store-evidence.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { gatherExperiments } from '../../../src/change-requests/infrastructure/agents/execution/review-experiment.js';
import { runToolTable } from '../../../src/infrastructure/run-tools.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import { resetSubscriptionMetrics } from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import type { ChangeRequest } from '../../../src/shared/core/domain/types.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';
import { createInMemoryStore, fakeUuid } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { verifierAgent } from '../../_helpers/claim-verifier-agent.js';
import { developerContext } from '../../_helpers/developer-prompt-context.js';
import { readOnlyToolContext } from '../../_helpers/session-tool-context.js';

const noop = (): undefined => undefined;
const snapshot = { head: 'head', tree: 'tree' };
const source = { ...snapshot, pins: { other: 'pinned' } };
const reviewed = { level: 'detailed_design', recordId: 'first' };
const flowTurn = {
  flow: 'doer-review-and-do' as const,
  turn: 1,
  producer: 'detailed_design',
  reviewer: 'review',
  assignment: 'review',
  role: 'review' as const,
};
async function fixture() {
  const store = createInMemoryStore();
  const crs = new FakeChangeRequestService(store);
  let changeRequestId = '';
  const crStore = new FakeCrStore(store);
  const evidence = new CrStoreEvidence(() => crStore);
  const summaries: ReviewEvidenceSummary[] = [];
  const run = vi.fn(
    (): Promise<EvidenceRun> =>
      Promise.resolve({
        state: 'observed',
        summary: 'claim c1 holds',
        agentSessionId: 'session',
        calls: [{ result: { snapshot, output: 'example' } }],
      }),
  );
  const repositoryId = fakeUuid();
  const now = new Date();
  store.repositories.set(repositoryId, {
    id: repositoryId,
    projectId: fakeUuid(),
    name: 'fixture',
    description: null,
    repoUrl: 'file:///fixture.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  const created = await crs.create({
    repositoryId,
    title: 'evidence',
    requirements: 'test',
  });
  changeRequestId = created.id;
  const generation = (await crStore.read(changeRequestId))?.generation ?? 0;
  return {
    evidence,
    crStore,
    changeRequestId,
    summaries,
    input: {
      store: reviewEvidenceStore(changeRequestId, generation, evidence),
      writer: {
        saveReviewEvidence: (_id: string, summary: ReviewEvidenceSummary) => {
          summaries.push(summary);
          return Promise.resolve();
        },
      },
      run,
      deliveryId: 'first',
      recordId: 'original',
      source: () => Promise.resolve(source),
    },
    run,
  };
}
beforeAll(() => {
  registerActivityContracts();
});
afterEach(() => {
  resetAgentTraceRepository();
  resetSessionTracker();
  resetAskWorkspace();
  resetChangeRequestService();
  resetCrRunTools();
  resetGitService();
  resetSubscriptionLogins();
  resetSubscriptionMetrics();
});
describe('independent review evidence', () => {
  it('limits the extra session to first combined detailed review', () => {
    expect(firstReviewDelivery({ reviewed })).toBeUndefined();
    expect(firstReviewDelivery({ flowTurn, reviewed })).toBe('first');
    expect(firstReviewDelivery({ flowTurn: { ...flowTurn, turn: 2 }, reviewed })).toBeUndefined();
    expect(
      firstReviewDelivery({ flowTurn: { ...flowTurn, producer: 'solution_architect' }, reviewed }),
    ).toBeUndefined();
    expect(
      firstReviewDelivery({
        flowTurn: { ...flowTurn, role: 'publish', revisionId: 'revision' },
        reviewed,
      }),
    ).toBeUndefined();
  });

  it('claims once before dispatch and reuses on a concurrent retry or a new question attempt', async () => {
    const f = await fixture();
    const both = await Promise.all([collectObservations(f.input), collectObservations(f.input)]);
    const initial = both.find((text) => text.includes('example'));
    expect(initial).toBeDefined();
    expect(f.run).toHaveBeenCalledTimes(1);
    const resume = { ...f.input, recordId: 'answer' };
    expect(await collectObservations(resume)).toBe(initial);
    expect(f.summaries.at(-1)).toMatchObject({
      state: 'observed',
      deliveryId: 'first',
      source,
      agentSessionId: 'session',
      experiments: 1,
      summary: 'claim c1 holds',
    });
    expect(JSON.stringify(f.summaries)).not.toContain('example');
    expect(
      await collectObservations({
        ...resume,
        source: () => Promise.resolve({ ...source, pins: { other: 'moved' } }),
      }),
    ).toContain('stale');
    expect(
      await collectObservations({
        ...resume,
        source: () => Promise.resolve({ ...source, tree: 'changed' }),
      }),
    ).toContain('stale');
    expect(f.summaries.at(-1)?.state).toBe('stale');
    expect(f.run).toHaveBeenCalledTimes(1);
  });

  it('saves only under the claim that won', async () => {
    const f = await fixture();
    const store = f.input.store;
    const won = await store.claim('first', 'original');
    expect(won).not.toBeNull();
    expect(await store.claim('first', 'original')).toBeNull();
    expect(await store.claim('first', 'other')).toBeNull();
    await expect(store.save('first', 'not-the-claim', { state: 'observed' })).rejects.toThrow(
      'only by the claim',
    );
    expect(await store.held('first')).toEqual({ claimed: true, evidenceId: null, body: null });
    const id = await store.save('first', won ?? '', { state: 'observed', calls: [] });
    expect(await store.held('first')).toMatchObject({ claimed: true, evidenceId: id });
    expect(await store.held('second')).toEqual({ claimed: false, evidenceId: null, body: null });
  });

  it('never pays again after an interruption', async () => {
    const f = await fixture();
    f.run.mockRejectedValueOnce(new Error('cancelled'));
    await expect(collectObservations(f.input)).rejects.toThrow('cancelled');
    expect(await collectObservations(f.input)).toContain('interrupted');
    expect(await collectObservations({ ...f.input, recordId: 'retry' })).toContain('interrupted');
    expect(f.summaries.at(-1)).toMatchObject({ state: 'interrupted', evidenceId: null });
    expect(f.run).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unavailable', 'No verifier is assigned.', 'unverified'],
    ['timeout', 'The run passed its deadline.', 'out of time'],
  ] as const)('records a run that ended %s once, with its reason, and shows it again on resume', async (state, reason, said) => {
    const f = await fixture();
    f.run.mockResolvedValueOnce({ state, calls: [], reason });
    const first = await collectObservations(f.input);
    expect(first).toContain(said);
    expect(first).toContain(reason);
    expect(await collectObservations({ ...f.input, recordId: 'resume' })).toBe(first);
    expect(f.summaries.at(-1)).toMatchObject({ state, summary: reason, experiments: 0 });
    expect(f.run).toHaveBeenCalledTimes(1);
  });

  it('withholds output from an unmatched sandbox or a missing test, and shows a passing probe as data', () => {
    const data = { state: 'observed', source, summary: 'claim', calls: [] };
    expect(observationOf(data, source)).toMatchObject({ state: 'observed' });
    expect(observationOf(data, source).text).toContain('untested');
    const unmatched = observationOf(
      {
        ...data,
        calls: [{ result: { snapshot: { ...snapshot, tree: 'dirty' }, output: 'different' } }],
      },
      source,
    );
    expect(unmatched.state).toBe('stale');
    expect(unmatched.text).not.toContain('different');
    const passing = observationOf(
      { ...data, calls: [{ result: { snapshot, exitCode: 0, output: 'size stayed 1' } }] },
      source,
    );
    expect(passing.text).toContain('size stayed 1');
    expect(passing.text).toContain('A passing test can still show a defect');
    expect(observationOf(null, source).state).toBe('interrupted');
  });

  it.each([
    0, 1,
  ])('shows real tool output for the same quoted source, exit %i', async (exitCode) => {
    const store = createInMemoryStore();
    const sandbox = new FakeAskSandbox();
    sandbox.next = {
      ...sandbox.next,
      snapshot,
      exitCode,
      output: exitCode ? 'expected 2, observed 1' : 'observed 2',
    };
    const cr = { id: fakeUuid(), repositoryId: fakeUuid() } as ChangeRequest;
    store.changeRequests.set(cr.id, cr);
    registerChangeRequestService(new FakeChangeRequestService(store));
    registerCrRunTools(runToolTable());
    registerAskSandbox(sandbox);
    const context = developerContext({
      changeRequestId: cr.id,
      repositoryId: cr.repositoryId,
      activityRecordId: fakeUuid(),
      activityType: 'detailed_design_review_l3',
      reviewAndDoProducer: 'detailed_design',
      priorOutputs: {
        detailed_design: {
          payload: { claims: [{ id: 'c1', statement: 'append increases size' }] },
          documentConformance: [{ documentId: 'store-rule' }],
        },
        other: { summary: 'withheld details' },
      },
    });
    const files = {
      listWorking: () => Promise.resolve(['store.ts']),
      readWorking: () => Promise.resolve('append(value)'),
    };
    const agent = verifierAgent({
      subscriptionFallbacks: [{ profile: 'headless-claude-opus-5-6', effort: 'medium' }],
    });
    const exec = vi.fn(async (params: RunParams) => {
      const tool = params.sessionTools?.tools.find((t) => t.name === 'run_experiment');
      if (!tool) throw new Error('missing experiment');
      await tool.handler(
        {
          specPath: 'src/store.spec.ts',
          edits: [{ path: 'src/store.spec.ts', content: 'verifySize()' }],
        },
        readOnlyToolContext(),
      );
      return { ...noRun(), finalText: 'Tested c1' };
    });
    const git = new FakeGitService(store);
    registerGitService(git);
    await git.createWorktree(cr.repositoryId, cr.id, 'feature', 'main');
    const pool = new FakeSubscriptionStore(() => new Date());
    await pool.ensure(['codex', 'claude_code']);
    const primary = exitCode === 0;
    registerSubscriptionLogin('codex', { hasLogin: () => Promise.resolve(primary) });
    registerSubscriptionLogin('claude_code', { hasLogin: () => Promise.resolve(true) });
    const gate = new SubscriptionGate({
      harness: 'codex',
      runner: { run: exec },
      runners: () => new Map([['claude_code', { run: exec }]]),
      store: () => pool,
      logger: { info: noop, warn: noop },
      beat: noop,
      slotWaitMs: 0,
    });
    const run = () => gatherExperiments(context, agent, files, () => gate);
    const before = userMessageSections(context);
    registerSessionTracker(new FakeSessionTracker(store));
    registerAgentTraceRepository(new FakeAgentTraceRepository());
    const f = await fixture();
    const reviewExperiment = await collectObservations({ ...f.input, run });
    const sessions = [...store.agentSessions.values()].filter(
      (row) => row.activityRecordId === context.activityRecordId,
    );
    expect(sessions).toHaveLength(1);
    expect(sessions.at(-1)).toMatchObject({
      agentId: agent.id,
      status: 'success',
      metadata: { purpose: 'review_evidence' },
    });
    expect(f.summaries.at(-1)).toMatchObject({
      state: 'observed',
      agentSessionId: sessions.at(-1)?.id,
      experiments: 1,
      summary: 'Tested c1',
    });
    const body = (await f.input.store.held('first')).body;
    expect(Object.keys(body ?? {}).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'agentSessionId',
      'calls',
      'deliveryId',
      'source',
      'state',
      'summary',
    ]);
    const after = userMessageSections({ ...context, reviewExperiment });
    expect(after.filter((s) => s.name !== 'review_experiment')).toEqual(before);
    expect(after.find((s) => s.name === 'review_experiment')?.text).toContain(sandbox.next.output);
    expect(reviewExperiment).toContain('verifySize()');
    expect(sandbox.calls[0]).toMatchObject({
      conversationId: context.activityRecordId,
      changeRequestId: cr.id,
    });
    const params = exec.mock.calls[0]?.[0];
    expect(params?.prompt).toContain('append increases size');
    expect(params?.prompt).toContain('store-rule');
    expect(params?.prompt).not.toContain('withheld details');
    expect(params?.sessionTools?.tools.map((t) => t.name)).toEqual([
      'list_files',
      'search_files',
      'read_file',
      'run_experiment',
    ]);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(git.lookOnlyCopiesRemoved).toEqual(primary ? [params?.cwd] : []);
    if (primary) expect(params?.lookOnly).toBe('checked');
    expect(params).toMatchObject({
      model: primary ? agent.model : 'claude-opus-5-6',
      effort: 'medium',
      tools: [],
      settingSources: [],
    });
    expect(
      userMessageSections({ ...context, reviewAndDoProducer: 'classic', reviewExperiment }).some(
        (s) => s.name === 'review_experiment',
      ),
    ).toBe(false);
  });
  it('files a verifier run that died as its own failed session, its spend kept and its price unknown, and reports the check unavailable', async () => {
    const store = createInMemoryStore();
    registerCrRunTools(runToolTable());
    registerSessionTracker(new FakeSessionTracker(store));
    registerAgentTraceRepository(new FakeAgentTraceRepository());
    const context = developerContext({
      changeRequestId: fakeUuid(),
      repositoryId: fakeUuid(),
      activityRecordId: fakeUuid(),
      activityType: 'detailed_design_review_l3',
      reviewAndDoProducer: 'detailed_design',
      priorOutputs: { detailed_design: { payload: { claims: [] } } },
    });
    const agent = verifierAgent({ subscriptionFallbacks: [] });
    const partial = {
      ...noRun(),
      model: agent.model ?? '',
      usage: { inputTokens: 40, outputTokens: 2, totalTokens: 42 },
      totalCostUsd: null,
    };
    const files = {
      listWorking: () => Promise.resolve([]),
      readWorking: () => Promise.resolve(null),
    };
    const ran = await gatherExperiments(context, agent, files, () => ({
      run: () => Promise.reject(new HeadlessRunError(new Error('provider is away'), partial)),
    }));
    expect(ran).toMatchObject({ state: 'unavailable', calls: [], reason: 'provider is away' });
    const [session] = [...store.agentSessions.values()];
    expect(ran.agentSessionId).toBe(session?.id);
    expect(session).toMatchObject({
      activityRecordId: context.activityRecordId,
      agentId: agent.id,
      status: 'failed',
      tokensInput: 40,
      tokensOutput: 2,
      apiCostUsd: null,
      errorMessage: 'provider is away',
      metadata: { purpose: 'review_evidence' },
    });
    expect(store.agentSessions.size).toBe(1);
    const sandbox = new FakeAskSandbox();
    sandbox.failure = new Error('the sandbox runtime is not running');
    registerAskSandbox(sandbox);
    const cr = { id: context.changeRequestId, repositoryId: context.repositoryId } as ChangeRequest;
    store.changeRequests.set(cr.id, cr);
    registerChangeRequestService(new FakeChangeRequestService(store));
    const noRuntime = await gatherExperiments(context, agent, files, () => ({
      run: async (params: RunParams) => {
        const tool = params.sessionTools?.tools.find((t) => t.name === 'run_experiment');
        await tool?.handler({ specPath: 'src/a.spec.ts' }, readOnlyToolContext()).catch(noop);
        return { ...noRun(), finalText: 'The experiment could not run.' };
      },
    }));
    expect(noRuntime).toMatchObject({
      state: 'unavailable',
      calls: [],
      reason: 'the sandbox runtime is not running',
      summary: 'The experiment could not run.',
    });
    expect(store.agentSessions.size).toBe(2);
    const person = await gatherExperiments(context, { ...agent, type: 'human' }, files);
    expect(person).toEqual({
      state: 'unavailable',
      calls: [],
      reason: 'The verifier assignment is not a headless agent.',
    });
    expect(store.agentSessions.size).toBe(2);
  });
});
