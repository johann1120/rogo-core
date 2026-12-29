import { declaredAreasOf } from '../../../core/domain/functional-area-list.js';
import { overlapIdentityOf } from '../../../core/pipeline/in-flight/overlap-identity.js';
import { overlapSourcesIn } from './PrismaCrStoreOverlapSources.js';
// The batch reads the in-flight view decides from
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a "The facts, in
// one batch"). A fixed number of queries whatever the number of change
// requests: the change requests, then one read per kind of fact for all of
// them at once — never a query per change request.
//
// Facts only, as recorded: no rule, no word, no Temporal.

import type { Prisma, PrismaClient } from '@prisma/client';
import type { UnreadableChangeRequest } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { computeAgentName } from '../../../../agent-execution/core/domain/agent-name.js';
import { nameAttributes } from '../../../../agent-execution/infrastructure/data/prisma/agent-entry-label.js';
import { roundUsd } from '../../../../models/core/domain/request-cost.js';
import { PrismaEventLogRepository } from '../../../../shared/infrastructure/data/prisma/PrismaEventLogRepository.js';
import type { DefinitionSnapshot } from '../../../core/domain/definition-snapshot.js';
import { failureClassOf } from '../../../core/domain/failure-class.js';
import { stopFactsOf } from '../../../core/domain/stop-point.js';
import type { WorkflowEventType } from '../../../core/domain/workflow.js';
import { currentRunPhasesOf } from '../../../core/pipeline/cr-store-phases.js';
import type {
  ChangeRequestFacts,
  FactsAsked,
  HostMerge,
  PhaseFacts,
  PipelineFactsReader,
  RecordFacts,
  StepInFacts,
  TicketFacts,
  UnmergedOptions,
} from '../../../core/pipeline/in-flight/facts.js';
import { nameHostMerges } from '../../../core/pipeline/in-flight/host-merges.js';
import {
  changeEvidenceOf,
  type PhaseChangeRow,
} from '../../../core/pipeline/in-flight/work-files.js';
import {
  CrProjectionUnavailableError,
  unreadableOf,
  withProjection,
} from '../../../core/pipeline/read-cr-state-view.js';
import type { CrProgressProjection } from '../../../core/ports/CrStateReader.port.js';
import type { ICrStore } from '../../../core/ports/CrStore.port.js';
import { getCrStore } from '../../../core/ports/CrStore.port.js';
import { statusOf } from '../../../core/state/status.js';
import {
  closerOutputsIn,
  factAttemptsIn,
  factOutputsIn,
  historicalDesignOutputsIn,
  mergedByIn,
  sessionCostsIn,
  typicalDurationsIn,
} from './PrismaCrStoreAttempts.js';
import { type InItsCrCurrentRun, inItsCrCurrentRun } from './PrismaCrStoreRunScope.js';
import { runPhaseViewsOf } from './PrismaCrStoreRuns.js';
import { readProjectedDesignOutputs } from './projected-design-outputs.js';
import { snapshotsIn, storedCrProjectionsOf } from './stored-cr-projections.js';

// A park, and what came right before it: the newest two of these per CR.
const PARK_EVENT_TYPES: WorkflowEventType[] = ['cr.blocked', 'cr.gate.max_cycles'];
const PARKS_PER_CR = 2;

// The only steps whose output a later read needs: the design triage (the
// assurance level a gate's budget is discounted by) and the closer (merged,
// the PR). Every other record's output stays in the database.
const OUTPUT_ACTIVITY_TYPES = ['design_triage', 'cr_closer'];

const CR_SELECT = {
  id: true,
  crNumber: true,
  repositoryId: true,
  title: true,
  status: true,
  metadata: true,
  definitionSnapshot: true,
  assuranceLevelPin: true,
  prUrl: true,
  briefSha: true,
  baseSha: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  pausedAt: true,
  startedBy: true,
  stopAfter: true,
  stoppedAt: true,
  releasedBy: true,
  releasedAt: true,
} satisfies Prisma.ChangeRequestSelect;

type CrRow = Prisma.ChangeRequestGetPayload<{ select: typeof CR_SELECT }>;

export class PrismaPipelineFacts implements PipelineFactsReader {
  // The park is read with the event log's own reader, so the one query that
  // knows how to take the newest events per CR lives in one place.
  private readonly events: PrismaEventLogRepository;

  // The CR store, where each change request's step-ins are read (one-cr-store 6.3).
  constructor(
    private readonly prisma: PrismaClient,
    private readonly store: () => Pick<ICrStore, 'read'>,
  ) {
    this.events = new PrismaEventLogRepository(prisma);
  }

  async history(input: { repositoryIds: string[]; cursor?: string; limit: number }) {
    const page = await getCrStore().index.terminal(input);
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
    if (input.repositoryIds.length === 0) return [];
    // The row's compatibility status and completion time never select live work.
    const heads = await this.prisma.changeRequest.findMany({
      where: { repositoryId: { in: input.repositoryIds } },
      select: { id: true },
    });
    const stored = await storedCrProjectionsOf(
      this.prisma,
      heads.map(({ id }) => id),
    );
    const projected = [...stored.values()];
    const byId = new Map(projected.map((projection) => [projection.state.crId, projection]));
    withProjection(
      heads,
      ({ id }) => id,
      (id) => byId.has(id),
      'pipeline_facts.open',
    );
    const seen = new Set(input.unmerged?.seen);
    const pending = projected.filter(
      ({ state }) =>
        input.unmerged !== undefined &&
        state.lifecycle.kind === 'terminal' &&
        state.lifecycle.outcome === 'completed' &&
        !seen.has(state.crId) &&
        state.delivery.mergeRecordRef === null &&
        state.delivery.closeRecordRef !== null,
    );
    const closers = await closerOutputsIn(
      this.prisma,
      pending.flatMap(({ state }) => state.delivery.closeRecordRef?.id ?? []),
    );
    const closerById = new Map(closers.map((row) => [row.id, row]));
    const unmerged = new Set(
      pending.flatMap(({ state }) => {
        const id = state.delivery.closeRecordRef?.id;
        const closer = id === undefined ? undefined : closerById.get(id);
        if (closer?.changeRequestId !== state.crId)
          throw new Error(
            `Pipeline facts cannot load exact closer ${String(id)} for ${state.crId}`,
          );
        const output = asObject(closer.outputData);
        return output['integrated'] === true && output['merged'] !== true ? [state.crId] : [];
      }),
    );
    const observed = await getCrStore().readMany(
      projected.map((projection) => projection.state.crId),
    );
    const awaitedMerges = new Map(
      [...observed].flatMap(([id, row]) =>
        row.view.hostMerge === undefined ? [] : [[id, row.view.hostMerge] as const],
      ),
    );
    const selected = projected.filter(
      ({ state }) =>
        state.lifecycle.kind !== 'terminal' ||
        (state.lifecycle.outcome === 'completed' &&
          (new Date(state.lifecycle.at) >= input.doneSince ||
            new Date(awaitedMerges.get(state.crId)?.at ?? 0) >= input.doneSince ||
            unmerged.has(state.crId))),
    );
    const crs = await this.prisma.changeRequest.findMany({
      where: { id: { in: selected.map(({ state }) => state.crId) } },
      select: CR_SELECT,
      orderBy: { createdAt: 'asc' },
    });
    return this.withFacts(crs, 'overlap', selected);
  }

  async byIds(changeRequestIds: string[], asked?: FactsAsked): Promise<ChangeRequestFacts[]> {
    if (changeRequestIds.length === 0) return [];
    const crs = await this.prisma.changeRequest.findMany({
      where: { id: { in: changeRequestIds } },
      select: CR_SELECT,
      orderBy: { createdAt: 'asc' },
    });
    return this.withFacts(crs, asked);
  }

  // One read: the closer's records of the repository's change requests whose
  // `mergeSha` is one of these. The closer runs once per CR; a CR merged twice
  // (a redo of the closer) names the same CR either way.
  async unreadable(repositoryIds: string[]): Promise<UnreadableChangeRequest[]> {
    if (repositoryIds.length === 0) return [];
    // A change request with no progress in its CR store document (8.6: what had no `cr_state`).
    const candidates = await this.prisma.changeRequest.findMany({
      where: { repositoryId: { in: repositoryIds } },
      select: { id: true },
    });
    const progress = await storedCrProjectionsOf(
      this.prisma,
      candidates.map(({ id }) => id),
    );
    const rows = await this.prisma.changeRequest.findMany({
      where: {
        repositoryId: { in: repositoryIds },
        id: { notIn: [...progress.keys()] },
      },
      select: {
        id: true,
        crNumber: true,
        title: true,
        repositoryId: true,
        repository: { select: { name: true } },
      },
      orderBy: { crNumber: 'asc' },
    });
    return rows.map((row) => unreadableOf({ ...row, repositoryName: row.repository.name }));
  }

  async mergedBy(repositoryId: string, shas: readonly string[]): Promise<Map<string, string>> {
    return await mergedByIn(this.prisma, repositoryId, shas);
  }

  // One read: the repository's change requests a host merge names, by its pull
  // request's URL or its feature branch; the naming itself is `nameHostMerges`.
  async mergedOnHost(
    repositoryId: string,
    merges: readonly HostMerge[],
  ): Promise<Map<string, string>> {
    const pulls = [...new Set(merges.flatMap((m) => m.pullRequest ?? []))];
    const branches = [...new Set(merges.flatMap((m) => m.branches))];
    if (pulls.length === 0 && branches.length === 0) return new Map();
    const crs = await this.prisma.changeRequest.findMany({
      where: {
        repositoryId,
        OR: [
          ...pulls.map((n) => ({ prUrl: { endsWith: `/pull/${String(n)}` } })),
          ...(branches.length === 0 ? [] : [{ featureBranchName: { in: branches } }]),
        ],
      },
      select: { id: true, prUrl: true, featureBranchName: true },
      orderBy: { createdAt: 'asc' },
    });
    const named = nameHostMerges(merges, crs);
    for (const merge of merges) {
      const id = named.get(merge.sha);
      const at = merge.at;
      if (id === undefined || at === undefined) continue;
      const current = await getCrStore().read(id);
      if (
        current?.view.progress?.state.lifecycle.kind !== 'terminal' ||
        current.view.progress.state.lifecycle.outcome !== 'completed'
      )
        continue;
      await this.prisma.$transaction((tx) =>
        getCrStore().applyIn(tx, id, `host-merge:${merge.sha}`, {
          kind: 'hostMergeObserved',
          sha: merge.sha,
          at,
        }),
      );
    }
    return named;
  }

  // Only records that succeeded count: a failed run's time says nothing about
  // how long the step takes. A seeded record is a copy of another CR's, with
  // that CR's times; counted again, one run would weigh as many.
  async typicalDurations(input: {
    since: Date;
    percentile: number;
    minRuns: number;
  }): Promise<Map<string, number>> {
    return await typicalDurationsIn(this.prisma, input);
  }

  // Each change request's progress that has one, from its CR store document (one-cr-store 8.6).
  private async projectionsOf(ids: readonly string[]): Promise<CrProgressProjection[]> {
    const stored = await storedCrProjectionsOf(this.prisma, ids);
    return [...stored.values()];
  }

  // Everything but the CRs themselves, one read per kind of fact, all at once.
  private async withFacts(
    crs: CrRow[],
    asked: FactsAsked | undefined,
    captured?: CrProgressProjection[],
  ): Promise<ChangeRequestFacts[]> {
    if (crs.length === 0) return [];
    const ids = crs.map((cr) => cr.id);
    const progress = captured ?? (await this.projectionsOf(ids));
    const progressById = new Map(progress.map((one) => [one.state.crId, one]));
    // The snapshot each fact reads: its record ids derived from the attempts' placement (8.5).
    const byId = await snapshotsIn(
      this.prisma,
      crs.flatMap((cr) => {
        const one = progressById.get(cr.id);
        return one === undefined
          ? []
          : [{ crId: cr.id, progress: one, definition: cr.definitionSnapshot }];
      }),
    );
    // Each CR's current run, read once for the record and phase reads (activity-data-model 5.1).
    const inCurrentRun = await inItsCrCurrentRun(this.prisma, ids);
    const [
      { byCr: records, startShas },
      phases,
      tickets,
      parks,
      costs,
      stepIns,
      designs,
      docs,
      sources,
    ] = await Promise.all([
      this.records(ids, inCurrentRun),
      this.phases(ids),
      this.tickets(ids),
      this.events.latestOfType(ids, PARK_EVENT_TYPES, PARKS_PER_CR),
      this.costs(ids),
      this.stepIns(ids),
      asked === undefined
        ? null
        : readProjectedDesignOutputs(
            this.prisma,
            ids,
            crs.map((cr) => {
              const projection = byId.get(cr.id);
              if (projection === undefined) throw new CrProjectionUnavailableError(cr.id);
              return { id: cr.id, state: projection.state, definition: cr.definitionSnapshot };
            }),
            inCurrentRun,
          ),
      // The stop each start set, as the CR store holds it (one-cr-store 7.6).
      getCrStore().readMany(ids),
      asked === 'overlap' ? overlapSourcesIn(this.prisma, ids) : null,
    ]);
    const parksByCr = groupBy(parks, (e) => e.changeRequestId);
    return crs.map((cr) => {
      const projection = byId.get(cr.id);
      if (projection === undefined) throw new CrProjectionUnavailableError(cr.id);
      const state = projection.state;
      const phaseIds = new Set(state.phases.map((phase) => phase.id));
      const crPhases = (phases.get(cr.id) ?? []).filter((phase) => phaseIds.has(phase.facts.id));
      const cost = costs.get(cr.id);
      const mergeOrders = docs.get(cr.id)?.view.mergeOrders;
      const hostMerge = docs.get(cr.id)?.view.hostMerge;
      const design = designs?.get(cr.id);
      if (designs !== null && design === undefined)
        throw new Error(`Missing canonical design selection for ${cr.id}`);
      return {
        projection,
        ...(hostMerge === undefined ? {} : { hostMerge }),
        ...(mergeOrders === undefined ? {} : { mergeOrders }),
        id: cr.id,
        number: cr.crNumber,
        repositoryId: cr.repositoryId,
        title: cr.title,
        status: statusOf(state),
        declaredAreas: declaredAreasOf(cr.metadata),
        ...(design !== undefined && { design }),
        ...(design !== undefined &&
          sources !== null && {
            overlapSources: sources.get(cr.id) ?? null,
            overlapIdentity: overlapIdentityOf(
              cr.id,
              design,
              currentRunPhasesOf(docs.get(cr.id)?.view),
              cr.baseSha,
              {
                ...docs.get(cr.id)?.view,
                generation: projection.state.generation,
                sources: sources.get(cr.id) ?? null,
              },
            ),
          }),
        // Null until started. What it froze is what it runs, a seeded CR's
        // slice included (the snapshot service re-joins that slice for show).
        definition: (cr.definitionSnapshot ?? null) as DefinitionSnapshot | null,
        assuranceLevelPin: cr.assuranceLevelPin,
        createdAt: cr.createdAt,
        startedAt: cr.startedAt,
        completedAt: state.lifecycle.kind === 'terminal' ? new Date(state.lifecycle.at) : null,
        pausedAt: state.control.pausedSince === null ? null : new Date(state.control.pausedSince),
        startedBy: cr.startedBy,
        stop: stopFactsOf(docs.get(cr.id)?.view.control?.stop, {
          releasedBy: cr.releasedBy,
          releasedAt: cr.releasedAt,
        }),
        prUrl: state.delivery.pr?.url ?? null,
        briefSha: cr.briefSha,
        baseSha: cr.baseSha,
        startSha: startShas.get(cr.id) ?? null,
        records: records.get(cr.id) ?? [],
        phases: state.phases.map((phase) => ({
          id: phase.id,
          number: phase.number,
          status: phase.status,
        })),
        tickets: tickets.get(cr.id) ?? [],
        parks: parksByCr.get(cr.id) ?? [],
        costUsd: cost === undefined ? 0 : cost,
        changedFiles: codeFilesOf(crPhases.map(({ files }) => files)),
        changeEvidence: changeEvidenceOf(crPhases.map(({ change }) => change)),
        stepIn:
          state.park?.sourceRef?.kind === 'step_in'
            ? (stepIns.get(state.park.sourceRef.id) ?? null)
            : null,
      };
    });
  }

  // Each CR's stopped step-in, waiting for its person's carry-on (04-join-any-session).
  private async stepIns(crIds: string[]): Promise<Map<string, StepInFacts>> {
    const reads = await Promise.all(crIds.map((crId) => this.store().read(crId)));
    return new Map(
      reads.flatMap((read) =>
        (read?.view.stepIns ?? []).map((stepIn): [string, StepInFacts] => [
          stepIn.id,
          {
            id: stepIn.id,
            by: stepIn.requestedBy,
            since: new Date(stepIn.stoppedAt ?? stepIn.requestedAt),
            conversationId: stepIn.conversationId,
          },
        ]),
      ),
    );
  }

  // Every record, oldest first, with its activity's mode and who ran it. The
  // agent has no name column: it is computed from the row, with the model
  // word the Presets page gives it, as every other read names it. With them,
  // each CR's start commit: its `request_intake` record's `deliveredSha`. Each CR's current run
  // only (activity-data-model 5.1): the current step and the stations are this run's; the intake
  // sits outside runs and is always read.
  private async records(
    crIds: string[],
    inCurrentRun: InItsCrCurrentRun,
  ): Promise<{
    byCr: Map<string, RecordFacts[]>;
    startShas: Map<string, string>;
  }> {
    const [rows, outputs] = await Promise.all([
      factAttemptsIn(this.prisma, crIds, inCurrentRun),
      this.outputs(crIds, inCurrentRun),
    ]);
    const byCr = new Map<string, RecordFacts[]>();
    const startShas = new Map<string, string>();
    for (const row of rows) {
      // The first that succeeded, as every step after intake reads it.
      if (
        row.activityType === 'request_intake' &&
        row.status === 'success' &&
        row.deliveredSha !== null &&
        !startShas.has(row.changeRequestId)
      ) {
        startShas.set(row.changeRequestId, row.deliveredSha);
      }
      const input = asObject(row.inputData);
      const list = byCr.get(row.changeRequestId) ?? [];
      list.push({
        id: row.id,
        activityType: row.activityType,
        status: row.status,
        mode: row.activity.mode === 'system' ? 'system' : 'agent',
        stepKey: typeof input['stepKey'] === 'string' ? input['stepKey'] : null,
        cycle: numberOrNull(asObject(input['parameters'])['cycle']),
        phaseId: row.phaseId,
        agentName:
          row.agent === null
            ? null
            : computeAgentName({
                ...row.agent,
                ...nameAttributes(row.agent),
              }),
        correlationId: row.correlationId,
        errorMessage: row.errorMessage,
        attemptNumber: row.attemptNumber,
        failureClass: failureClassOf(row.failureClass),
        outputData: outputs.get(row.id) ?? null,
        startedAt: row.startedAt,
        completedAt: row.completedAt,
        lastProgressAt: row.lastProgressAt,
        createdAt: row.createdAt,
      });
      byCr.set(row.changeRequestId, list);
    }
    return { byCr, startShas };
  }

  // `output_data` of the few steps a later read needs it of, by record id.
  // Its own read: every other step's output can be a whole document, and
  // loading it for tens of CRs to throw it away is the cost this avoids. The
  // design steps' only as far as the designed areas read them (`designOutputs`).
  private async outputs(
    crIds: string[],
    inCurrentRun: InItsCrCurrentRun,
  ): Promise<Map<string, Record<string, unknown>>> {
    const [rows, designs] = await Promise.all([
      factOutputsIn(this.prisma, crIds, OUTPUT_ACTIVITY_TYPES, inCurrentRun),
      historicalDesignOutputs(this.prisma, crIds),
    ]);
    return new Map([
      ...rows.flatMap((r) =>
        r.outputData === null ? [] : [[r.id, asObject(r.outputData)] as const],
      ),
      ...designs.map((d) => [d.id, d.output] as const),
    ]);
  }

  // The phases not superseded of each change request's current run, by number, each with what
  // its commit changed — from the CR store documents (one-cr-store 6.2, `currentRunPhasesOf`).
  private async phases(
    crIds: string[],
  ): Promise<Map<string, { facts: PhaseFacts; files: unknown; change: PhaseChangeRow }[]>> {
    const views = await runPhaseViewsOf(this.prisma, crIds);
    const byCr = new Map<string, { facts: PhaseFacts; files: unknown; change: PhaseChangeRow }[]>();
    for (const [crId, view] of views) {
      const phases = currentRunPhasesOf(view);
      if (phases.length === 0) continue;
      byCr.set(
        crId,
        phases.map((phase) => ({
          facts: { id: phase.id, number: phase.phaseNumber, status: phase.status },
          files: phase.changes?.files ?? [],
          // No capture is null here, apart from a capture of nothing (`changeEvidenceOf`).
          change: { committed: phase.commitSha !== null, files: phase.changes?.files ?? null },
        })),
      );
    }
    return byCr;
  }

  // Pending tickets only, oldest first.
  private async tickets(crIds: string[]): Promise<Map<string, TicketFacts[]>> {
    const rows = await this.prisma.interactiveTicket.findMany({
      where: { changeRequestId: { in: crIds }, status: 'pending' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        changeRequestId: true,
        kind: true,
        activityType: true,
        phaseId: true,
        stepKey: true,
        assigneeUserId: true,
        createdAt: true,
      },
    });
    const byCr = new Map<string, TicketFacts[]>();
    for (const row of rows) {
      const list = byCr.get(row.changeRequestId) ?? [];
      list.push({
        id: row.id,
        kind: ticketKindOf(row.kind),
        activityType: row.activityType,
        phaseId: row.phaseId,
        stepKey: row.stepKey,
        assigneeUserId: row.assigneeUserId,
        createdAt: row.createdAt,
      });
      byCr.set(row.changeRequestId, list);
    }
    return byCr;
  }

  // What each CR's finished sessions cost, with the null rule of
  // `domain/request-cost.ts`: one unpriced session makes the whole unpriced,
  // never a partial sum. A running session is left out — it has no cost yet,
  // and would read as unpriced. A CR with no finished session is absent here
  // and costs 0.
  private async costs(crIds: string[]): Promise<Map<string, number | null>> {
    const rows = await sessionCostsIn(this.prisma, crIds);
    return new Map(
      rows.map((r) => [
        r.change_request_id,
        r.unpriced || r.total === null ? null : roundUsd(r.total),
      ]),
    );
  }
}

// The design steps' outputs as far as a change request's designed areas read them
// (_plans/mvp-rework/10-cr-orchestration.md, "Designed areas"; `designedAreasOf`): a succeeded
// detailed design's hoisted `areas`, and a succeeded high-level design's `payload.mapProposal`
// (where a new functional area names its parent) and both designs' `payload.functionalAreas` (the
// list's new entries name theirs, 15-functional-domain-gates) — projected in the query, never the whole
// documents. Oldest first, as the records are read. Each CR's current run only, as the records
// they are merged into (activity-data-model 5.1).
async function historicalDesignOutputs(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  crIds: readonly string[],
): Promise<
  { id: string; changeRequestId: string; activityType: string; output: Record<string, unknown> }[]
> {
  // Projected in the CR store's query (one-cr-store 10.1).
  const rows = await historicalDesignOutputsIn(db, crIds);
  return rows.map((r) => ({
    id: r.id,
    changeRequestId: r.change_request_id,
    activityType: r.activity_type,
    output: asObject(r.output),
  }));
}

// ── Reading the JSON columns ────────────────────────────────────────────────

function asObject(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// The row's kind as the in-flight rule reads it; any kind it does not know is a person's step.
export function ticketKindOf(kind: string): TicketFacts['kind'] {
  return kind === 'auto_session' || kind === 'user_session' || kind === 'ask' ? kind : 'human';
}

// `metadata.areas`, read as every screen reads it (`apps/web/src/change-requests/lib/crAreas.ts`):
// the analyst's classification, entries with an area and a role, in order.
// `unmapped` is not an area anything can touch, so it is left out. As
// recorded: an id the code map has since renamed or split is kept as written
// (stores are not rewritten) and resolves where the map is read, in
// `placeChanges` — the one reader of these ids, which holds the repository's
// index (_plans/functional-areas/functional-area-hierarchy.md, step 2.4).
//
// A `new` entry of the functional area list's projection (15-functional-domain-gates) is in no
// map yet: it counts as its `parent` (10's rule — conservative, the parent meets every child), or
// as itself when it is a new root.
export { declaredAreasOf } from '../../../core/domain/functional-area-list.js';

// The code files the phases' commits changed, each once, in phase order.
// `_rogo/` bookkeeping (`pipeline: true`) is the pipeline's own record, not a
// change to the code, and is left out.
export function codeFilesOf(phaseFiles: unknown[]): string[] {
  const paths = new Set<string>();
  for (const files of phaseFiles) {
    if (!Array.isArray(files)) continue;
    for (const file of files as unknown[]) {
      const { path, pipeline } = asObject(file);
      if (typeof path === 'string' && pipeline === false) paths.add(path);
    }
  }
  return [...paths];
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  return groups;
}
