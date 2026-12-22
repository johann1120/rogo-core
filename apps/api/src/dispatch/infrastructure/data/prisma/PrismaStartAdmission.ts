import { crReadsIn } from '../../../../change-requests/infrastructure/data/prisma/PrismaCrStore.js';
import { overlapSourcesIn } from '../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreOverlapSources.js';
import type { ICodeMapRevisionReader } from '../../../core/ports/CodeMapRevisionReader.port.js';
// The start admission in Postgres (_plans/functional-areas/functional-area-hierarchy.md, 1.13 and
// 5.3; the port is `core/ports/StartAdmission.port.ts`). One interactive transaction per start:
//
// 1. A BLOCKING transaction-scoped advisory lock on `admission:<customer>`: a second start of the
//    customer waits here until the first commits. Its own key, not the Dispatcher's
//    `dispatch:<customer>` (`acting-lock.ts`): a Dispatcher pass holds that one while it starts
//    what it starts, and each of its starts comes here. A capability cannot cross customers, so a
//    per-customer key covers every pair that can overlap.
// 2. The customer's started work, read on the transaction, never git: open change requests that
//    started or are claimed (`status = 'draft' AND started_by IS NOT NULL`), and completed ones
//    their closer integrated but did not merge whose merge the Dispatcher has not recorded
//    (`dispatch.merges_seen`) — the rule `PrismaPipelineFacts.open` keeps them by. With them the
//    live permissions and the switch (`acts.ts`: the registry's `dispatcher.acts`).
// 3. The decision (`admission-decision.ts`: the hold is `dispatch/core/overlap/hold.ts`'s).
// 4. Admitted: the claim, on the same transaction, so it commits before the lock is released and
//    the next start reads it as started work. A claim another start took rejects
//    `AlreadyStartedError`.
//
// An exempt start reads no hold but still takes the lock and claims inside it: its change request
// counts as started work for every start after it (1.8).
//
// The stop point (_plans/mvp-rework/10-cr-orchestration.md): a start whose repository's
// `dispatcher.stopAfter` is not `none` is given that stop, claimed with it (`stop_after`), and asked
// no hold — designs run in parallel, whatever their functional areas. The hold moves to its release
// (`admitRelease`): under the same lock, over implementing work (started with no stop, or released),
// and with the Dispatcher's implementation cap when it asks. Only implementing work holds anything.
//
// The code maps and the capabilities are read before the lock: they are in memory (the
// functional area store) or rows no start writes, and a read that waits for the pool while the
// lock is held would starve the starts queued behind it.

import type { Prisma, PrismaClient } from '@prisma/client';
import {
  sameStopArrival,
  stopArrivalOf,
  stopReleaseClaimOf,
} from '../../../../change-requests/core/domain/stop-arrival.js';
import {
  type StopAfterSetting,
  stopFactsOf,
  stopOf,
  stopSelectionOf,
} from '../../../../change-requests/core/domain/stop-point.js';
import { currentRunPhasesOf } from '../../../../change-requests/core/pipeline/cr-store-phases.js';
import {
  type DesignOutputs,
  NO_DESIGN,
} from '../../../../change-requests/core/pipeline/in-flight/areas.js';
import { overlapIdentityOf } from '../../../../change-requests/core/pipeline/in-flight/overlap-identity.js';
import { placeFactsOfProgress } from '../../../../change-requests/core/pipeline/in-flight/place-facts.js';
import {
  changeEvidenceOf,
  type PhaseChangeRow,
} from '../../../../change-requests/core/pipeline/in-flight/work-files.js';
import { withProjection } from '../../../../change-requests/core/pipeline/read-cr-state-view.js';
import { getCrStore } from '../../../../change-requests/core/ports/CrStore.port.js';
import type {
  PipelineState,
  PipelineView,
} from '../../../../change-requests/core/ports/PipelineView.port.js';
import { statusOf } from '../../../../change-requests/core/state/status.js';
import { closerOutputsIn } from '../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreAttempts.js';
import { runPhaseViewsOf } from '../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreRuns.js';
import {
  codeFilesOf,
  declaredAreasOf,
} from '../../../../change-requests/infrastructure/data/prisma/PrismaPipelineFacts.js';
import { readProjectedDesignOutputs } from '../../../../change-requests/infrastructure/data/prisma/projected-design-outputs.js';
import {
  storedCrProjection,
  storedCrSnapshot,
  storedCrSnapshotsOf,
} from '../../../../change-requests/infrastructure/data/prisma/stored-cr-projections.js';
import type { RepositoryAreaMap } from '../../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { getLogger } from '../../../../logger.js';
import { DISPATCH_DECISION } from '../../../../platform/core/domain/settings/dispatcher.js';
import { resolveSetting } from '../../../../platform/core/domain/settings/resolve.js';
import { overrideOf } from '../../../../platform/infrastructure/data/prisma/PrismaSettingOverrides.js';
import type { Viewer } from '../../../../shared/core/domain/access-scope.js';
import {
  AlreadyStartedError,
  ChangeRequestNotFoundError,
} from '../../../../shared/core/domain/errors.js';
import type {
  ChangeRequestLinkInFlight,
  WorkItemsInFlight,
} from '../../../../work-tracking/core/ports/WorkItemsInFlight.port.js';
import type { CapabilityMap } from '../../../core/ports/CapabilityMap.port.js';
import type {
  Admission,
  AdmitOptions,
  ReleaseAdmission,
  ReleaseOptions,
  StartAdmission,
} from '../../../core/ports/StartAdmission.port.js';
import { readActs } from './acts.js';
import {
  type AdmissionRow,
  type AdmissionWorld,
  decideAdmission,
  decideRelease,
  type ReadResources,
} from './admission-decision.js';
import { PrismaDispatchStore } from './PrismaDispatchStore.js';

// Long enough for a queue of starts of one customer; each holds the lock for a few reads.
const ADMISSION_TIMEOUT_MS = 30_000;

export interface StartAdmissionDeps {
  // A repository's code map as the functional area store holds it; null for none.
  areaMap: (repositoryId: string) => Promise<RepositoryAreaMap | null>;
  capabilities: CapabilityMap;
  churnFreshnessMs?: number;
  mapRevisions?: ICodeMapRevisionReader;
  workItems?: Pick<WorkItemsInFlight, 'links'>;
  pipeline?: Pick<PipelineView, 'states'>;
  // The repository's resolved `dispatcher.stopAfter` (10). Absent: none.
  stopAfter?: (repositoryId: string) => Promise<StopAfterSetting>;
  // Each of the customer's change requests' resources (tables, migrations, the workflow version),
  // read in process before the lock for the in-sync conflict score. Absent: none are read.
  resources?: (customerId: string, viewer: Viewer) => Promise<ReadonlyMap<string, ReadResources>>;
}

type Outside = Pick<AdmissionWorld, 'maps' | 'capabilities' | 'resources'> & {
  repositoryIds: string[];
  churnFreshnessMs?: number;
  mapRevisions?: ICodeMapRevisionReader;
  links: ReadonlyMap<string, ChangeRequestLinkInFlight>;
  positions: ReadonlyMap<string, PipelineState>;
};

export class PrismaStartAdmission implements StartAdmission {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly deps: StartAdmissionDeps,
  ) {}

  async admit(changeRequestId: string, options: AdmitOptions, viewer: Viewer): Promise<Admission> {
    const { customerId, repositoryId } = await this.headOf(changeRequestId);
    // Read before the lock, as the code maps are. An exempt start gets no stop.
    let stopAfter = options.exempt
      ? null
      : stopOf((await this.deps.stopAfter?.(repositoryId)) ?? 'none');
    let stopSetting: 'dispatcher.stopAfter' | 'dispatcher.decision' = 'dispatcher.stopAfter';
    // With a stop no hold is asked: designs run in parallel (10).
    const outside =
      options.exempt || stopAfter !== null ? null : await this.outside(customerId, viewer);
    return await this.prisma.$transaction(
      async (tx) => {
        await lock(tx, customerId);
        if (
          !options.exempt &&
          stopAfter === null &&
          (await readDecision(tx, customerId, repositoryId)) === 'degree'
        ) {
          stopAfter = 'solution_architect';
          stopSetting = 'dispatcher.decision';
        }
        await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${changeRequestId}::uuid FOR UPDATE`;
        const candidate = await tx.changeRequest.findUnique({
          where: { id: changeRequestId },
          select: { startedBy: true },
        });
        if (candidate === null) throw new ChangeRequestNotFoundError(changeRequestId);
        // Its progress, from its CR store document (one-cr-store 8.6).
        const progress = await storedCrProjection(tx, changeRequestId);
        if (progress === null)
          throw new Error(`Missing canonical start state for ${changeRequestId}`);
        if (progress.state.lifecycle.kind !== 'draft' || candidate.startedBy !== null)
          throw new AlreadyStartedError(changeRequestId);
        if (outside !== null && stopAfter === null) {
          const admission = await decide(tx, changeRequestId, customerId, outside, options);
          if (!admission.admitted) return admission;
        }
        const { count } = await tx.changeRequest.updateMany({
          where: { id: changeRequestId, startedBy: null },
          data: { startedBy: options.by },
        });
        if (count !== 1) throw new AlreadyStartedError(changeRequestId);
        // The stop, once, through the CR store in this claim's transaction (one-cr-store 7.6): the
        // document's `control.stop.after` and the row's `stop_after` index column.
        const generation = progress.state.generation;
        const savedReads = await crReadsIn(tx, [changeRequestId]);
        const saved = savedReads.get(changeRequestId);
        const selection = stopSelectionOf(saved?.view.control?.stop, stopAfter, () => ({
          kind: 'repository_policy',
          repositoryId,
          setting: stopSetting,
          selectedAt: new Date().toISOString(),
        }));
        const stopSource = selection.source;
        const overridePredecessors =
          options.acknowledged && saved?.view.control?.stop.predecessorsOverridden !== true;
        if (!selection.unchanged || overridePredecessors) {
          await getCrStore().applyIn(
            tx,
            changeRequestId,
            `stop-set:${changeRequestId}:g${String(generation)}:v${String(saved?.version ?? 0)}:${stopAfter ?? 'none'}`,
            {
              kind: 'stopSet',
              after: stopAfter,
              source: stopSource,
              ...(options.acknowledged && { predecessorsOverridden: true }),
            },
          );
        }
        return stopAfter === null
          ? ({ admitted: true } as const)
          : { admitted: true, stopAfter, stopSource };
      },
      { timeout: ADMISSION_TIMEOUT_MS, maxWait: ADMISSION_TIMEOUT_MS },
    );
  }

  async admitRelease(
    changeRequestId: string,
    options: ReleaseOptions,
    viewer: Viewer,
  ): Promise<ReleaseAdmission> {
    const { customerId } = await this.headOf(changeRequestId);
    const outside = await this.outside(customerId, viewer, changeRequestId);
    if (this.deps.resources !== undefined)
      outside.resources = await this.deps.resources(customerId, viewer);
    return await this.prisma.$transaction(
      async (tx) => {
        await lock(tx, customerId);
        return await decideReleaseIn(tx, changeRequestId, customerId, outside, options);
      },
      { timeout: ADMISSION_TIMEOUT_MS, maxWait: ADMISSION_TIMEOUT_MS },
    );
  }

  async recordHeldPause(changeRequestId: string, waitsFor: readonly string[]): Promise<void> {
    const { customerId } = await this.headOf(changeRequestId);
    await new PrismaDispatchStore(this.prisma).recordDispatcherPause({
      changeRequestId,
      customerId,
      waitsFor: [...waitsFor],
    });
  }

  // Its customer and repository.
  private async headOf(
    changeRequestId: string,
  ): Promise<{ customerId: string; repositoryId: string }> {
    const head = await this.prisma.changeRequest.findUnique({
      where: { id: changeRequestId },
      select: {
        repositoryId: true,
        repository: {
          select: { project: { select: { product: { select: { customerId: true } } } } },
        },
      },
    });
    if (head === null) throw new ChangeRequestNotFoundError(changeRequestId);
    return {
      customerId: head.repository.project.product.customerId,
      repositoryId: head.repositoryId,
    };
  }

  // The customer's repositories, their code maps and the customer's capabilities.
  private async outside(
    customerId: string,
    viewer: Viewer,
    changeRequestId?: string,
  ): Promise<Outside> {
    const repositories = await this.prisma.repository.findMany({
      where: { project: { product: { customerId } } },
      select: { id: true },
      orderBy: { name: 'asc' },
    });
    const maps = new Map<string, RepositoryAreaMap>();
    for (const { id } of repositories) {
      const map = await this.deps.areaMap(id);
      if (map !== null) maps.set(id, map);
    }
    const ids =
      this.deps.pipeline === undefined
        ? []
        : await this.prisma.changeRequest.findMany({
            where: { repositoryId: { in: repositories.map((r) => r.id) } },
            select: { id: true },
          });
    const positions =
      this.deps.pipeline === undefined
        ? new Map<string, PipelineState>()
        : await this.deps.pipeline.states(
            ids.map((row) => row.id),
            { versioned: true },
          );
    return {
      positions,
      ...(this.deps.mapRevisions === undefined ? {} : { mapRevisions: this.deps.mapRevisions }),
      repositoryIds: repositories.map((r) => r.id),
      ...(this.deps.churnFreshnessMs === undefined
        ? {}
        : { churnFreshnessMs: this.deps.churnFreshnessMs }),
      links:
        changeRequestId === undefined || this.deps.workItems === undefined
          ? new Map()
          : await this.deps.workItems.links([changeRequestId], viewer),
      maps,
      capabilities: await this.deps.capabilities.of(customerId),
    };
  }
}

// The per-customer admission lock, held to the end of the transaction.
async function lock(tx: Prisma.TransactionClient, customerId: string): Promise<void> {
  const key = `admission:${customerId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

// What the hold reads besides the rows, on the transaction: the merges seen, the live
// permissions, the switch.
async function worldOf(
  tx: Prisma.TransactionClient,
  customerId: string,
  outside: Outside,
  repositoryId: string,
): Promise<{ world: AdmissionWorld; started: AdmissionRow[] }> {
  const seen = await tx.dispatchMergeSeen.findMany({
    where: { customerId },
    select: { changeRequestId: true },
  });
  const decision = await readDecision(tx, customerId, repositoryId);
  const started = await startedRows(
    tx,
    outside.repositoryIds,
    seen.map((m) => m.changeRequestId),
    decision === 'degree',
    outside.positions,
  );
  const permissions = await tx.dispatchPermission.findMany({
    where: { customerId, revokedAt: null },
    select: {
      earlierChangeRequestId: true,
      laterChangeRequestId: true,
      declaredAtGrant: true,
      earlierDeclaredAtGrant: true,
      metAtGrant: true,
    },
  });
  const currentMapVersions = new Map<string, string>();
  if (outside.mapRevisions !== undefined) {
    for (const id of outside.repositoryIds.toSorted((a, b) => a.localeCompare(b))) {
      const revision = await outside.mapRevisions.current(id, tx);
      currentMapVersions.set(id, revision?.version ?? 'unavailable');
    }
  }
  return {
    started,
    world: {
      snapshotNow: new Date(),
      ...(outside.mapRevisions === undefined ? {} : { currentMapVersions }),
      ...(outside.churnFreshnessMs === undefined
        ? {}
        : { churnFreshnessMs: outside.churnFreshnessMs }),
      decision,
      maps: outside.maps,
      capabilities: outside.capabilities,
      ...(outside.resources === undefined ? {} : { resources: outside.resources }),
      permissions,
      acts: await readActs(tx, customerId),
    },
  };
}

// Under the lock: a release's candidate as it is now, and the decision (10).
async function decideReleaseIn(
  tx: Prisma.TransactionClient,
  changeRequestId: string,
  customerId: string,
  outside: Outside,
  options: ReleaseOptions,
): Promise<ReleaseAdmission> {
  // The projector locks this same row before changing cr_state. Keep the arrival stable
  // through both admission and the resource claim, inside the customer's admission lock.
  await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE id = ${changeRequestId}::uuid FOR UPDATE`;
  const candidate = await tx.changeRequest.findUnique({
    where: { id: changeRequestId },
    select: {
      id: true,
      repositoryId: true,
      metadata: true,
      definitionSnapshot: true,
      releasedAt: true,
      baseSha: true,
    },
  });
  if (candidate === null) throw new ChangeRequestNotFoundError(changeRequestId);
  const stored = await storedCrSnapshot(tx, changeRequestId);
  const state = stored?.state ?? null;
  const arrival = state === null ? null : stopArrivalOf(state);
  const claimed =
    candidate.releasedAt !== null &&
    sameStopArrival(arrival, stopReleaseClaimOf(candidate.metadata));
  const { world, started } = await worldOf(tx, customerId, outside, candidate.repositoryId);
  const sourceSelections = await overlapSourcesIn(tx, [candidate.id], undefined, true);
  const candidateSources = sourceSelections.get(candidate.id) ?? null;
  const designs =
    state === null
      ? new Map<string, DesignOutputs>()
      : await readProjectedDesignOutputs(
          tx,
          [candidate.id],
          [
            {
              id: candidate.id,
              state,
              definition: candidate.definitionSnapshot,
            },
          ],
        );
  const candidatePhases = await phasesOf(tx, [candidate.id]);
  const candidateReads = await crReadsIn(tx, [candidate.id]);
  const candidateViews = new Map([...candidateReads].map(([id, read]) => [id, read.view]));
  const admission = decideRelease(
    {
      id: candidate.id,
      repositoryId: candidate.repositoryId,
      declaredAreas: declaredAreasOf(candidate.metadata),
      changes: changeEvidenceOf(candidatePhases.get(candidate.id) ?? []),
      ...(state === null ? {} : placeFactsOfProgress(state, outside.positions.get(candidate.id))),
      overlapSources: candidateSources,
      overlapIdentity: overlapIdentityOf(
        candidate.id,
        designs.get(candidate.id) ?? NO_DESIGN,
        candidatePhases.get(candidate.id) ?? [],
        candidate.baseSha,
        {
          ...candidateViews.get(candidate.id),
          generation: state?.generation ?? 0,
          sources: candidateSources,
        },
      ),
      predecessors: outside.links.get(candidate.id)?.predecessors ?? [],
      waitsOnWorkItems: outside.links.get(candidate.id)?.waitsOnWorkItems ?? [],
      predecessorEnded:
        outside.links.get(candidate.id)?.readiness.kind === 'ended' &&
        candidateViews.get(candidate.id)?.control?.stop.predecessorsOverridden !== true,
      stop: {
        arrival,
        passed: state?.control.stop.at != null && state.control.stop.passed,
        claimed,
      },
      ...withDesign(designs, candidate.id),
    },
    started,
    world,
    options,
  );
  if (!admission.admitted || claimed) return admission;
  const metadata =
    candidate.metadata !== null &&
    typeof candidate.metadata === 'object' &&
    !Array.isArray(candidate.metadata)
      ? candidate.metadata
      : {};
  await tx.changeRequest.update({
    where: { id: changeRequestId },
    data: {
      releasedBy: options.by,
      releasedAt: new Date(),
      metadata: { ...metadata, stopReleaseClaim: { ...options.arrival } },
    },
  });
  return admission;
}

// Under the lock: the candidate as it is now, the started work, the permissions and the switch.
async function decide(
  tx: Prisma.TransactionClient,
  changeRequestId: string,
  customerId: string,
  outside: Outside,
  options: AdmitOptions,
): Promise<Admission> {
  const candidate = await tx.changeRequest.findUnique({
    where: { id: changeRequestId },
    select: {
      id: true,
      repositoryId: true,
      metadata: true,
      definitionSnapshot: true,
    },
  });
  if (candidate === null) throw new ChangeRequestNotFoundError(changeRequestId);
  // The registry's `dispatcher.acts` among it, on this transaction (settings-registry 6.1).
  const { world, started } = await worldOf(tx, customerId, outside, candidate.repositoryId);
  const progress = await storedCrSnapshot(tx, candidate.id);
  if (progress === null) throw new Error(`Missing canonical design state for ${candidate.id}`);
  const designs = await readProjectedDesignOutputs(
    tx,
    [candidate.id],
    [
      {
        id: candidate.id,
        state: progress.state,
        definition: candidate.definitionSnapshot,
      },
    ],
  );
  return decideAdmission(
    {
      id: candidate.id,
      repositoryId: candidate.repositoryId,
      declaredAreas: declaredAreasOf(candidate.metadata),
      ...withDesign(designs, candidate.id),
    },
    started,
    world,
    options,
  );
}

async function startedRows(
  tx: Prisma.TransactionClient,
  repositoryIds: readonly string[],
  seen: readonly string[],
  degree: boolean,
  positions: ReadonlyMap<string, PipelineState>,
): Promise<AdmissionRow[]> {
  if (repositoryIds.length === 0) return [];
  // Canonical writers lock these rows first. Admission captures and validates all source tokens
  // while holding the same locks; the transaction never performs Git/model/content reads.
  await tx.$queryRaw`SELECT id FROM change_requests.change_requests WHERE repository_id = ANY(${[...repositoryIds]}::uuid[]) ORDER BY id FOR SHARE`;
  const rows = await tx.changeRequest.findMany({
    where: { repositoryId: { in: [...repositoryIds] } },
    select: {
      id: true,
      crNumber: true,
      repositoryId: true,
      startedBy: true,
      startedAt: true,
      metadata: true,
      definitionSnapshot: true,
      stopAfter: true,
      releasedBy: true,
      releasedAt: true,
      baseSha: true,
    },
    orderBy: { createdAt: 'asc' },
  });
  // The stop each start set, as the CR store holds it (one-cr-store 7.6); a claim writes it under
  // the admission lock this read runs behind.
  const docs = await crReadsIn(
    tx,
    rows.map((row) => row.id),
  );
  // A change request with no state record cannot run, so it holds nothing: skipped and logged,
  // never a failed start for every other change request of its repository.
  const projections = await storedCrSnapshotsOf(
    tx,
    rows.map(({ id }) => id),
  );
  const canonical = withProjection(
    rows,
    ({ id }) => id,
    (id) => projections.has(id),
    'start_admission.started',
  ).flatMap((cr) => {
    const projection = projections.get(cr.id);
    if (projection === undefined) return [];
    const { state } = projection;
    return [{ ...cr, state, status: statusOf(state) }];
  });
  const closerIds = canonical.flatMap(({ state, status }) =>
    status === 'completed' && state.delivery.closeRecordRef !== null
      ? [state.delivery.closeRecordRef.id]
      : [],
  );
  const closers = await closerOutputsIn(
    tx,
    closerIds,
    rows.map((row) => row.id),
  );
  const closerById = new Map(closers.map((row) => [row.id, row]));
  const seenIds = new Set(seen);
  const crs = canonical.filter(({ id, state, status, startedBy }) => {
    // Unclaimed drafts hold no code, but an ordered successor still waits for them.
    if (state.lifecycle.kind !== 'terminal')
      return degree || status !== 'draft' || startedBy !== null;
    if (status !== 'completed' || seenIds.has(id) || state.delivery.mergeRecordRef !== null)
      return false;
    const ref = state.delivery.closeRecordRef;
    if (ref === null) return false;
    const closer = closerById.get(ref.id);
    // Its closer's record gone: it holds nothing, as a change request with no state record.
    if (closer?.changeRequestId !== id) {
      getLogger().warn(
        { where: 'start_admission.started', changeRequestId: id, closeRecordId: ref.id },
        'admission.closer.missing.skipped',
      );
      return false;
    }
    const output = closer.outputData;
    if (typeof output !== 'object' || output === null || Array.isArray(output)) return false;
    return output['integrated'] === true && output['merged'] !== true;
  });
  if (crs.length === 0) return [];
  const phases = await phasesOf(
    tx,
    crs.map((cr) => cr.id),
  );
  const sourceIds = crs.map((cr) => cr.id).toSorted((a, b) => a.localeCompare(b));
  const sources = await overlapSourcesIn(tx, sourceIds, undefined, true);
  const designs = await readProjectedDesignOutputs(
    tx,
    crs.map((cr) => cr.id),
    crs.map((cr) => ({
      id: cr.id,
      state: cr.state,
      definition: cr.definitionSnapshot,
    })),
  );
  return crs.map((cr) => {
    const state = cr.state;
    const arrival = stopArrivalOf(state);
    const claimed =
      cr.releasedAt !== null && sameStopArrival(arrival, stopReleaseClaimOf(cr.metadata));
    const passed = state.control.stop.at !== null && state.control.stop.passed;
    // The one stop there is (`StopAfter`): after the last design review — the high-level design's
    // where the triage's depth skipped the detailed design (design-levels-adoption 9.4). Read from
    // the row from the start, so a run on its way to its stop designs (`stopAfterOf`).
    const stopAfter = stopFactsOf(docs.get(cr.id)?.view.control?.stop, cr).stopAfter;
    return {
      id: cr.id,
      number: cr.crNumber,
      repositoryId: cr.repositoryId,
      status: cr.status,
      startedBy: cr.startedBy,
      startedAt: cr.startedAt,
      declaredAreas: declaredAreasOf(cr.metadata),
      changedFiles: codeFilesOf((phases.get(cr.id) ?? []).map((phase) => phase.files ?? [])),
      changes: changeEvidenceOf(phases.get(cr.id) ?? []),
      // A pending exact-arrival claim reserves capacity before the workflow applies it.
      // A claim from an earlier redo must never make the new stop implementing work.
      stopAfter,
      ...placeFactsOfProgress(state, positions.get(cr.id)),
      stop: { arrival, passed, claimed },
      overlapSources: sources.get(cr.id) ?? null,
      overlapIdentity: overlapIdentityOf(
        cr.id,
        designs.get(cr.id) ?? NO_DESIGN,
        phases.get(cr.id) ?? [],
        cr.baseSha,
        {
          ...docs.get(cr.id)?.view,
          generation: state.generation,
          sources: sources.get(cr.id) ?? null,
        },
      ),
      implementing: implementingOf({
        degree,
        lifecycle: state.lifecycle.kind,
        station: placeFactsOfProgress(state).station,
        draftStopAfter: cr.stopAfter,
        stopAfter,
        claimed,
        passed,
      }),
      releasedAt: claimed || passed ? cr.releasedAt : null,
      ...withDesign(designs, cr.id),
    };
  });
}

// Each CR's current run's live phases (activity-data-model 5.1), on this transaction: whether its
// commit landed and what the capture recorded (null: none) — what `codeFilesOf` and
// `changeEvidenceOf` read.
async function phasesOf(
  tx: Prisma.TransactionClient,
  crIds: readonly string[],
): Promise<Map<string, (PhaseChangeRow & { commitSha: string | null })[]>> {
  const ids = [...crIds];
  if (ids.length === 0) return new Map();
  // From the CR store documents (one-cr-store 6.2), read on this transaction.
  const views = await runPhaseViewsOf(tx, ids);
  const byCr = new Map<string, (PhaseChangeRow & { commitSha: string | null })[]>();
  for (const [crId, view] of views) {
    const phases = currentRunPhasesOf(view);
    if (phases.length === 0) continue;
    byCr.set(
      crId,
      phases.map((phase) => ({
        commitSha: phase.commitSha,
        committed: phase.commitSha !== null,
        files: phase.changes?.files ?? null,
      })),
    );
  }
  return byCr;
}

function withDesign(
  designs: ReadonlyMap<string, DesignOutputs>,
  id: string,
): { design?: DesignOutputs } {
  const design = designs.get(id);
  return design === undefined ? {} : { design };
}

async function readDecision(
  tx: Prisma.TransactionClient,
  customerId: string,
  repositoryId: string,
): Promise<'hold' | 'shadow' | 'degree'> {
  const rows = await tx.settingOverride.findMany({
    where: {
      key: DISPATCH_DECISION.key,
      OR: [
        { scopeLevel: 'repository', scopeId: repositoryId },
        { scopeLevel: 'customer', scopeId: customerId },
        { scopeLevel: 'global', scopeId: null },
      ],
    },
  });
  const value = resolveSetting(DISPATCH_DECISION, {
    overrides: rows.map((row) => overrideOf(row)),
    chain: [
      { level: 'repository', id: repositoryId },
      { level: 'customer', id: customerId },
      { level: 'global', id: null },
    ],
    env: {},
  }).value;
  return value === 'degree' || value === 'shadow' ? value : 'hold';
}

// Whether a row is implementing work. Under `degree`: past design — terminal, at build or final
// review, or released (claimed or passed); a draft never is. Otherwise: no stop point, or released;
// a draft, when its own stop setting is none.
function implementingOf(row: {
  degree: boolean;
  lifecycle: string;
  station: string;
  draftStopAfter: string | null;
  stopAfter: string | null;
  claimed: boolean;
  passed: boolean;
}): boolean {
  if (row.lifecycle === 'draft') return !row.degree && row.draftStopAfter === null;
  if (!row.degree) return row.stopAfter === null || row.claimed || row.passed;
  return (
    row.lifecycle === 'terminal' ||
    ['build', 'final_review'].includes(row.station) ||
    row.claimed ||
    row.passed
  );
}
