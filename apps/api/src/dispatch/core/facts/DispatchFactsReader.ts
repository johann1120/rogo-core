// One composition of current Dispatch facts, shared by request readers and background workers.

import type { InFlightChangeRequestItem } from '@rogo/api-schemas';
import type { BaseMoves } from '../../../change-requests/core/ports/BaseMoves.port.js';
import type { ChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ChangeRequestLinkInFlight } from '../../../work-tracking/core/ports/WorkItemsInFlight.port.js';
import { codeMapVersionOf } from '../overlap-score/evidence.js';
import { withSnapshotIdentity } from '../overlap-score/snapshot.js';
import type { CapabilityMap } from '../ports/CapabilityMap.port.js';
import type { IConflictResources } from '../ports/ConflictResources.port.js';
import type { IDispatchStore, StoredJudgement } from '../ports/DispatchStore.port.js';
import type { IImpactJobReader } from '../ports/ImpactJobs.port.js';
import { getOwnerHolds } from '../ports/OwnerHolds.port.js';
import type { CustomerWork, WorkInFlight } from '../ports/WorkInFlight.port.js';
import {
  basisOf,
  type DispatchChangeRequest,
  type DispatchFacts,
  type DispatchWorkItem,
  type Landed,
  progressOf,
  type Readiness,
  type RepositoryDispatchSettings,
  sinceOf,
} from './facts.js';

interface FactDeps {
  now(): Date;
  store: Pick<
    IDispatchStore,
    'mergesSeen' | 'judgementsOf' | 'permissionsOf' | 'dismissals' | 'judgedSince'
  >;
  work: WorkInFlight;
  settings: { judgeMaxPerDay: number; scoreMaxPerDay?: number; churnFreshnessMs?: number };
  capabilities: CapabilityMap;
  baseMoves: Pick<BaseMoves, 'since'>;
  gateway: Pick<ChangeRequestGateway, 'summaries'>;
  repositorySettings?: (repositoryId: string) => Promise<RepositoryDispatchSettings>;
  impactJobs?: Pick<IImpactJobReader, 'budgetUsed'>;
  // What each change request's changes touch (tables, migrations, the workflow version), read in
  // process for the in-sync conflict score; a failed read is reported here and marks it unreadable.
  resources?: IConflictResources;
  resourcesFailed?(changeRequestId: string, error: unknown): void;
}

function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

type CrItem = InFlightChangeRequestItem;

// A draft's turn, read from the link; a draft with no work item comes after nothing.
function readinessOf(item: CrItem, link: ChangeRequestLinkInFlight | undefined): Readiness | null {
  if (item.status !== 'draft') return null;
  return link?.readiness.kind ?? 'ready';
}

function readySinceOf(item: CrItem, link: ChangeRequestLinkInFlight | undefined): string | null {
  if (link?.readiness.kind === 'ready') return link.readiness.since;
  return link === undefined && item.status === 'draft' ? item.enteredAt : null;
}

function changeRequestOf(work: CustomerWork, item: CrItem): DispatchChangeRequest {
  const link = work.links.get(item.id);
  const claimed = item.claimed === true;
  return {
    ref: {
      kind: 'change_request' as const,
      id: item.id,
      displayNumber: item.displayNumber,
      title: item.title,
      repositoryId: item.repositoryId,
      repositoryName: work.view.repositories[item.repositoryId]?.name ?? '',
      workItemId: item.workItemId,
      station: item.station,
      state: item.state,
      // Not a draft, or a draft its start has claimed (1.13).
      started: item.status !== 'draft' || claimed,
    },
    claimed,
    predecessorEnded:
      link?.readiness.kind === 'ended' && item.stop?.predecessorsOverridden !== true,
    stepped: item.stepped === true,
    ...(item.plannedDatabaseTargets !== undefined && {
      plannedDatabaseTargets: item.plannedDatabaseTargets,
    }),
    ...(item.overlapSources !== undefined && { overlapSources: item.overlapSources }),
    ...(item.overlapIdentity !== undefined && { overlapIdentity: item.overlapIdentity }),
    codeMapVersion: codeMapVersionOf(work.trees.get(item.repositoryId)),
    preDesignSplit: item.preDesignSplit === true,
    detailedDesignSkipped: item.detailedDesignSkipped === true,
    stop: item.stop ?? null,
    readiness: claimed ? null : readinessOf(item, link),
    readySince: claimed ? null : readySinceOf(item, link),
    declared: [...item.areas.declared],
    designed: [...(item.areas.designed ?? [])],
    files: item.areas.files ?? null,
    changed: item.areas.changed.map((c) => ({
      functionalAreaId: c.areaId,
      files: c.files,
      viaHubsOnly: c.viaHubsOnly === true,
    })),
    predecessors: link?.predecessors ?? [...item.after],
    waitsOnWorkItems: link?.waitsOnWorkItems ?? [],
    basis: item.basis,
    planMoved: link?.planMoved ?? [],
    progress: progressOf(item.station),
  };
}

// The view's change requests: the open ones, and the completed ones whose merge is not seen yet
// (the view holds those only because the Dispatcher asked for them; one its closer merged is
// seen at once).
function changeRequestsOf(work: CustomerWork): {
  open: DispatchChangeRequest[];
  unmerged: DispatchChangeRequest[];
} {
  const open: DispatchChangeRequest[] = [];
  const unmerged: DispatchChangeRequest[] = [];
  for (const item of work.view.items) {
    if (item.type !== 'change_request') continue;
    if (item.state !== 'done') open.push(changeRequestOf(work, item));
    else if (item.status === 'completed' && item.done?.merged !== true) {
      unmerged.push(changeRequestOf(work, item));
    }
  }
  return { open, unmerged };
}

function workItemsOf(
  work: CustomerWork,
  crs: readonly DispatchChangeRequest[],
): DispatchWorkItem[] {
  const withChangeRequest = new Set(crs.flatMap((cr) => cr.ref.workItemId ?? []));
  const withIntake = new Set(
    work.view.items.flatMap((item) => (item.type === 'intake' ? [item.workItemId] : [])),
  );
  return work.targets.map((target) => ({
    ref: {
      kind: 'work_item' as const,
      id: target.workItemId,
      displayNumber: target.displayNumber,
      title: target.title,
      workItemKind: target.kind,
    },
    target,
    hasOpenChangeRequest: withChangeRequest.has(target.workItemId),
    hasIntake: withIntake.has(target.workItemId),
  }));
}

export class DispatchFactsReader {
  constructor(private readonly deps: FactDeps) {}
  private budgetUsed(customerId: string, now: Date): Promise<number> {
    return (
      this.deps.impactJobs?.budgetUsed(customerId, now) ??
      this.deps.store.judgedSince(customerId, startOfUtcDay(now))
    );
  }
  async factsOf(
    customerId: string,
    viewer: Viewer,
  ): Promise<{
    facts: DispatchFacts;
    work: CustomerWork;
    seen: { changeRequestId: string; sha: string }[];
  }> {
    const now = this.deps.now();
    const recorded = await this.deps.store.mergesSeen(customerId);
    const work = await this.deps.work.of(customerId, viewer, {
      unmerged: { seen: recorded.map((m) => m.changeRequestId) },
    });
    const selected = changeRequestsOf(work);
    const changeRequests = selected.open.map((cr) =>
      withSnapshotIdentity(cr, now, this.deps.settings.churnFreshnessMs),
    );
    const waitedFor = selected.unmerged.map((cr) =>
      withSnapshotIdentity(cr, now, this.deps.settings.churnFreshnessMs),
    );
    const capabilities = await this.deps.capabilities.of(customerId);
    const landed = new Map<string, Landed>();
    for (const cr of changeRequests) {
      const basis = basisOf(cr);
      const result = await this.deps.baseMoves.since(cr.ref.repositoryId, sinceOf(basis));
      landed.set(cr.ref.id, { basis, result });
    }
    // What landed since each completed one's own basis names its merge when it landed.
    const theirs: Landed['result'][] = [];
    for (const cr of waitedFor) {
      theirs.push(await this.deps.baseMoves.since(cr.ref.repositoryId, sinceOf(basisOf(cr))));
    }
    const alreadySeen = new Set(recorded.map((merge) => merge.changeRequestId));
    const seen = new Map<string, string>();
    for (const result of [...[...landed.values()].map((l) => l.result), ...theirs]) {
      if ('unknown' in result) continue;
      for (const commit of result.commits) {
        const id = commit.changeRequestId;
        if (id !== null && !alreadySeen.has(id) && !seen.has(id)) seen.set(id, commit.sha);
      }
    }
    const unmerged = waitedFor.filter((cr) => !seen.has(cr.ref.id));
    await this.withResources([...changeRequests, ...unmerged]);
    const ids = changeRequests.map((cr) => cr.ref.id);
    const judgements = new Map<string, StoredJudgement[]>();
    for (const j of await this.deps.store.judgementsOf(ids)) {
      judgements.set(j.changeRequestId, [...(judgements.get(j.changeRequestId) ?? []), j]);
    }
    // Every merge read.
    const mergedIds = [
      ...new Set(
        [...landed.values()].flatMap(({ result }) =>
          'unknown' in result ? [] : result.commits.flatMap((c) => c.changeRequestId ?? []),
        ),
      ),
    ];
    const merged =
      mergedIds.length === 0 ? [] : await this.deps.gateway.summaries(mergedIds, viewer);
    const facts: DispatchFacts = {
      now,
      customerId,
      changeRequests,
      unmerged,
      permissions: await this.deps.store.permissionsOf(customerId),
      workItems: workItemsOf(work, changeRequests),
      touches: work.touches,
      trees: work.trees,
      landed,
      judgements,
      dismissed: await this.deps.store.dismissals(customerId),
      judged: {
        today: await this.budgetUsed(customerId, now),
        max: this.deps.settings.judgeMaxPerDay,
      },
      names: new Map(merged.map((s) => [s.id, s.displayNumber])),
      capabilities,
      repositorySettings: await this.repositorySettingsOf(Object.keys(work.view.repositories)),
      ownerHeld: await this.ownerHeldOf(customerId, changeRequests),
    };
    return {
      facts,
      work,
      seen: [...seen].map(([changeRequestId, sha]) => ({ changeRequestId, sha })),
    };
  }

  private async ownerHeldOf(
    customerId: string,
    changeRequests: readonly DispatchChangeRequest[],
  ): Promise<ReadonlySet<string>> {
    const workItemIds = [...new Set(changeRequests.flatMap((cr) => cr.ref.workItemId ?? []))];
    if (workItemIds.length === 0) return new Set();
    const holds = await getOwnerHolds().heldOf(customerId, workItemIds);
    return new Set(holds.keys());
  }

  // Each change request's resources, read in process (one git read per head, kept by the reader).
  private async withResources(crs: DispatchChangeRequest[]): Promise<void> {
    const reader = this.deps.resources;
    if (reader === undefined) return;
    for (const cr of crs) {
      try {
        const evidence = await reader.of(cr);
        cr.resources = evidence?.resources ?? null;
        if (evidence !== null) cr.changedLines = evidence.changedLines;
      } catch (error) {
        cr.resources = 'unreadable';
        this.deps.resourcesFailed?.(cr.ref.id, error);
      }
    }
  }

  // Each repository's stop and implementation cap (10); the defaults without a reader.
  private async repositorySettingsOf(
    repositoryIds: readonly string[],
  ): Promise<Map<string, RepositoryDispatchSettings>> {
    const read = this.deps.repositorySettings;
    const out = new Map<string, RepositoryDispatchSettings>();
    if (read === undefined) return out;
    for (const repositoryId of repositoryIds) out.set(repositoryId, await read(repositoryId));
    return out;
  }
}
