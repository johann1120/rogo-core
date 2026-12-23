import { ApplicationFailure } from '@temporalio/common';
import type {
  BudgetContinuationSource,
  BudgetContinuationSourceHeader,
} from '../../../../agent-execution/core/ports/BudgetContinuations.port.js';
import { getLogger } from '../../../../logger.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import type { ActivityRecordRow } from '../../../core/domain/activity-record.js';
import type { AttemptPlacement } from '../../../core/domain/cr-store/attempt.js';
import {
  projectEvidence,
  projectStepOutput,
  type StepOutputProjection,
  type StepOutputQuery,
} from '../../../core/domain/step-output-projection.js';
import type { CrEvidenceInput } from '../../../core/ports/CrEvidence.port.js';
import type { CrRead } from '../../../core/ports/CrStore.port.js';
import { canonicalJson } from '../../../core/state/projection.js';
import {
  BudgetContinuationUnavailableError,
  decodeStoredBudgetContinuation,
} from '../../../core/structured-contract/budget-continuation-evidence.js';
import { withActivity } from './_correlation.js';

export function acceptedRefusal(
  query: StepOutputQuery,
  row: Pick<ActivityRecordRow, 'phaseId' | 'status'> | undefined,
  placement: AttemptPlacement | null,
): 'missing' | 'other_run' | 'other_round' | 'other_phase' | 'panel_member' | 'failed' | null {
  if (row === undefined) return 'missing';
  const phaseId = query.key.startsWith('phase:')
    ? query.key.slice('phase:'.length, query.key.indexOf('/'))
    : null;
  if ((row.phaseId ?? null) !== phaseId) return 'other_phase';
  if (row.status === 'failed' || (query.generation !== undefined && row.status !== 'success'))
    return 'failed';
  if (placement === null) return query.generation === undefined ? null : 'missing';
  if (placement.run !== query.run) return 'other_run';
  if (placement.seatKind === 'panel_member') return 'panel_member';
  const places = query.places ?? [];
  if (
    places.length > 0 &&
    !places.some((place) => place.stepKey === placement.stepKey && place.round === placement.round)
  )
    return 'other_round';
  return null;
}

function requireAcceptedRevision(
  current: CrRead | null,
  query: StepOutputQuery,
  row: ActivityRecordRow | undefined,
  refusal: ReturnType<typeof acceptedRefusal>,
): void {
  if (query.generation === undefined) return;
  const mismatch = (reason: string) =>
    ApplicationFailure.nonRetryable(
      `Cannot restore accepted revision ${query.acceptedRecordId} for ${query.key}: ${reason}`,
      'CrRevisionEvidenceMismatch',
    );
  const progress = current?.view.progress?.state;
  if (current?.generation !== query.generation || progress?.generation !== query.generation)
    throw mismatch('other_generation');
  const producer = Object.entries(progress.steps).find(([key]) => key === query.key)?.[1];
  if (producer?.deliveryRecordRef?.id !== query.acceptedRecordId || progress.run !== query.run)
    throw mismatch('superseded');
  if (refusal !== null) throw mismatch(refusal);
  if (row === undefined) throw mismatch('missing');
  if (producer.activityType !== row.activityType) throw mismatch('other_producer');
}

export function makeCrEvidenceFns(
  ports: Pick<WorkerPorts, 'crEvidence' | 'activityRecords' | 'crStore'>,
) {
  return {
    loadContinuationSourceHeaderFn(input: {
      source: BudgetContinuationSource;
      maxBytes: number;
      correlationId: string;
    }): Promise<{ header: BudgetContinuationSourceHeader; digest: string }> {
      return withActivity(input.correlationId, async () => {
        const source = input.source;
        const row = await ports.crEvidence.findByKey(
          source.owner.changeRequestId,
          source.owner.generation,
          `continuation:${source.owner.activityRecordId}:submission:${String(source.draftRevision)}`,
        );
        if (row?.id !== source.partialRef.id || row.kind !== 'record_bundle')
          throw new BudgetContinuationUnavailableError(
            'continuation source does not match its immutable evidence key',
          );
        const value = row.payload;
        const stored = decodeStoredBudgetContinuation(value, source.owner, input.maxBytes);
        const header = {
          sourceId: source.sourceId,
          owner: source.owner,
          contractId: source.contractId,
          draftRevision: source.draftRevision,
          segment: source.segment,
          originalDeadlineAt: source.originalDeadlineAt,
        };
        if (canonicalJson(stored.header) !== canonicalJson(header))
          throw new BudgetContinuationUnavailableError(
            'continuation source header differs from immutable evidence',
          );
        return { header: stored.header, digest: stored.digest };
      });
    },
    saveCrEvidenceFn(
      input: CrEvidenceInput & { correlationId: string },
    ): Promise<{ id: string; createdAt: string }> {
      const { correlationId, ...evidence } = input;
      return withActivity(correlationId, () => ports.crEvidence.save(evidence));
    },
    loadCrEvidenceFn(input: {
      changeRequestId: string;
      id: string;
      correlationId: string;
    }): Promise<Record<string, unknown>> {
      // A saved step result comes back with its output projected, a gate's revise outputs with only
      // the latest whole: `hydrate` reloads every step's, a gate its own, on every run
      // (_plans/raise-temporal-limits.md, 4.2).
      return withActivity(input.correlationId, async () =>
        projectEvidence(await ports.crEvidence.load(input.changeRequestId, input.id)),
      );
    },
    loadStepOutputsFn(input: {
      changeRequestId: string;
      steps: StepOutputQuery[];
      correlationId: string;
    }): Promise<
      { key: string; activityRecordId: string; outputData: StepOutputProjection | null }[]
    > {
      // Only the fields the workflow reads: the whole outputs of every step a CR has run would
      // make this one result outgrow Temporal's blob limit (_plans/raise-temporal-limits.md).
      return withActivity(input.correlationId, async () => {
        const current = input.steps.some((step) => step.generation !== undefined)
          ? await ports.crStore.read(input.changeRequestId)
          : null;
        const rows = await ports.activityRecords.listForChangeRequest(input.changeRequestId);
        const byId = new Map(rows.map((row) => [row.id, row]));
        const out: {
          key: string;
          activityRecordId: string;
          outputData: StepOutputProjection | null;
        }[] = [];
        for (const query of input.steps) {
          const id = query.acceptedRecordId;
          const row = byId.get(id);
          const placement =
            row === undefined
              ? null
              : await ports.crStore.attempts.placementOf(input.changeRequestId, id);
          const refusal = acceptedRefusal(query, row, placement);
          requireAcceptedRevision(current, query, row, refusal);
          if (refusal !== null) {
            getLogger().warn(
              {
                changeRequestId: input.changeRequestId,
                activityRecordId: id,
                stepKey: query.key,
                run: query.run,
                reason: refusal,
              },
              refusal === 'missing'
                ? 'cr_evidence.step_output.record_missing'
                : 'cr_evidence.step_output.misplaced',
            );
            continue;
          }
          out.push({
            key: query.key,
            activityRecordId: id,
            outputData: projectStepOutput(row?.outputData ?? null),
          });
        }
        return out;
      });
    },
  };
}
