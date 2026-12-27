// A pipeline step's question about runs (_plans/cr-retro/run-analysis-service.md, 8.2): asked as
// the step over records that already exist, admitted with zero wait on an `analysis` lease, and
// answered "unavailable now" at once with none free — the question stored `unavailable`; cut off
// at its cap; offered as `ask_about_runs` only to a contract that asks, and only when wired.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionToolContext } from '../../../src/agent-execution/core/ports/session-tools.js';
import { solutionDesignContract } from '../../../src/change-requests/core/activities/solution-design/contract.js';
import type {
  FeatureHeadlessRunInput,
  FeatureHeadlessRuns,
} from '../../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import {
  ASK_ABOUT_RUNS_TOOL,
  withRunQuestions,
} from '../../../src/change-requests/core/structured-contract/ask-about-runs.js';
import type { ComposedContractSession } from '../../../src/change-requests/core/structured-contract/build-config.js';
import { createNullHost } from '../../../src/change-requests/core/structured-contract/index.js';
import { SubscriptionsUnavailableError } from '../../../src/models/core/domain/subscriptions/errors.js';
import {
  type RunQuestions,
  registerRunQuestions,
  resetRunQuestions,
  runQuestionsPort,
} from '../../../src/run-insights/core/ports/RunQuestions.port.js';
import { defaultAnalysisKinds } from '../../../src/run-insights/core/run-analysis/kinds/index.js';
import { ModelAnalyst } from '../../../src/run-insights/core/run-analysis/model/model-analyst.js';
import {
  registerRunAnalysisReads,
  resetRunAnalysisReads,
} from '../../../src/run-insights/core/run-analysis/model/reads.js';
import { StepRunQuestions } from '../../../src/run-insights/core/run-analysis/model/step-questions.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import type { RunCheckouts } from '../../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { specRunTools } from '../../_helpers/run-tools.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const logger = pino({ level: 'silent' });
const noop = (): void => {
  // the audit emitter of a run that emits nothing worth checking
};

const checkouts: RunCheckouts = {
  prepare: (analysisId) => Promise.resolve({ root: `/tmp/run-analysis/${analysisId}`, dirs: [] }),
  release: () => Promise.resolve(),
  lookOnlyCopy: () => ({
    open: () => Promise.reject(new Error('no copy here')),
    changes: () => Promise.reject(new Error('no copy here')),
    remove: () => Promise.resolve(),
  }),
  files: () => Promise.resolve(new Set<string>()),
  diff: () => Promise.resolve(''),
  sweep: () => Promise.resolve([]),
};

const fromIntake = (customerId: string) => ({
  feature: 'cr_intake',
  customerId,
  question: 'What went wrong here before?',
});

describe("a step's question about runs", () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let opened: FeatureHeadlessRunInput[];
  let runs: FeatureHeadlessRuns;
  let crId: string;

  function questions(capMs?: number): StepRunQuestions {
    const analyst = new ModelAnalyst({
      analyses,
      findings: analyses,
      reads: {
        reader: records,
        catalog: records,
        findings: analyses,
        analyses: analyses,
        checkouts,
        files: () => Promise.resolve(null),
      },
      checkouts,
      kinds: defaultAnalysisKinds(),
      featureRuns: () => runs,
      agentFor: () => Promise.resolve('agent-null'),
      engine: () => ({
        ...specRunTools(),
        persister: {} as never,
        comments: {} as never,
        audit: { emit: noop },
      }),
      rogoSource: null,
      logger,
    });
    return new StepRunQuestions({
      analyses,
      catalog: records,
      analyst: () => analyst,
      repositoryOf: (id) => Promise.resolve(id === crId || id === 'cr-new' ? 'repo-1' : null),
      customerOf: () => Promise.resolve(CUSTOMER),
      ...(capMs !== undefined && { capMs }),
      logger,
    });
  }

  beforeEach(async () => {
    records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    opened = [];
    runs = {
      open: (input) => {
        opened.push(input);
        return Promise.resolve({
          host: createNullHost('minimal'),
          usage: () => null,
          finish: () => Promise.resolve(),
        });
      },
    };
    ({ crId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      repositoryId: 'repo-1',
      attempts: [{ id: 'a1', activityType: 'developer' }],
    }));
    // Another customer's run on a repository of the same id is never read.
    await writeFixtureRecord(records, { customerId: OTHER, repositoryId: 'repo-1' });
    registerRunAnalysisReads({
      reader: records,
      catalog: records,
      findings: analyses,
      analyses,
      checkouts,
      files: () => Promise.resolve(null),
    });
  });

  afterEach(() => {
    resetRunAnalysisReads();
    resetRunQuestions();
  });

  const ask = (over: { changeRequestId?: string; scope?: 'this_cr' | 'repository' } = {}) => ({
    changeRequestId: over.changeRequestId ?? crId,
    activityRecordId: 'step-1',
    question: 'Why was the developer sent back?',
    scope: over.scope ?? 'this_cr',
  });

  it('is answered as the step, admitted once with zero wait on an analysis lease', async () => {
    const answer = await questions().ask(ask());
    expect(answer).toMatchObject({
      state: 'answered',
      answer: expect.stringContaining('Why was the developer sent back?'),
    });
    expect(opened[0]?.subscription).toMatchObject({ leaseKind: 'analysis', slotWaitMs: 0 });
    expect(opened[0]?.signal).toBeInstanceOf(AbortSignal);
    const [stored] = await analyses.list({ limit: 10 });
    expect(stored).toMatchObject({
      asker: { kind: 'step', activityRecordId: 'step-1', customerId: CUSTOMER },
      customerId: CUSTOMER,
      state: 'answered',
    });
  });

  it('answers "unavailable now" at once with no slot free, and stores the question', async () => {
    runs = { open: () => Promise.reject(new SubscriptionsUnavailableError('all_busy', [])) };
    const answer = await questions().ask(ask());
    expect(answer).toMatchObject({ state: 'unavailable', reason: 'no analysis slot is free' });
    const [stored] = await analyses.list({ limit: 10 });
    expect(stored).toMatchObject({
      state: 'unavailable',
      question: 'Why was the developer sent back?',
      error: 'no analysis slot is free',
    });
  });

  it('is cut off at its cap', async () => {
    runs = {
      open: (input) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    };
    const answer = await questions(20).ask(ask());
    expect(answer).toMatchObject({ state: 'failed', reason: 'no answer within 0 s' });
    expect((await analyses.list({ limit: 10 }))[0]?.state).toBe('failed');
  });

  it("reads only records that exist, inside the CR's customer", async () => {
    expect(await questions().ask(ask({ changeRequestId: 'cr-new' }))).toEqual({
      state: 'failed',
      analysisId: null,
      reason: 'this change request has no run record yet',
    });
    expect(await analyses.list({ limit: 10 })).toEqual([]);

    expect(await questions().ask(ask({ scope: 'repository' }))).toMatchObject({
      state: 'answered',
    });
    const [stored] = await analyses.list({ limit: 10 });
    expect(stored?.recordIds).toHaveLength(1);
  });

  it("answers an intake over its own customer's finished runs", async () => {
    expect(await questions().ask(fromIntake(CUSTOMER))).toMatchObject({ state: 'answered' });
    const [stored] = await analyses.list({ limit: 10 });
    expect(stored).toMatchObject({
      asker: { kind: 'service', name: 'cr_intake', customerId: CUSTOMER },
      customerId: CUSTOMER,
    });
    expect(await questions().ask(fromIntake('00000000-0000-4000-8000-0000000000ff'))).toMatchObject(
      {
        state: 'failed',
        reason: 'no change request here has a finished run yet',
      },
    );
  });
});

describe('ask_about_runs on a session', () => {
  const session = {
    sessionTools: { serverName: 'rogo_solution_design', tools: [] },
    allowedTools: ['Read'],
  } as unknown as ComposedContractSession<unknown, unknown>;
  const run = { changeRequestId: 'cr-1', activityRecordId: 'step-1' };
  const unavailable: RunQuestions = {
    ask: () => Promise.resolve({ state: 'unavailable', analysisId: 'an-1', reason: 'no slot' }),
  };

  afterEach(() => {
    resetRunQuestions();
  });

  it('is offered to a contract that asks, only when the questions are wired', async () => {
    expect(solutionDesignContract.asksAboutRuns).toBe(true);
    expect(runQuestionsPort()).toEqual({});
    registerRunQuestions(unavailable);
    const { runQuestions } = runQuestionsPort();

    const offered = withRunQuestions(session, solutionDesignContract, runQuestions, run);
    expect(offered.sessionTools.tools.map((t) => t.name)).toEqual([ASK_ABOUT_RUNS_TOOL]);
    expect(offered.allowedTools).toEqual(['Read', 'mcp__rogo_solution_design__ask_about_runs']);
    const tool = offered.sessionTools.tools[0];
    expect(await tool?.handler({ question: 'q' }, { callId: 'c1' } as SessionToolContext)).toEqual({
      unavailable: true,
      reason: 'unavailable now: no slot',
    });

    expect(withRunQuestions(session, solutionDesignContract, undefined, run)).toBe(session);
    expect(withRunQuestions(session, { serverName: 'x' }, runQuestions, run)).toBe(session);
  });
});
