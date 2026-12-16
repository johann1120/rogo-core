// An analysis no customer owns (_plans/tech-debt-from-retros/top-improvements-tool.md, 2.5): an
// operator's read across customers, asked by a service with no customer. It stores no customer and
// no change request; any other asker is refused; the analyst runs it on the global agent, outside
// every CR's frame (its log lines name no change request), accounting the run to the first
// record's customer only. Reads by a person or a System of that customer: analysis-owner.int.spec.ts.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { globalAgentFor } from '../../../src/agent-execution/core/assignments/global-agent.js';
import {
  type IActivityAssignmentService,
  registerActivityAssignmentService,
  resetActivityAssignmentService,
} from '../../../src/agent-execution/core/ports/ActivityAssignmentService.port.js';
import type {
  FeatureHeadlessRunInput,
  FeatureHeadlessRuns,
} from '../../../src/change-requests/core/ports/FeatureHeadlessRuns.port.js';
import { createNullHost } from '../../../src/change-requests/core/structured-contract/index.js';
import { currentRunIds } from '../../../src/run-context.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import type { Asker } from '../../../src/run-insights/core/run-analysis/domain/asker.js';
import { defaultAnalysisKinds } from '../../../src/run-insights/core/run-analysis/kinds/index.js';
import {
  isOwnerless,
  ModelAnalyst,
} from '../../../src/run-insights/core/run-analysis/model/model-analyst.js';
import {
  registerRunAnalysisReads,
  resetRunAnalysisReads,
} from '../../../src/run-insights/core/run-analysis/model/reads.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import type { RunCheckouts } from '../../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import {
  OwnerRefusedError,
  RunAnalysisService,
} from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import type { ActivityAgent } from '../../../src/shared/core/domain/types/agents.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { specRunTools } from '../../_helpers/run-tools.js';

const CUSTOMER_A = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER_B = '00000000-0000-4000-8000-0000000000b1';
const logger = pino({ level: 'silent' });
const noop = (): void => {
  // the audit emitter of a run that emits nothing worth checking
};
const SERVICE: Asker = { kind: 'service', name: 'improvement-suggestions' };

const noCheckouts: RunCheckouts = {
  prepare: (analysisId) => Promise.resolve({ root: `/tmp/run-analysis/${analysisId}`, dirs: [] }),
  release: () => Promise.resolve(),
  lookOnlyCopy: () => ({
    open: () => Promise.reject(new Error('no copy here')),
    changes: () => Promise.reject(new Error('no copy here')),
    remove: () => Promise.resolve(),
  }),
  files: () => Promise.resolve(null),
  diff: () => Promise.resolve(''),
  sweep: () => Promise.resolve([]),
};

describe('an analysis no customer owns', () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let service: RunAnalysisService;
  let recordA: string;
  let recordB: string;
  let crA: string;

  beforeEach(async () => {
    records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    ({ recordId: recordA, crId: crA } = await writeFixtureRecord(records, {
      customerId: CUSTOMER_A,
      repositoryId: 'repo-a',
      attempts: [{ id: 'a1', activityType: 'developer' }],
    }));
    ({ recordId: recordB } = await writeFixtureRecord(records, {
      customerId: CUSTOMER_B,
      repositoryId: 'repo-b',
      attempts: [{ id: 'b1', activityType: 'developer' }],
    }));
    service = new RunAnalysisService({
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
    registerRunAnalysisReads({
      reader: records,
      catalog: records,
      findings: analyses,
      analyses,
      checkouts: noCheckouts,
      files: () => Promise.resolve(null),
    });
  });

  afterEach(() => {
    resetRunAnalysisReads();
  });

  it('stores no customer and no change request, across customers', async () => {
    const asked = await service.ask({ recordIds: [recordA, recordB] }, 'q', SERVICE, {
      owner: 'none',
    });
    expect(asked).toMatchObject({
      customerId: null,
      changeRequestId: null,
      recordIds: [recordA, recordB],
      state: 'queued',
    });
    expect(isOwnerless(asked)).toBe(true);
    // Without it, the first record's customer and CR own the analysis, as before.
    const owned = await service.ask({ recordIds: [recordA, recordB] }, 'q', SERVICE);
    expect(owned).toMatchObject({ customerId: CUSTOMER_A, changeRequestId: crA });
    expect(isOwnerless(owned)).toBe(false);
  });

  it('is refused to every asker but a service with no customer', async () => {
    const refused: Asker[] = [
      { kind: 'person', sub: 'auth0|ada', customerId: CUSTOMER_A },
      { kind: 'system', systemId: 's1', customerId: CUSTOMER_A },
      { kind: 'step', activityRecordId: 'ar1', customerId: CUSTOMER_A },
      { kind: 'service', name: 'pinned', customerId: CUSTOMER_A },
      { kind: 'operator', sub: 'op' },
    ];
    for (const asker of refused) {
      await expect(
        service.ask({ recordIds: [recordA] }, 'q', asker, { owner: 'none' }),
      ).rejects.toBeInstanceOf(OwnerRefusedError);
    }
    expect(await analyses.list({})).toEqual([]);
  });

  it('runs on the global agent outside every CR frame, accounted to the first record’s customer', async () => {
    const opened: { input: FeatureHeadlessRunInput; changeRequestId: unknown }[] = [];
    const runs: FeatureHeadlessRuns = {
      open: (input) => {
        opened.push({ input, changeRequestId: currentRunIds().changeRequestId });
        return Promise.resolve({
          host: createNullHost('minimal'),
          usage: () => null,
          finish: () => Promise.resolve(),
        });
      },
    };
    const agentsAskedFor: (string | null)[] = [];
    const analyst = new ModelAnalyst({
      analyses,
      findings: analyses,
      reads: {
        reader: records,
        catalog: records,
        findings: analyses,
        analyses,
        checkouts: noCheckouts,
        files: () => Promise.resolve(null),
      },
      checkouts: noCheckouts,
      kinds: defaultAnalysisKinds(),
      featureRuns: () => runs,
      agentFor: (repositoryId) => {
        agentsAskedFor.push(repositoryId);
        return Promise.resolve('agent-null');
      },
      engine: () => ({
        ...specRunTools(),
        persister: {} as never,
        comments: {} as never,
        audit: { emit: noop },
      }),
      rogoSource: null,
      logger,
    });

    const ownerless = await service.ask({ recordIds: [recordA, recordB] }, 'q', SERVICE, {
      owner: 'none',
    });
    expect(await analyst.run(ownerless.id)).toBe('answered');
    expect(agentsAskedFor).toEqual([null]);
    expect(opened[0]?.input).toMatchObject({
      repositoryId: null,
      owner: { feature: 'run-analysis', id: ownerless.id, customerId: CUSTOMER_A },
    });
    expect(opened[0]?.changeRequestId).toBeUndefined();
    // Its answer still names no owner.
    expect(await service.answerOf(ownerless.id)).toMatchObject({
      state: 'answered',
      customerId: null,
      changeRequestId: null,
    });

    // An owned one runs on its first record's repository, in its CR's frame.
    const owned = await service.ask({ recordIds: [recordA] }, 'q', SERVICE);
    expect(await analyst.run(owned.id)).toBe('answered');
    expect(agentsAskedFor.at(-1)).toBe('repo-a');
    expect(opened.at(-1)?.input.repositoryId).toBe('repo-a');
    expect(opened.at(-1)?.changeRequestId).toBe(crA);
  });
});

const assignment = (over: Partial<ActivityAgent>): ActivityAgent => ({
  id: crypto.randomUUID(),
  activityType: 'run_analysis',
  agentId: 'agent-global',
  scopeLevel: 'global',
  scopeId: null,
  assuranceLevel: null,
  source: 'operator',
  clientId: null,
  customerId: null,
  repositoryId: null,
  changeRequestId: null,
  panelMemberIds: [],
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...over,
});
function serving(rows: ActivityAgent[]): void {
  registerActivityAssignmentService({
    listByScopeRefs: (refs) =>
      Promise.resolve(
        rows.filter((r) =>
          refs.some((ref) => ref.scopeLevel === r.scopeLevel && ref.scopeId === r.scopeId),
        ),
      ),
  } as IActivityAssignmentService);
}

describe('the global agent of an activity', () => {
  afterEach(() => {
    resetActivityAssignmentService();
  });

  it('is the every-level global row of that activity, with no repository to resolve through', async () => {
    serving([
      assignment({ agentId: 'agent-level-3', assuranceLevel: 3 }),
      assignment({ agentId: 'agent-global' }),
      assignment({ activityType: 'run_conversation', agentId: 'agent-chat' }),
      assignment({ agentId: 'agent-repo', scopeLevel: 'repository', scopeId: 'repo-a' }),
    ]);
    expect(await globalAgentFor('run_analysis')).toBe('agent-global');
  });

  it('is null with no global row, or a row that names no agent', async () => {
    serving([assignment({ agentId: 'agent-repo', scopeLevel: 'repository', scopeId: 'repo-a' })]);
    expect(await globalAgentFor('run_analysis')).toBeNull();
    serving([assignment({ agentId: null })]);
    expect(await globalAgentFor('run_analysis')).toBeNull();
  });
});
