// A model analysis end to end on fakes (_plans/cr-retro/run-analysis-service.md, 6.4, 6.5): a
// question asked, launched, answered by the Null agent through the engine and stored; a citation
// that does not resolve refused by the kind's gate; no slot free thrown back for the workflow's
// retry; anything else ending the analysis failed.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  FeatureHeadlessRunInput,
  FeatureHeadlessRuns,
} from '../../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import { createNullHost } from '../../../src/change-requests/core/structured-contract/index.js';
import { SubscriptionsUnavailableError } from '../../../src/models/core/domain/subscriptions/errors.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { analysisContractOf } from '../../../src/run-insights/core/run-analysis/kinds/contract.js';
import { defaultAnalysisKinds } from '../../../src/run-insights/core/run-analysis/kinds/index.js';
import { runQuestionKind } from '../../../src/run-insights/core/run-analysis/kinds/run-question.js';
import {
  AnalysisSlotBusyError,
  ModelAnalyst,
} from '../../../src/run-insights/core/run-analysis/model/model-analyst.js';
import {
  registerRunAnalysisReads,
  resetRunAnalysisReads,
} from '../../../src/run-insights/core/run-analysis/model/reads.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import type { RunCheckouts } from '../../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { specRunTools } from '../../_helpers/run-tools.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const logger = pino({ level: 'silent' });
const noop = (): void => {
  // the audit emitter of a run that emits nothing worth checking
};

const noCheckouts: RunCheckouts = {
  prepare: (analysisId) => Promise.resolve({ root: `/tmp/run-analysis/${analysisId}`, dirs: [] }),
  release: () => Promise.resolve(),
  lookOnlyCopy: () => ({
    open: () => Promise.reject(new Error('no copy here')),
    changes: () => Promise.reject(new Error('no copy here')),
    remove: () => Promise.resolve(),
  }),
  files: () => Promise.resolve(new Set(['src/a.ts'])),
  diff: () => Promise.resolve(''),
  sweep: () => Promise.resolve([]),
};

describe('a model analysis', () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let opened: FeatureHeadlessRunInput[];
  let runs: FeatureHeadlessRuns;
  let recordId: string;
  let crId: string;

  function analyst(
    over: Partial<ConstructorParameters<typeof ModelAnalyst>[0]> = {},
  ): ModelAnalyst {
    return new ModelAnalyst({
      analyses,
      findings: analyses,
      reads: {
        reader: records,
        catalog: records,
        findings: analyses,
        analyses: analyses,
        checkouts: noCheckouts,
        files: (repositoryId, sha) => noCheckouts.files(repositoryId, sha),
      },
      checkouts: noCheckouts,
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
      ...over,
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
    ({ recordId, crId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      repositoryId: 'repo-1',
      base: 'b0',
      attempts: [{ id: 'a1', activityType: 'developer', headAtStart: 'b0', deliveredSha: 'd1' }],
    }));
    registerRunAnalysisReads({
      reader: records,
      catalog: records,
      findings: analyses,
      analyses,
      checkouts: noCheckouts,
      files: (repositoryId, sha) => noCheckouts.files(repositoryId, sha),
    });
  });

  afterEach(() => {
    resetRunAnalysisReads();
  });

  it('is asked, launched off the path, answered by the Null agent and stored', async () => {
    const launched: string[] = [];
    const service = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry(),
      launcher: {
        launch: (id) => {
          launched.push(id);
          return Promise.resolve();
        },
      },
      kinds: defaultAnalysisKinds(),
      logger,
    });
    const asked = await service.ask({ crIds: [crId], as: 'final' }, 'Why did the developer fail?', {
      kind: 'person',
      sub: 'auth0|ada',
      customerId: CUSTOMER,
    });
    expect(asked).toMatchObject({
      state: 'queued',
      analyst: 'model',
      kind: 'run_question@1',
      recordIds: [recordId],
    });
    expect(launched).toEqual([asked.id]);

    const capturedCaps = { ...defaultHeadlessRunCaps(), maxFollowUps: 8 };
    expect(await analyst().run(asked.id, { caps: capturedCaps })).toBe('answered');
    expect(opened[0]?.caps).toEqual(capturedCaps);
    expect(opened[0]).toMatchObject({
      owner: { kind: 'feature', feature: 'run-analysis', id: asked.id, customerId: CUSTOMER },
      agentId: 'agent-null',
      subscription: { leaseKind: 'analysis' },
    });
    expect(await service.answerOf(asked.id)).toMatchObject({
      state: 'answered',
      answerText: expect.stringContaining('Why did the developer fail?'),
      evidence: [],
    });
    // Ended analyses are not run again.
    expect(await analyst().run(asked.id)).toBe('skipped');
  });

  // tokens-and-cost-everywhere 5.2: the run's route and cached count are stored with the rest of
  // its usage, so a retrospective splits the analysis's cost by how it actually ran.
  it('stores the run’s auth mode and cached input with its usage', async () => {
    runs = {
      open: (input) => {
        opened.push(input);
        return Promise.resolve({
          host: createNullHost('minimal'),
          usage: () => ({
            model: 'gpt-6.1-sol',
            harness: 'codex',
            tokensInput: 2000,
            tokensOutput: 200,
            costUsd: 0.3,
            subscription: null,
            authMode: 'subscription',
            tokensCachedInput: 1500,
          }),
          finish: () => Promise.resolve(),
        });
      },
    };
    const service = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry(),
      launcher: { launch: () => Promise.resolve() },
      kinds: defaultAnalysisKinds(),
      logger,
    });
    const asked = await service.ask({ crIds: [crId], as: 'final' }, 'What did it cost?', {
      kind: 'person',
      sub: 'auth0|ada',
      customerId: CUSTOMER,
    });
    expect(await analyst().run(asked.id)).toBe('answered');
    expect(await analyses.get(asked.id)).toMatchObject({
      costUsd: 0.3,
      tokensInput: 2000,
      authMode: 'subscription',
      tokensCachedInput: 1500,
    });
  });

  it('refuses a citation that does not resolve, and takes one that does', async () => {
    const contract = analysisContractOf(runQuestionKind);
    const ctx = await contract.buildGateContext({
      owner: { kind: 'feature', feature: 'run-analysis', id: 'an', customerId: CUSTOMER },
      workspace: { cwd: '/tmp', readOnlyDirs: [] },
      mergeDraft: () => Promise.resolve(),
      readDraft: () => Promise.resolve(null),
      priorOutputs: {},
      stepParameters: {
        analysisId: 'an',
        asker: { kind: 'person', sub: 'p', customerId: CUSTOMER },
        recordIds: [recordId],
        question: 'q',
      },
    });
    const good = {
      answer: 'x',
      confidence: 'high' as const,
      citations: [
        { kind: 'record' as const, attempt: 'a1#1' },
        { kind: 'record' as const, role: 'cr' },
        { kind: 'code' as const, commit: 'd1', path: 'src/a.ts' },
      ],
    };
    expect(contract.gate(good, ctx)).toBeNull();
    const bad = {
      ...good,
      citations: [
        { kind: 'record' as const, attempt: 'nope#1' },
        { kind: 'code' as const, commit: 'not-in-record', path: 'src/a.ts' },
        { kind: 'code' as const, commit: 'd1', path: 'src/missing.ts' },
      ],
    };
    expect(contract.gate(bad, ctx)).toBe(
      [
        'citations[0]: no attempt "nope#1" in the record',
        'citations[1]: commit not-in-record is not one the record names',
        'citations[2]: src/missing.ts does not exist at d1',
      ].join('\n'),
    );
    // Each problem under its rule's code (design-review-convergence 1.1).
    expect(contract.gateFindings?.(bad, ctx).map((finding) => finding.code)).toEqual([
      'record_attempt_unknown',
      'code_commit_unknown',
      'code_path_missing',
    ]);
    expect(contract.gateFindings?.(good, ctx)).toEqual([]);
  });

  it('throws "no slot free" back for the workflow to retry, and fails on anything else', async () => {
    const service = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry(),
      launcher: { launch: () => Promise.resolve() },
      kinds: defaultAnalysisKinds(),
      logger,
    });
    const person = { kind: 'person', sub: 'p', customerId: CUSTOMER } as const;
    const busy = await service.ask({ recordIds: [recordId] }, 'q', person);
    runs = { open: () => Promise.reject(new SubscriptionsUnavailableError('all_busy', [])) };
    await expect(analyst().run(busy.id)).rejects.toBeInstanceOf(AnalysisSlotBusyError);
    expect((await service.answerOf(busy.id))?.state).toBe('running');

    const broken = await service.ask({ recordIds: [recordId] }, 'q', person);
    runs = { open: () => Promise.reject(new Error('agent gone')) };
    expect(await analyst().run(broken.id)).toBe('failed');
    expect(await service.answerOf(broken.id)).toMatchObject({
      state: 'failed',
      error: 'agent gone',
    });

    const unassigned = await service.ask({ recordIds: [recordId] }, 'q', person);
    expect(await analyst({ agentFor: () => Promise.resolve(null) }).run(unassigned.id)).toBe(
      'failed',
    );
    expect((await service.answerOf(unassigned.id))?.error).toMatch(/no agent is assigned/);
  });

  it('ends an analysis that could not be launched', async () => {
    const service = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: new CheckRegistry(),
      launcher: { launch: () => Promise.reject(new Error('temporal down')) },
      kinds: defaultAnalysisKinds(),
      logger,
    });
    const asked = await service.ask({ recordIds: [recordId] }, 'q', {
      kind: 'operator',
      sub: 'op',
    });
    expect(asked).toMatchObject({ state: 'failed', error: 'not started: temporal down' });
  });
});

// A code citation through the one citation reader (_plans/one-citation-reader-and-shared-helpers.md,
// 4.7): looked up in the commit's files, its path normalised; a commit the clone does not have is
// not checked — accepted, never refused (D17).
describe('a code citation, at a commit', () => {
  const contract = analysisContractOf(runQuestionKind);
  const CLONED = 'c1';
  const LOST = 'c2';
  const ctx = {
    question: 'q',
    defaultRecordId: 'record-1',
    records: new Map([
      [
        'record-1',
        {
          repositoryId: 'repo-1',
          roles: new Set(['cr']),
          attempts: new Set<string>(),
          sessions: new Set<string>(),
          commits: new Set([CLONED, LOST]),
          files: new Map<string, ReadonlySet<string> | null>([
            [CLONED, new Set(['src/a.ts', 'src/feature/index.ts'])],
            [LOST, null],
          ]),
        },
      ],
    ]),
  };
  const codes = (commit: string, path: string): string[] =>
    (
      contract.gateFindings?.(
        { answer: 'x', confidence: 'high', citations: [{ kind: 'code', commit, path }] },
        ctx,
      ) ?? []
    ).map((finding) => finding.code);

  it('accepts a commit the clone does not have (D17)', () => {
    expect(codes(LOST, 'src/a.ts')).toEqual([]);
    expect(codes(LOST, 'src/missing.ts')).toEqual([]);
  });

  it('refuses a file missing at a commit the clone has', () => {
    expect(codes(CLONED, 'src/missing.ts')).toEqual(['code_path_missing']);
    expect(codes(CLONED, '/src/a.ts')).toEqual(['code_path_missing']);
    expect(codes(CLONED, '../src/a.ts')).toEqual(['code_path_missing']);
  });

  it('reads the path normalised, and a directory by the files under it', () => {
    expect(codes(CLONED, './src/a.ts')).toEqual([]);
    expect(codes(CLONED, String.raw`src\a.ts`)).toEqual([]);
    expect(codes(CLONED, 'src/feature/')).toEqual([]);
  });

  it('still refuses a commit the record does not name', () => {
    expect(codes('elsewhere', 'src/a.ts')).toEqual(['code_commit_unknown']);
  });
});
