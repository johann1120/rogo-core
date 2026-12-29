import { FakeProducedDocumentRepository } from '../../../../../shared/core/ports/__fakes__/FakeProducedDocumentRepository.js';
import { currentRunPhasesOf } from '../../cr-store-phases.js';
import { overlapIdentityOf } from '../overlap-identity.js';
import { selectOverlapSources } from '../overlap-sources.js';
// PipelineView's batch facts over the in-memory store the other fakes write —
// what the integration suite and the PipelineView contract's fake run read.
// It mirrors `PrismaPipelineFacts` fact for fact: the same CRs, the same
// declared areas and code files, the newest two parks, the cost null rule and
// the percentile.
//
// Current state is the durable projection; persisted rows supply metadata and immutable history.

import { UNMAPPED_AREA, type UnreadableChangeRequest } from '@rogo/api-schemas';
import { roundUsd } from '../../../../../models/core/domain/request-cost.js';
import type { ChangeRequest } from '../../../../../shared/core/domain/types.js';
import { FakeCrStateProjection } from '../../../../../shared/core/ports/__fakes__/FakeCrStateProjection.js';
import {
  FakeCrStore,
  fakeCrEvidenceRows,
} from '../../../../../shared/core/ports/__fakes__/FakeCrStore.js';
import type {
  ActivityRecordRow,
  InMemoryStore,
} from '../../../../../shared/core/ports/__fakes__/store.js';
import { currentRunScopeFromHistory } from '../../../domain/run-history-scope.js';
import { stopFactsOf } from '../../../domain/stop-point.js';
import type { CrStateProjection } from '../../../ports/CrStateReader.port.js';
import { getStepIns } from '../../../ports/StepIns.port.js';
import { statusOf } from '../../../state/status.js';
import { validatedCrProjection } from '../../../state/validated-projection.js';
import {
  CrProjectionUnavailableError,
  unreadableOf,
  withProjection,
} from '../../read-cr-state-view.js';
import type {
  ChangeRequestFacts,
  FactsAsked,
  HostMerge,
  PipelineFactsReader,
  RecordFacts,
  TicketFacts,
  UnmergedOptions,
} from '../facts.js';
import { nameHostMerges } from '../host-merges.js';
import {
  projectedAuthorityOrNull,
  projectedDesignOutputs,
  projectedProducerDeliveries,
} from '../projected-designs.js';
import { changeEvidenceOf } from '../work-files.js';

const PARK_EVENT_TYPES = new Set(['cr.blocked', 'cr.gate.max_cycles']);
const PARKS_PER_CR = 2;
// The design steps' too: the designed areas (_plans/mvp-rework/10-cr-orchestration.md).
const OUTPUT_ACTIVITY_TYPES = new Set([
  'design_triage',
  'cr_closer',
  'detailed_design',
  'solution_architect',
]);

export class FakePipelineFacts implements PipelineFactsReader {
  constructor(private readonly store: InMemoryStore) {}

  async history(input: { repositoryIds: string[]; cursor?: string; limit: number }) {
    const page = await new FakeCrStore(this.store).index.terminal(input);
    const facts = await this.byIds(page.ids);
    const ordered = new Map(facts.map((cr) => [cr.id, cr]));
    return {
      facts: page.ids.flatMap((id) => {
        const cr = ordered.get(id);
        return cr === undefined ? [] : [cr];
      }),
      nextCursor: page.nextCursor,
    };
  }
  async open(input: {
    repositoryIds: string[];
    doneSince: Date;
    unmerged?: UnmergedOptions;
  }): Promise<ChangeRequestFacts[]> {
    const candidates = await this.withProjection(
      this.crs().filter((cr) => input.repositoryIds.includes(cr.repositoryId)),
      'pipeline_facts.open',
    );
    const projected = await Promise.all(
      candidates.map(async (cr) => {
        const projection = await this.projectionOf(cr.id);
        return { cr, projection };
      }),
    );
    const unmerged = new Set(
      projected
        .filter(({ cr, projection }) => {
          if (input.unmerged === undefined) return false;
          const id = projection.state.delivery.closeRecordRef?.id;
          const closer = id === undefined ? undefined : this.store.activityRecords.get(id);
          return unmergedOf(
            {
              id: cr.id,
              projection,
              records: closer?.changeRequestId === cr.id ? [closer] : [],
            },
            input.unmerged,
          );
        })
        .map(({ cr }) => cr.id),
    );
    const selected = projected.filter(
      ({ cr, projection: { state } }) =>
        state.lifecycle.kind !== 'terminal' ||
        (state.lifecycle.outcome === 'completed' &&
          (new Date(state.lifecycle.at) >= input.doneSince ||
            new Date(this.store.crDocuments.get(cr.id)?.view.hostMerge?.at ?? 0) >=
              input.doneSince ||
            unmerged.has(cr.id))),
    );
    return Promise.all(selected.map(({ cr, projection }) => this.factsOf(cr, projection)));
  }

  async byIds(changeRequestIds: string[], asked?: FactsAsked): Promise<ChangeRequestFacts[]> {
    const ids = new Set(changeRequestIds);
    return Promise.all(
      this.crs()
        .filter((cr) => ids.has(cr.id))
        .map(async (cr) => {
          const facts = await this.factsOf(cr);
          if (asked === undefined) delete facts.design;
          if (asked !== 'overlap') {
            delete facts.overlapSources;
            delete facts.overlapIdentity;
          }
          return facts;
        }),
    );
  }

  async unreadable(repositoryIds: string[]): Promise<UnreadableChangeRequest[]> {
    const asked = new Set(repositoryIds);
    const reader = new FakeCrStateProjection(this.store);
    const out: UnreadableChangeRequest[] = [];
    for (const cr of this.crs()) {
      if (!asked.has(cr.repositoryId) || (await reader.read(cr.id)) !== null) continue;
      out.push(
        unreadableOf({
          ...cr,
          repositoryName: this.store.repositories.get(cr.repositoryId)?.name ?? '',
        }),
      );
    }
    return out;
  }

  mergedBy(repositoryId: string, shas: readonly string[]): Promise<Map<string, string>> {
    const asked = new Set(shas);
    const out = new Map<string, string>();
    for (const r of this.store.activityRecords.values()) {
      if (r.activityType !== 'cr_closer') continue;
      if (this.store.changeRequests.get(r.changeRequestId)?.repositoryId !== repositoryId) continue;
      const sha = r.outputData?.['mergeSha'];
      if (typeof sha === 'string' && asked.has(sha)) out.set(sha, r.changeRequestId);
    }
    return Promise.resolve(out);
  }

  async mergedOnHost(
    repositoryId: string,
    merges: readonly HostMerge[],
  ): Promise<Map<string, string>> {
    const named = nameHostMerges(
      merges,
      this.crs().filter((cr) => cr.repositoryId === repositoryId),
    );
    const port = new FakeCrStore(this.store);
    for (const merge of merges) {
      const id = named.get(merge.sha);
      if (id === undefined || merge.at === undefined) continue;
      const state = this.store.crProjections.get(id)?.state;
      if (state?.lifecycle.kind !== 'terminal' || state.lifecycle.outcome !== 'completed') continue;
      await port.applyIn(null, id, `host-merge:${merge.sha}`, {
        kind: 'hostMergeObserved',
        sha: merge.sha,
        at: merge.at,
      });
    }
    return named;
  }

  // The records that succeeded since then, a seeded copy left out, each
  // type's `percentile` interpolated as Postgres' `percentile_cont` does.
  typicalDurations(input: {
    since: Date;
    percentile: number;
    minRuns: number;
  }): Promise<Map<string, number>> {
    const byType = new Map<string, number[]>();
    for (const r of this.store.activityRecords.values()) {
      if (r.status !== 'success' || r.startedAt === null || r.completedAt === null) continue;
      if (r.completedAt < input.since || r.inputData?.['seededFrom'] !== undefined) continue;
      const list = byType.get(r.activityType) ?? [];
      list.push(r.completedAt.getTime() - r.startedAt.getTime());
      byType.set(r.activityType, list);
    }
    const out = new Map<string, number>();
    for (const [type, durations] of byType) {
      if (durations.length < input.minRuns) continue;
      out.set(type, Math.round(percentileCont(durations, input.percentile)));
    }
    return Promise.resolve(out);
  }

  private crs(): ChangeRequest[] {
    return [...this.store.changeRequests.values()].toSorted(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
    );
  }

  // As the real reader: a CR without a projection is left out of a list, not a failure of it.
  private async withProjection(crs: ChangeRequest[], where: string): Promise<ChangeRequest[]> {
    const projections = await new FakeCrStateProjection(this.store).readMany(
      crs.map((cr) => cr.id),
    );
    const has = new Set(projections.map((projection) => projection.state.crId));
    return withProjection(
      crs,
      (cr) => cr.id,
      (id) => has.has(id),
      where,
    );
  }

  private async projectionOf(crId: string): Promise<CrStateProjection> {
    const projection = await new FakeCrStateProjection(this.store).read(crId);
    if (projection === null) throw new CrProjectionUnavailableError(crId);
    return { ...projection, state: validatedCrProjection(crId, projection) };
  }

  private async factsOf(
    cr: ChangeRequest,
    captured?: CrStateProjection,
  ): Promise<ChangeRequestFacts> {
    const projection = captured ?? (await this.projectionOf(cr.id));
    const state = projection.state;
    const status = statusOf(state);
    const times = {
      startedAt: cr.startedAt ?? null,
      completedAt: state.lifecycle.kind === 'terminal' ? new Date(state.lifecycle.at) : null,
      pausedAt: state.control.pausedSince === null ? null : new Date(state.control.pausedSince),
    };
    const stepIn =
      state.park?.sourceRef?.kind === 'step_in'
        ? await getStepIns().get(state.park.sourceRef.id)
        : null;
    if (stepIn !== null && stepIn.changeRequestId !== cr.id)
      throw new Error('Projected step-in belongs to another CR');
    // The current run's records, as the Prisma reader (activity-data-model 5.1).
    const scope = await currentRunScopeFromHistory(cr.id);
    const records = [...this.store.activityRecords.values()]
      .filter((r) => r.changeRequestId === cr.id && scope.includes(r))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const design = projectedDesignOutputs({
      state,
      definition: this.store.crDefinitions.get(cr.id) ?? null,
      recordsById: new Map(records.map((record) => [record.id, record])),
      evidenceById: fakeCrEvidenceRows(this.store),
    });
    const deliveries = projectedAuthorityOrNull(() =>
      projectedProducerDeliveries(
        {
          state,
          definition: this.store.crDefinitions.get(cr.id) ?? null,
          recordsById: new Map(records.map((record) => [record.id, record])),
          evidenceById: fakeCrEvidenceRows(this.store),
        },
        ['solution_architect', 'detailed_design', 'release_planner'],
      ),
    );
    const sources =
      deliveries === null
        ? null
        : selectOverlapSources({
            brief: cr.requirements ?? null,
            metadata: { title: cr.title, declaredAreas: declaredAreasOf(cr.metadata) },
            deliveries,
            revisions: await new FakeProducedDocumentRepository(this.store).revisionMetadata(cr.id),
            intakeRecordIds: records
              .filter((r) => r.activityType === 'request_intake')
              .map((r) => r.id),
          });
    const mergeOrders = this.store.crDocuments.get(cr.id)?.view.mergeOrders;
    const hostMerge = this.store.crDocuments.get(cr.id)?.view.hostMerge;
    return {
      ...(hostMerge === undefined ? {} : { hostMerge }),
      projection,
      ...(mergeOrders === undefined ? {} : { mergeOrders }),
      design,
      overlapSources: sources,
      overlapIdentity: overlapIdentityOf(
        cr.id,
        design,
        currentRunPhasesOf(this.store.crDocuments.get(cr.id)?.view),
        cr.baseSha ?? null,
        { ...this.store.crDocuments.get(cr.id)?.view, generation: state.generation, sources },
      ),
      id: cr.id,
      number: cr.crNumber,
      repositoryId: cr.repositoryId,
      title: cr.title,
      status,
      declaredAreas: declaredAreasOf(cr.metadata),
      definition: this.store.crDefinitions.get(cr.id) ?? null,
      assuranceLevelPin: cr.assuranceLevelPin ?? null,
      createdAt: cr.createdAt,
      ...times,
      startedBy: cr.startedBy ?? null,
      // As the Postgres adapter: the stop the start set in the CR store (one-cr-store 7.6).
      stop: stopFactsOf(this.store.crDocuments.get(cr.id)?.view.control?.stop, {
        releasedBy: cr.releasedBy ?? null,
        releasedAt: cr.releasedAt ?? null,
      }),
      stepIn:
        stepIn === null
          ? null
          : {
              id: stepIn.id,
              by: stepIn.requestedBy,
              since: stepIn.stoppedAt ?? stepIn.requestedAt,
              conversationId: stepIn.conversationId,
            },
      prUrl: state.delivery.pr?.url ?? null,
      briefSha: cr.briefSha ?? null,
      baseSha: cr.baseSha ?? null,
      startSha:
        records.find((r) => r.activityType === 'request_intake' && r.status === 'success')
          ?.deliveredSha ?? null,
      records: records.map((r) => this.recordOf(r)),
      phases: state.phases.map((phase) => ({
        id: phase.id,
        number: phase.number,
        status: phase.status,
      })),
      tickets: this.ticketsOf(cr.id),
      parks: this.store.eventLog
        .filter((e) => e.changeRequestId === cr.id && PARK_EVENT_TYPES.has(e.eventType))
        .toSorted((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
        .slice(0, PARKS_PER_CR),
      // Every run's cost, as the Prisma reader's (the CR's whole cost).
      costUsd: this.costOf(
        new Set(
          [...this.store.activityRecords.values()]
            .filter((r) => r.changeRequestId === cr.id)
            .map((r) => r.id),
        ),
      ),
      changedFiles: this.codeFilesOf(state.phases.map((phase) => phase.id)),
      changeEvidence: changeEvidenceOf(
        state.phases.map((phase) => ({
          committed: (this.store.implementationPhases.get(phase.id)?.commitSha ?? null) !== null,
          files: this.store.phaseChanges.get(phase.id)?.files ?? null,
        })),
      ),
    };
  }

  private recordOf(r: ActivityRecordRow): RecordFacts {
    const parameters = r.inputData?.['parameters'];
    const cycle =
      parameters !== null && typeof parameters === 'object'
        ? (parameters as Record<string, unknown>)['cycle']
        : undefined;
    const stepKey = r.inputData?.['stepKey'];
    const agent = r.agentId === null ? undefined : this.store.agents.get(r.agentId);
    return {
      id: r.id,
      activityType: r.activityType,
      status: r.status,
      mode: this.store.activities.get(r.activityType)?.mode === 'system' ? 'system' : 'agent',
      stepKey: typeof stepKey === 'string' ? stepKey : null,
      cycle: typeof cycle === 'number' ? cycle : null,
      phaseId: r.phaseId,
      agentName: agent?.name ?? null,
      correlationId: r.correlationId,
      errorMessage: r.errorMessage,
      attemptNumber: r.attemptNumber,
      failureClass: r.failureClass ?? null,
      outputData: OUTPUT_ACTIVITY_TYPES.has(r.activityType) ? r.outputData : null,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      lastProgressAt: r.lastProgressAt ?? null,
      createdAt: r.createdAt,
    };
  }

  private ticketsOf(crId: string): TicketFacts[] {
    return [...this.store.interactiveTickets.values()]
      .filter((t) => t.changeRequestId === crId && t.status === 'pending')
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((t) => ({
        id: t.id,
        kind:
          t.kind === 'auto_session' || t.kind === 'user_session' || t.kind === 'ask'
            ? t.kind
            : 'human',
        activityType: t.activityType,
        phaseId: t.phaseId,
        stepKey: t.stepKey,
        assigneeUserId: t.assigneeUserId,
        createdAt: t.createdAt,
      }));
  }

  // Finished sessions only; one unpriced makes the whole unpriced; 0 with none.
  private costOf(recordIds: ReadonlySet<string>): number | null {
    let total = 0;
    for (const s of this.store.agentSessions.values()) {
      if (s.activityRecordId === null || !recordIds.has(s.activityRecordId)) continue;
      if (s.endedAt === null) continue;
      if (s.apiCostUsd === null) return null;
      total += s.apiCostUsd;
    }
    return roundUsd(total);
  }

  private codeFilesOf(phaseIds: string[]): string[] {
    const paths = new Set<string>();
    for (const id of phaseIds) {
      for (const file of this.store.phaseChanges.get(id)?.files ?? []) {
        if (!file.pipeline) paths.add(file.path);
      }
    }
    return [...paths];
  }
}

// Completed, integrated by a closer and merged by none, and not seen: as
// `PrismaPipelineFacts` keeps one for a reader that waits for its merge.
export function unmergedOf(
  cr: {
    id: string;
    projection?: CrStateProjection;
    records: { id: string; outputData: Record<string, unknown> | null }[];
  },
  unmerged: UnmergedOptions,
): boolean {
  if (cr.projection === undefined) throw new CrProjectionUnavailableError(cr.id);
  const state = cr.projection.state;
  if (
    state.lifecycle.kind !== 'terminal' ||
    state.lifecycle.outcome !== 'completed' ||
    unmerged.seen.includes(cr.id) ||
    state.delivery.mergeRecordRef !== null ||
    state.delivery.closeRecordRef === null
  )
    return false;
  const id = state.delivery.closeRecordRef.id;
  const closer = cr.records.find((record) => record.id === id);
  if (closer === undefined)
    throw new Error(`Pipeline facts cannot load exact closer ${id} for ${cr.id}`);
  return closer.outputData?.['integrated'] === true && closer.outputData['merged'] !== true;
}

// `metadata.areas` as every screen reads it: entries with an area and a role,
// `unmapped` left out, in order.
function declaredAreasOf(metadata: Record<string, unknown> | undefined): string[] {
  const raw = metadata?.['areas'];
  if (!Array.isArray(raw)) return [];
  const areas: string[] = [];
  for (const entry of raw as unknown[]) {
    if (entry === null || typeof entry !== 'object') continue;
    const { area, role, status, parent } = entry as Record<string, unknown>;
    if (typeof area !== 'string' || area === '' || area === UNMAPPED_AREA) continue;
    if (role !== 'primary' && role !== 'touched') continue;
    // A new functional area counts as its parent (15-functional-domain-gates), as the adapter's.
    const home = status === 'new' && typeof parent === 'string' && parent !== '' ? parent : area;
    if (!areas.includes(home)) areas.push(home);
  }
  return areas;
}

function percentileCont(values: number[], p: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  const at = p * (sorted.length - 1);
  const lower = sorted.at(Math.floor(at)) ?? 0;
  const upper = sorted.at(Math.ceil(at)) ?? lower;
  return lower + (upper - lower) * (at - Math.floor(at));
}
