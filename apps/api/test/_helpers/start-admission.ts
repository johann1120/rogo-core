import type { StopPointSource } from '@rogo/api-schemas';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { writeDecided } from '../../src/change-requests/core/run-history/cr-store-write.js';
// The start admission in memory, for the integration harness
// (_plans/functional-areas/functional-area-hierarchy.md, 5.3; the port is
// `src/dispatch/core/ports/StartAdmission.port.ts`). It reads what the Prisma adapter reads under its
// lock — the customer's started work from the in-memory store through `FakePipelineFacts`
// (which mirrors `PrismaPipelineFacts` fact for fact), the merges the Dispatcher recorded, the
// live permissions and the switch — and decides with the same `decideAdmission`, so the hold is
// `core/dispatch/hold.ts`'s here too. One admission at a time, as the adapter's advisory lock
// makes them (one queue for every customer: a spec has one), so two starts at once are decided
// one after the other and the second reads the first's claim as started work.

import {
  sameStopArrival,
  stopArrivalOf,
  stopReleaseClaimOf,
} from '../../src/change-requests/core/domain/stop-arrival.js';
import {
  type StopAfter,
  type StopAfterSetting,
  stopOf,
  stopSelectionOf,
} from '../../src/change-requests/core/domain/stop-point.js';
import { FakePipelineFacts } from '../../src/change-requests/core/pipeline/in-flight/__fakes__/FakePipelineFacts.js';
import { placeFactsOfProgress } from '../../src/change-requests/core/pipeline/in-flight/place-facts.js';
import { projectedDesignOutputs } from '../../src/change-requests/core/pipeline/in-flight/projected-designs.js';
import type { PipelineView } from '../../src/change-requests/core/ports/PipelineView.port.js';
import type { CapabilityMap } from '../../src/dispatch/core/ports/CapabilityMap.port.js';
import type { IDispatchStore } from '../../src/dispatch/core/ports/DispatchStore.port.js';
import type {
  Admission,
  AdmitOptions,
  ReleaseAdmission,
  ReleaseOptions,
  StartAdmission,
} from '../../src/dispatch/core/ports/StartAdmission.port.js';
import {
  type AdmissionRow,
  type AdmissionWorld,
  decideAdmission,
  decideRelease,
} from '../../src/dispatch/infrastructure/data/prisma/admission-decision.js';
import type { RepositoryAreaMap } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import type { IOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import {
  AlreadyStartedError,
  ChangeRequestNotFoundError,
} from '../../src/shared/core/domain/errors.js';
import {
  fakeCrEvidenceRows,
  fakeCrSnapshot,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import type { WorkItemsInFlight } from '../../src/work-tracking/core/ports/WorkItemsInFlight.port.js';
import { EVERYONE } from './tool-call.js';

// No change request completed after it: only the completed ones still waited for are read.
const NEVER = new Date(8.64e15);

export interface FakeStartAdmissionDeps {
  store: InMemoryStore;
  org: Pick<IOrgDirectory, 'customerOfRepository' | 'repositoryIdsOf'>;
  dispatch: Pick<IDispatchStore, 'acts' | 'permissionsOf' | 'mergesSeen'>;
  capabilities: CapabilityMap;
  workItems?: Pick<WorkItemsInFlight, 'links'>;
  pipeline?: Pick<PipelineView, 'states'>;
  decision?: (repositoryId: string) => Promise<'hold' | 'shadow' | 'degree'>;
  areaMap: (repositoryId: string) => Promise<RepositoryAreaMap | null>;
  claim: (
    changeRequestId: string,
    by: string,
    stopAfter: StopAfter | null,
    source?: StopPointSource,
  ) => Promise<boolean>;
  // The release claim (_plans/mvp-rework/10-cr-orchestration.md).
  // The repository's resolved `dispatcher.stopAfter`; absent: none.
  stopAfter?: (repositoryId: string) => Promise<StopAfterSetting>;
}

export class FakeStartAdmission implements StartAdmission {
  // Every admission answered, in order; a claim lost rejects and is not kept.
  readonly answered: { changeRequestId: string; options: AdmitOptions; admission: Admission }[] =
    [];
  // Every release answered, in order (10).
  readonly released: {
    changeRequestId: string;
    options: ReleaseOptions;
    admission: ReleaseAdmission;
  }[] = [];
  // Every held release's pause recorded, in order.
  readonly heldPauses: { changeRequestId: string; waitsFor: string[] }[] = [];
  private readonly facts: FakePipelineFacts;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FakeStartAdmissionDeps) {
    this.facts = new FakePipelineFacts(deps.store);
  }

  admit(changeRequestId: string, options: AdmitOptions): Promise<Admission> {
    const run = this.tail.then(() => this.once(changeRequestId, options));
    this.tail = run.catch(() => null);
    return run;
  }

  admitRelease(changeRequestId: string, options: ReleaseOptions): Promise<ReleaseAdmission> {
    const run = this.tail.then(() => this.releaseOnce(changeRequestId, options));
    this.tail = run.catch(() => null);
    return run;
  }

  recordHeldPause(changeRequestId: string, waitsFor: readonly string[]): Promise<void> {
    this.heldPauses.push({ changeRequestId, waitsFor: [...waitsFor] });
    return Promise.resolve();
  }

  private async once(changeRequestId: string, options: AdmitOptions): Promise<Admission> {
    const [candidate] = await this.facts.byIds([changeRequestId]);
    if (candidate === undefined) throw new ChangeRequestNotFoundError(changeRequestId);
    const projection = this.deps.store.crProjections.get(changeRequestId);
    if (projection?.state.crId !== changeRequestId)
      throw new Error(`Missing canonical start state for ${changeRequestId}`);
    if (projection.state.lifecycle.kind !== 'draft' || candidate.startedBy !== null)
      throw new AlreadyStartedError(changeRequestId);
    // With a stop, no hold is asked: designs run in parallel (10). An exempt start gets none.
    let stopAfter = options.exempt
      ? null
      : stopOf((await this.deps.stopAfter?.(candidate.repositoryId)) ?? 'none');
    let setting: 'dispatcher.stopAfter' | 'dispatcher.decision' = 'dispatcher.stopAfter';
    if (
      !options.exempt &&
      stopAfter === null &&
      (await this.deps.decision?.(candidate.repositoryId)) === 'degree'
    ) {
      stopAfter = 'release_planner';
      setting = 'dispatcher.decision';
    }
    const saved = await getCrStore().read(changeRequestId);
    const { source: stopSource } = stopSelectionOf(saved?.view.control?.stop, stopAfter, () => ({
      kind: 'repository_policy',
      repositoryId: candidate.repositoryId,
      setting,
      selectedAt: new Date().toISOString(),
    }));
    let admission: Admission;
    if (options.exempt) admission = { admitted: true };
    else if (stopAfter === null) {
      const { started, world } = await this.worldOf(candidate.repositoryId);
      admission = decideAdmission(
        { ...candidate, design: this.designOf(candidate.id) },
        started,
        world,
        options,
      );
    } else admission = { admitted: true, stopAfter, stopSource };
    if (
      admission.admitted &&
      !(await this.deps.claim(changeRequestId, options.by, stopAfter, stopSource))
    ) {
      throw new AlreadyStartedError(changeRequestId);
    }
    if (admission.admitted && options.acknowledged)
      await writeDecided(getCrStore(), changeRequestId, (read) =>
        read.view.control?.stop.predecessorsOverridden === true
          ? null
          : {
              opId: `predecessor-override:${changeRequestId}:g${String(read.generation)}`,
              change: {
                kind: 'stopSet',
                after: stopAfter,
                source: stopSource,
                predecessorsOverridden: true,
              },
            },
      );
    this.answered.push({ changeRequestId, options, admission });
    return admission;
  }

  private async releaseOnce(
    changeRequestId: string,
    options: ReleaseOptions,
  ): Promise<ReleaseAdmission> {
    const [candidate] = await this.facts.byIds([changeRequestId]);
    if (candidate === undefined) throw new ChangeRequestNotFoundError(changeRequestId);
    const { started, world, positions } = await this.worldOf(candidate.repositoryId);
    const row = this.deps.store.changeRequests.get(changeRequestId);
    const state = this.deps.store.crProjections.get(changeRequestId)?.state;
    const arrival = state === undefined ? null : stopArrivalOf(state);
    const claimed =
      row?.releasedAt != null && sameStopArrival(arrival, stopReleaseClaimOf(row.metadata));
    const link = (await this.deps.workItems?.links([candidate.id], EVERYONE))?.get(candidate.id);
    const admission = decideRelease(
      {
        ...candidate,
        ...(state === undefined ? {} : placeFactsOfProgress(state, positions.get(candidate.id))),
        predecessors: link?.predecessors ?? [],
        predecessorEnded:
          link?.readiness.kind === 'ended' &&
          this.deps.store.crDocuments.get(candidate.id)?.view.control?.stop
            .predecessorsOverridden !== true,
        design: this.designOf(candidate.id),
        changes: candidate.changeEvidence,
        stop: {
          arrival,
          passed: state?.control.stop.at != null && state.control.stop.passed,
          claimed,
        },
      },
      started,
      world,
      options,
    );
    if (admission.admitted && !claimed && row !== undefined) {
      this.deps.store.changeRequests.set(changeRequestId, {
        ...row,
        releasedAt: new Date(),
        releasedBy: options.by,
        metadata: { ...row.metadata, stopReleaseClaim: { ...options.arrival } },
      });
    }
    this.released.push({ changeRequestId, options, admission });
    return admission;
  }

  private designOf(crId: string) {
    const state = fakeCrSnapshot(this.deps.store, crId);
    if (state === null) throw new Error(`Missing canonical design state for ${crId}`);
    return projectedDesignOutputs({
      state,
      definition: this.deps.store.crDefinitions.get(crId) ?? null,
      recordsById: this.deps.store.activityRecords,
      evidenceById: fakeCrEvidenceRows(this.deps.store),
    });
  }

  // The customer's started work, its code maps, capabilities, permissions and switch, as the Prisma
  // adapter reads them under its lock.
  private async worldOf(candidateRepositoryId: string): Promise<{
    started: AdmissionRow[];
    world: AdmissionWorld;
    positions: Awaited<ReturnType<PipelineView['states']>>;
  }> {
    const customerId = await this.deps.org.customerOfRepository(candidateRepositoryId);
    const repositoryIds =
      customerId === null
        ? [candidateRepositoryId]
        : await this.deps.org.repositoryIdsOf(customerId);
    const seen =
      customerId === null
        ? []
        : (await this.deps.dispatch.mergesSeen(customerId)).map((m) => m.changeRequestId);
    const decision = (await this.deps.decision?.(candidateRepositoryId)) ?? 'hold';
    const open = await this.facts.open({ repositoryIds, doneSince: NEVER, unmerged: { seen } });
    const positions: Awaited<ReturnType<PipelineView['states']>> =
      (await this.deps.pipeline?.states(
        open.map((cr) => cr.id),
        { versioned: true },
      )) ?? new Map();
    // Keep drafts for the implementation order gate; only implementing rows enter the code window.
    const started: AdmissionRow[] = open
      .filter((cr) => decision === 'degree' || cr.status !== 'draft' || cr.startedBy !== null)
      .map((cr) => {
        const state = this.deps.store.crProjections.get(cr.id)?.state;
        const row = this.deps.store.changeRequests.get(cr.id);
        const claimed =
          row?.releasedAt != null &&
          sameStopArrival(
            state === undefined ? null : stopArrivalOf(state),
            stopReleaseClaimOf(row.metadata),
          );
        let implementing: boolean;
        if (decision === 'degree') {
          implementing =
            state !== undefined &&
            state.lifecycle.kind !== 'draft' &&
            (state.lifecycle.kind === 'terminal' ||
              ['build', 'final_review'].includes(placeFactsOfProgress(state).station) ||
              state.control.stop.passed ||
              claimed);
        } else if (state?.lifecycle.kind === 'draft') {
          implementing = (row?.stopAfter ?? null) === null;
        } else {
          implementing =
            (cr.stop?.stopAfter ?? null) === null || state?.control.stop.passed === true || claimed;
        }
        return {
          id: cr.id,
          number: cr.number,
          repositoryId: cr.repositoryId,
          status: cr.status,
          startedBy: cr.startedBy,
          startedAt: cr.startedAt,
          declaredAreas: cr.declaredAreas,
          changedFiles: cr.changedFiles,
          // The files its work touches (6.2), as the Prisma adapter reads them.
          changes: cr.changeEvidence,
          // Where its detailed design lands (10, "Designed areas"), as the Prisma adapter reads it.
          design: this.designOf(cr.id),
          // Its stop point (10): designing, it holds nothing.
          stopAfter: cr.stop?.stopAfter ?? null,
          ...(state === undefined ? {} : placeFactsOfProgress(state, positions.get(cr.id))),
          ...(cr.overlapIdentity === undefined ? {} : { overlapIdentity: cr.overlapIdentity }),
          stop: {
            arrival: state === undefined ? null : stopArrivalOf(state),
            passed: state?.control.stop.passed === true,
            claimed,
          },
          implementing,
          releasedAt: claimed ? (row.releasedAt ?? null) : (cr.stop?.releasedAt ?? null),
        };
      });
    const maps = new Map<string, RepositoryAreaMap>();
    for (const repositoryId of repositoryIds) {
      const map = await this.deps.areaMap(repositoryId);
      if (map !== null) maps.set(repositoryId, map);
    }
    return {
      started,
      positions,
      world: {
        decision,
        maps,
        capabilities: customerId === null ? [] : await this.deps.capabilities.of(customerId),
        permissions: customerId === null ? [] : await this.deps.dispatch.permissionsOf(customerId),
        acts: customerId === null ? false : await this.deps.dispatch.acts(customerId),
      },
    };
  }
}
