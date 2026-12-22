// The Run Retrospective Service over fakes on top of the integration harness
// (_plans/cr-retro/run-retrospective-service.md): the run record and analysis stores in memory, a
// launcher that records what it started, the retrospective store reading the analyses' findings,
// and the reconciler publishing into a list. Registered, so the routes reach it.

import pino from 'pino';

import type { WorkflowEvent } from '../../src/change-requests/core/domain/workflow.js';
import { getChangeRequestGateway } from '../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { getActors } from '../../src/organization/core/ports/Actors.port.js';
import { getOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { CheckRegistry } from '../../src/run-insights/core/run-analysis/checks/rule-check.js';
import type { RunConversations } from '../../src/run-insights/core/run-analysis/conversations/RunConversations.js';
import { InMemoryAnalysisStore } from '../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import {
  type RunAnalysisDeps,
  RunAnalysisService,
  registerRunAnalysisService,
  resetRunAnalysisService,
} from '../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { InMemoryRunRecordStore } from '../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import {
  FindingDecisions,
  registerFindingDecisions,
  resetFindingDecisions,
} from '../../src/run-insights/core/run-retrospectives/FindingDecisions.js';
import { InMemoryRunRetrospectiveStore } from '../../src/run-insights/core/run-retrospectives/ports/__fakes__/InMemoryRunRetrospectiveStore.js';
import { RetrospectiveReconciler } from '../../src/run-insights/core/run-retrospectives/Reconciler.js';
import {
  type RunRetrospectiveDeps,
  RunRetrospectiveService,
  registerRunRetrospectiveService,
  resetRunRetrospectiveService,
} from '../../src/run-insights/core/run-retrospectives/RunRetrospectiveService.js';
import { TechDebtFiler } from '../../src/run-insights/core/run-retrospectives/TechDebtFiler.js';
import { defaultRetrospectiveTypes } from '../../src/run-insights/core/run-retrospectives/types/index.js';
import { analysisKinds } from '../../src/run-insights/infrastructure/analysis-kinds.js';
import { getWorkItemCreator } from '../../src/work-tracking/core/ports/WorkItemCreator.port.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { EVERYONE } from './tool-call.js';

export interface RetrospectivesRig {
  records: InMemoryRunRecordStore;
  analyses: InMemoryAnalysisStore;
  store: InMemoryRunRetrospectiveStore;
  analysis: RunAnalysisService;
  service: RunRetrospectiveService;
  reconciler: RetrospectiveReconciler;
  decisions: FindingDecisions;
  launched: string[];
  published: WorkflowEvent[];
}

export interface RigOptions {
  analysis?: Partial<RunAnalysisDeps>;
  // Person follow-ups use the real conversation service over these same record/analysis stores.
  conversations?: (stores: Pick<RetrospectivesRig, 'records' | 'analyses'>) => RunConversations;
  service?: Partial<RunRetrospectiveDeps>;
  // Rogo's own repository, where a `rogo_*` finding is filed; none by default, as off production.
  rogoRepository?: { repositoryId: string; customerId: string };
  // The retrospective store's clock (the feed holds back rows newer than 5 s).
  storeNow?: () => Date;
  // In place of the harness's work item creator (a filing that fails).
  workItems?: ConstructorParameters<typeof TechDebtFiler>[0]['workItems'];
}

export function retrospectivesRig(over: RigOptions = {}): RetrospectivesRig {
  const logger = pino({ level: 'silent' });
  const records = new InMemoryRunRecordStore();
  const analyses = new InMemoryAnalysisStore();
  const store = new InMemoryRunRetrospectiveStore({
    findings: () => analyses.findings,
    ...(over.storeNow !== undefined && { now: over.storeNow }),
  });
  const launched: string[] = [];
  const published: WorkflowEvent[] = [];
  const events = {
    publish: (event: WorkflowEvent) => {
      published.push(event);
      return Promise.resolve();
    },
  };
  const analysis = new RunAnalysisService({
    ...(over.conversations !== undefined && {
      conversations: over.conversations({ records, analyses }),
    }),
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
    kinds: analysisKinds(),
    logger,
    ...over.analysis,
  });
  const rogoRepository = () => Promise.resolve(over.rogoRepository ?? null);
  const crs = { summaries: (ids: string[]) => getChangeRequestGateway().summaries(ids, EVERYONE) };
  const service = new RunRetrospectiveService({
    analysis,
    store,
    types: defaultRetrospectiveTypes(),
    crs,
    systemNames: (ids) => getActors().names(ids),
    customerOfRepository: (id) => getOrgDirectory().customerOfRepository(id),
    rogoRepository,
    logger,
    ...over.service,
  });
  const reconciler = new RetrospectiveReconciler({ service, analysis, store, events, logger });
  const decisions = new FindingDecisions({
    analysis,
    store,
    filer: new TechDebtFiler({
      workItems: over.workItems ?? {
        create: (input, actor, opId) => getWorkItemCreator().create(input, actor, opId, EVERYONE),
      },
      clientOf: async (customerId) => {
        const customer = await getOrgDirectory().customer(customerId);
        return customer?.clientId ?? null;
      },
      projectOf: async (customerId, repositoryId) => {
        const repositories = await getOrgDirectory().repositoriesOfCustomer(customerId);
        return repositories.find((r) => r.id === repositoryId)?.projectId ?? null;
      },
      rogoRepository,
    }),
    types: defaultRetrospectiveTypes(),
    crs,
    workItemOf: async (customerId, workItemId) => {
      const item = await getWorkItemReader().get(customerId, workItemId, EVERYONE);
      return item === null ? null : { id: item.id, displayNumber: item.displayNumber };
    },
    events,
    logger,
  });
  registerRunAnalysisService(analysis);
  registerRunRetrospectiveService(service);
  registerFindingDecisions(decisions);
  return {
    records,
    analyses,
    store,
    analysis,
    service,
    reconciler,
    decisions,
    launched,
    published,
  };
}

export function resetRetrospectivesRig(): void {
  resetFindingDecisions();
  resetRunRetrospectiveService();
  resetRunAnalysisService();
}
