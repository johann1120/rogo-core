import { DISPATCH_ACTS } from '../../../../../platform/core/domain/settings/dispatcher.js';
import { getSettings } from '../../../../../platform/core/ports/Settings.port.js';
import { getScopeContextResolver } from '../../../ports/ScopeContextResolver.port.js';
// PipelineView as the fakes suite wires it: the real derivation over the facts
// of the in-memory store, with the other ports resolved from the registry the
// harness filled. Temporal (the fake engine) is asked at every read, not
// memoised, so a spec that flips a workflow's health sees it at once.

import { getInteractiveTicketService } from '../../../../../agent-execution/core/ports/InteractiveTicketService.port.js';
import { getFunctionalAreaStore } from '../../../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { buildSystemStatusReport } from '../../../../../platform/core/health/report.js';
import type { InMemoryStore } from '../../../../../shared/core/ports/__fakes__/store.js';
import { getGitService } from '../../../../../shared/core/ports/GitService.port.js';
import { getWorkflowEngine } from '../../../../../shared/core/ports/WorkflowEngine.port.js';
import { workflowIdFor } from '../../../domain/workflow-id.js';
import { vscodeDeepLinksForTickets } from '../../../human-loop/ticket-deep-link.js';
import { getActivityCatalog } from '../../../ports/ActivityCatalog.port.js';
import { getChangeRequestService } from '../../../ports/ChangeRequestService.port.js';
import { LazyBase } from '../../basis.js';
import { CorePipelineView, type PipelineViewDeps } from '../pipeline-view.js';
import { TypicalTimes } from '../typical-times.js';

import { FakePipelineFacts } from './FakePipelineFacts.js';

// The design's defaults (6a "Env").
export const DEFAULT_THRESHOLDS: PipelineViewDeps['thresholds'] = {
  quietAfterMs: 600_000,
  notPickedUpAfterMs: 120_000,
  waitOverdueMs: 259_200_000,
};

export function inMemoryPipelineView(
  store: InMemoryStore,
  overrides: Partial<PipelineViewDeps> = {},
): CorePipelineView {
  const facts = new FakePipelineFacts(store);
  const base = new LazyBase({
    parentOf: (repositoryId, sha) => getGitService().commitParent(repositoryId, sha),
    record: (changeRequestId, sha) => getChangeRequestService().recordBaseSha(changeRequestId, sha),
    warn: () => {
      /* the fakes suite has no log */
    },
  });
  return new CorePipelineView({
    facts,
    dispatcherActs: async (id) => {
      const scope = await getScopeContextResolver().resolve(id);
      return getSettings().get(DISPATCH_ACTS, { level: 'customer', id: scope.customerId });
    },
    health: (changeRequestId) => getWorkflowEngine().health(workflowIdFor(changeRequestId)),
    systemStatus: () => buildSystemStatusReport('test'),
    areaIndex: async (repositoryId) => {
      const map = await getFunctionalAreaStore().get(repositoryId);
      return map?.index ?? null;
    },
    activityNames: async () => {
      const catalog = await getActivityCatalog().list({ limit: 500 });
      return new Map(catalog.data.map((a) => [a.activityType, a.displayName]));
    },
    pendingTickets: () => getInteractiveTicketService().listPending(),
    vscodeLinks: vscodeDeepLinksForTickets,
    typical: new TypicalTimes(facts),
    now: () => new Date(),
    thresholds: DEFAULT_THRESHOLDS,
    baseOf: (cr) => base.baseOf(cr),
    ...overrides,
  });
}
