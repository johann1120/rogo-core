// The CR workflow's published port, implemented over the CR side's own ports
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4c). Another
// feature creates, starts and reads change requests through this and nothing
// else; registered in `wiring.ts`.

import {
  crStatusSchema,
  type SubmitAssessmentInput,
  submitAssessmentSchema,
} from '@rogo/api-schemas';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { getSimilarityIndex } from '../../../platform/core/ports/SimilarityIndex.port.js';
import { withRunContext } from '../../../run-context.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { AlreadyStartedError } from '../../../shared/core/domain/errors.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getEventPublisher } from '../../../shared/core/ports/EventPublisher.port.js';
import { crDocsDirRel, crPlanFileRel } from '../deliverables/index.js';
import { stageOfActivity } from '../levels/levels.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import type {
  ChangeRequestBrief,
  ChangeRequestGateway,
  ChangeRequestSummary,
  CompletedFacts,
  CreatedChangeRequest,
  CreateWithIntakeInput,
  RestateDraftInput,
  StartChangeRequestOptions,
} from '../ports/ChangeRequestGateway.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import { getCrStateProjection } from '../ports/CrStateProjection.port.js';
import type { CrStateProjection } from '../ports/CrStateReader.port.js';
import { getCrStateReader } from '../ports/CrStateReader.port.js';
import { getPipelineView } from '../ports/PipelineView.port.js';
import { clearFor } from '../state/index.js';
import { statusOf } from '../state/status.js';
import { validatedCrProjection } from '../state/validated-projection.js';
import { classificationOf, indexSimilarity, recordOf } from './intake-result-writer.js';
import {
  CrProjectionUnavailableError,
  UNREADABLE_REASON,
  withProjection,
} from './read-cr-state-view.js';
import { startChangeRequest } from './start-change-request.js';

type SummaryRow = ChangeRequest & { repositoryName: string };

export interface GatewayOptions {
  // Where a best-effort write that failed is said.
  warn: (message: string, fields: Record<string, unknown>) => void;
}

export class CoreChangeRequestGateway implements ChangeRequestGateway {
  constructor(private readonly options: GatewayOptions) {}

  async createWithIntake(input: CreateWithIntakeInput): Promise<CreatedChangeRequest> {
    // Parsed, not trusted: the result is what every step after intake reads.
    const result: SubmitAssessmentInput = submitAssessmentSchema.parse(input.intakeResult);
    const { kind, metadata, functionalAreas } = classificationOf(result, input.kind ?? null);
    const { changeRequest, created } = await getChangeRequestService().createDraftWithIntake(
      {
        repositoryId: input.repositoryId,
        title: input.title,
        requirements: input.requirements,
        ...(input.description !== undefined && { description: input.description }),
        kind,
        ...(input.targetBranch !== undefined && { targetBranch: input.targetBranch }),
        ...(input.autoMerge !== undefined && { autoMerge: input.autoMerge }),
        originKey: originKeyOf(input.origin),
        metadata: { ...metadata, origin: input.origin, requestedAreas: input.areaIds },
        intakeOutput: recordOf(result, input.experiments),
        functionalAreas,
        assignments: input.assignments ?? [],
        briefSha: input.briefSha ?? null,
      },
      input.createdBy,
    );
    // The similarity entry follows the transaction, best-effort, as it
    // always did: the next request's query should find this work. Its row exists: in its frame
    // (run-logging 0.3).
    if (created) {
      await withRunContext({ changeRequestId: changeRequest.id }, () =>
        indexSimilarity(getSimilarityIndex, changeRequest, result, (error) => {
          this.options.warn('change_request.similarity.upsert_failed', {
            changeRequestId: changeRequest.id,
            error,
          });
        }),
      );
    }
    return {
      id: changeRequest.id,
      number: changeRequest.crNumber,
      repositoryId: changeRequest.repositoryId,
      created,
    };
  }

  start(
    changeRequestId: string,
    options: StartChangeRequestOptions,
  ): Promise<{ workflowId: string; correlationId: string }> {
    return startChangeRequest(changeRequestId, options);
  }

  async restateDraft(changeRequestId: string, input: RestateDraftInput): Promise<void> {
    const result: SubmitAssessmentInput = submitAssessmentSchema.parse(input.intakeResult);
    const { kind, metadata, functionalAreas } = classificationOf(result, input.kind ?? null);
    const restated = await getChangeRequestService().restateDraft(changeRequestId, {
      title: input.title,
      requirements: input.requirements,
      kind,
      metadata: { ...metadata, requestedAreas: input.areaIds },
      intakeOutput: recordOf(result, input.experiments),
      functionalAreas,
      assignments: input.assignments ?? [],
      briefSha: input.briefSha,
    });
    if (restated === null) throw new AlreadyStartedError(changeRequestId);
    await indexSimilarity(getSimilarityIndex, restated, result, (error) => {
      this.options.warn('change_request.similarity.upsert_failed', { changeRequestId, error });
    });
  }

  async cancelDraft(changeRequestId: string, reason: string): Promise<void> {
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (cr === null || (cr.startedBy ?? null) !== null) {
      throw new AlreadyStartedError(changeRequestId);
    }
    const projected = await getCrStateReader().read(changeRequestId);
    if (projected === null) throw new CrProjectionUnavailableError(changeRequestId);
    const state = validatedCrProjection(changeRequestId, projected);
    if (state.lifecycle.kind !== 'draft') throw new AlreadyStartedError(changeRequestId);
    const next = clearFor(state, {
      kind: 'terminal',
      outcome: 'cancelled',
      at: new Date().toISOString(),
    }).state;
    const write = await getCrStateProjection().cancelDraft(next, next.correlationId, reason);
    if (write.outcome !== 'stale') {
      if (write.event !== undefined) await getEventPublisher().publish(write.event);
      await getCrChangeNotifier().bump(changeRequestId, 'cr.status');
    }
  }

  async briefs(
    changeRequestIds: string[],
    viewer: Viewer,
  ): Promise<Map<string, ChangeRequestBrief>> {
    if (changeRequestIds.length === 0) return new Map();
    const rows = await getChangeRequestService().findSummaries(
      changeRequestIds,
      await visibleRepositories(viewer),
    );
    return new Map(
      rows.map((row) => [
        row.id,
        {
          requirements: row.requirements ?? '',
          documentsPath: crDocsDirRel(row.crNumber, row.slug),
          planPath: crPlanFileRel(row.crNumber, row.slug),
        },
      ]),
    );
  }

  // A few predecessors at a start: one records read each for the closer's merge.
  async completedFacts(
    changeRequestIds: string[],
    viewer: Viewer,
  ): Promise<Map<string, CompletedFacts>> {
    const found = await getChangeRequestService().findSummaries(
      changeRequestIds,
      await visibleRepositories(viewer),
    );
    const projections = await getCrStateReader().readMany(found.map((row) => row.id));
    const byId = new Map(projections.map((projection) => [projection.state.crId, projection]));
    const projected = withProjection(
      found,
      (row) => row.id,
      (id) => byId.has(id),
      'completed_facts',
    );
    const rows = projected.filter((row) => {
      const projection = byId.get(row.id);
      if (projection === undefined) throw new CrProjectionUnavailableError(row.id);
      return (
        projection.state.lifecycle.kind === 'terminal' &&
        projection.state.lifecycle.outcome === 'completed'
      );
    });
    if (rows.length === 0) return new Map();
    const changed = await getPipelineView().changedAreas(rows.map((row) => row.id));
    const out = new Map<string, CompletedFacts>();
    for (const row of rows) {
      const projection = byId.get(row.id);
      if (projection === undefined) throw new CrProjectionUnavailableError(row.id);
      out.set(row.id, {
        prUrl: projection.state.delivery.pr?.url ?? null,
        mergeSha: await mergeShaOf(projection),
        changed: (changed.get(row.id)?.areas.changed ?? []).map((area) => ({
          functionalAreaId: area.areaId,
          files: area.files,
        })),
        documentsPath: crDocsDirRel(row.crNumber, row.slug),
        requirements: row.requirements ?? '',
      });
    }
    return out;
  }

  async summaries(changeRequestIds: string[], viewer: Viewer): Promise<ChangeRequestSummary[]> {
    return await this.toSummaries(
      await getChangeRequestService().findSummaries(
        changeRequestIds,
        await visibleRepositories(viewer),
      ),
    );
  }

  async search(
    input: {
      repositoryIds: string[];
      q: string;
      limit: number;
    },
    viewer: Viewer,
  ): Promise<ChangeRequestSummary[]> {
    return await this.toSummaries(
      await getChangeRequestService().search({
        ...input,
        repositoryIds:
          (await visibleRepositories(viewer, input.repositoryIds)) ?? input.repositoryIds,
      }),
    );
  }

  async similar(
    input: {
      repositoryIds: string[];
      text: string;
      limit: number;
    },
    viewer: Viewer,
  ): Promise<ChangeRequestSummary[]> {
    // The index knows every repository's CRs; asked for more than the limit
    // so the ones outside these repositories can be dropped and still leave
    // enough.
    if (viewer.restrictedTo()) return [];
    const matches = await getSimilarityIndex().query(input.text, input.limit * 4);
    const rows = await getChangeRequestService().findSummaries(
      matches.map((match) => match.changeRequestId),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = matches.flatMap((match) => {
      const row = byId.get(match.changeRequestId);
      return row !== undefined && input.repositoryIds.includes(row.repositoryId) ? [row] : [];
    });
    return await this.toSummaries(ordered.slice(0, input.limit));
  }

  // Where each CR is and whether a person has to act come from PipelineView,
  // the one derivation the Dashboard and the CR page read too
  // (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a): a closed CR
  // with a leftover pending ticket waits on nobody.
  private async toSummaries(rows: SummaryRow[]): Promise<ChangeRequestSummary[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const projections = await getCrStateReader().readMany(ids);
    const byId = new Map(projections.map((projection) => [projection.state.crId, projection]));
    // Only a CR with a projection can be placed; one without is listed as unreadable.
    const states = await getPipelineView().states(ids.filter((id) => byId.has(id)));
    return rows.map((row): ChangeRequestSummary => {
      const projection = byId.get(row.id);
      // No state projection: still listed, as an error, with what its row says.
      if (projection === undefined) {
        const stored = crStatusSchema.safeParse(row.status);
        return {
          id: row.id,
          number: row.crNumber,
          displayNumber: `CR-${String(row.crNumber)}`,
          repositoryId: row.repositoryId,
          repositoryName: row.repositoryName,
          title: row.title,
          status: stored.success ? stored.data : 'blocked',
          state: null,
          stage: null,
          waitingForYou: false,
          prUrl: row.prUrl,
          completedAt: null,
          projection: null,
          unreadable: UNREADABLE_REASON,
          updatedAt: row.updatedAt.toISOString(),
          startedBy: row.startedBy ?? null,
        };
      }
      const pipeline = states.get(row.id);
      const state = pipeline?.state ?? null;
      return {
        unreadable: null,
        id: row.id,
        number: row.crNumber,
        displayNumber: `CR-${String(row.crNumber)}`,
        repositoryId: row.repositoryId,
        repositoryName: row.repositoryName,
        title: row.title,
        status: statusOf(projection.state),
        state,
        stage:
          projection.state.position.activityType === null
            ? null
            : (stageOfActivity(projection.state.position.activityType) ?? null),
        waitingForYou: state === 'yours',
        prUrl: projection.state.delivery.pr?.url ?? null,
        // A done CR's state holds since it completed.
        completedAt:
          projection.state.lifecycle.kind === 'terminal' &&
          projection.state.lifecycle.outcome === 'completed'
            ? projection.state.lifecycle.at
            : null,
        projection: {
          generation: projection.generation,
          seq: projection.seq,
          updatedAt: projection.updatedAt,
        },
        updatedAt: row.updatedAt.toISOString(),
        startedBy: row.startedBy ?? null,
      };
    });
  }
}

// The merge commit the closer recorded (`close-cr.ts`); null when it merged nothing (a PR left
// open) or a person merged it later on GitHub.
async function mergeShaOf(projection: CrStateProjection): Promise<string | null> {
  const ref = projection.state.delivery.mergeRecordRef;
  if (ref === null) return null;
  const records = await getActivityRecordRepository().listForChangeRequest(projection.state.crId);
  const closer = records.find((record) => record.id === ref.id);
  if (closer === undefined) throw new Error(`Referenced merge activity ${ref.id} is missing`);
  const sha = closer.outputData?.['mergeSha'];
  return typeof sha === 'string' && sha !== '' ? sha : null;
}

export function originKeyOf(origin: { feature: string; id: string; key: string }): string {
  return `${origin.feature}:${origin.id}:${origin.key}`;
}

async function visibleRepositories(viewer: Viewer, filter?: readonly string[]) {
  const places = viewer.restrictedTo('cr.view');
  if (!places) return;
  const allowed = await getOrgDirectory().repositoryIdsOf(undefined, undefined, places);
  return filter ? allowed.filter((id) => filter.includes(id)) : allowed;
}
