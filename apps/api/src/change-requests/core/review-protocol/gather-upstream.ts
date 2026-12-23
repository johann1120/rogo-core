// Shared exact-input preparation for the real and fake context gatherers.

import type { AgentContext } from '../../../agent-execution/core/domain/agent.js';
import type { ActivityRecordRow } from '../domain/activity-record.js';
import { completionRunContextFieldsOf } from '../domain/completion-input.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import type { GatherContextParams } from '../domain/inputs.js';
import { priorOutputsByUpstream, type UpstreamReads } from '../domain/prior-output.js';
import { currentRunRecordsOf } from '../domain/run-history-scope.js';
import { testSelectionOwnerOf } from '../domain/test-selection.js';
import { planAmendmentsOf } from '../pipeline/plan-amendments/plan-amendments.js';
import {
  completionExecutionFactsIn,
  designCorrectionIn,
  exactDesignRunReferences,
  reviewedDeliveriesIn,
  reviewedRefIn,
  stepSourceRefsIn,
  upstreamRefsIn,
} from './exact-design-delivery.js';
import { failedListField } from './failed-list.js';
import { runUpstreamOf, toldUpstream } from './upstream-reads.js';

type GatheredRunFields = Pick<
  AgentContext,
  | 'failedList'
  | 'designCorrection'
  | 'reviewedDeliveries'
  | 'upstream'
  | 'reviewed'
  | 'testSelection'
  | 'upstreamRead'
  | 'aggregateLevel'
  | 'phaseDeliveries'
  | 'completionInput'
  | 'completionPolicy'
  | 'generation'
>;

// The run's persisted references, ownership checked, and its upstream read by id
// (plan-review-on-the-shared-doer-reviewer-base 3.2): what it was told — `upstream` / `reviewed`,
// or a legacy `reviewedDeliveries` through the one converter — read off the current run's records
// (`upstreamReads`), so every level doer's `prior_output` is the accepted delivery, never the
// newest. A run told none reads by recency.
export async function exactGatherContextOf(
  params: GatherContextParams,
  changeRequestId: string,
  definition: DefinitionSnapshot | null,
  priorOutputs: Record<string, Record<string, unknown>>,
): Promise<{
  priorOutputs: Record<string, Record<string, unknown>>;
  records: ActivityRecordRow[] | undefined;
  upstreamReads: UpstreamReads | undefined;
  fields: GatheredRunFields;
}> {
  const designCorrection = designCorrectionIn(params.designCorrection);
  const reviewedDeliveries = reviewedDeliveriesIn(params.reviewedDeliveries);
  const upstream = upstreamRefsIn(params.upstream);
  const reviewed = reviewedRefIn(params.reviewed);
  const stepSources = stepSourceRefsIn(params.stepSources);
  const completion = completionExecutionFactsIn(params);
  const told = { upstream, reviewed, reviewedDeliveries, stepSources, ...completion };
  const records =
    designCorrection !== undefined || toldUpstream(told)
      ? await currentRunRecordsOf(changeRequestId)
      : undefined;
  const persistedRefs = exactDesignRunReferences(
    {
      activityRecordId: params.activityRecordId,
      changeRequestId,
      phaseId: params.phaseId ?? null,
      activityType: params.activityType,
      stepKey: params.stepKey,
      ...(designCorrection === undefined ? {} : { designCorrection }),
      ...(reviewedDeliveries === undefined ? {} : { reviewedDeliveries }),
      ...(upstream === undefined ? {} : { upstream }),
      ...(reviewed === undefined ? {} : { reviewed }),
      ...(stepSources === undefined ? {} : { stepSources }),
      ...completion,
    },
    records ?? null,
  );
  if (persistedRefs.memberKey !== null && params.panel?.role !== 'member')
    throw new Error('Required correction member input is unavailable');
  const run = toldUpstream(persistedRefs)
    ? runUpstreamOf(persistedRefs, {
        changeRequestId,
        planAmendments: await planAmendmentsOf(changeRequestId),
        records: records ?? [],
        definition,
        activityType: params.activityType,
      })
    : undefined;
  return {
    priorOutputs:
      run === undefined ? priorOutputs : priorOutputsByUpstream(priorOutputs, run.reads),
    records,
    upstreamReads: run?.reads,
    fields: {
      ...fieldsOf(params, persistedRefs, run?.reads),
      ...testSelectionField(definition),
    },
  };
}

function testSelectionField(definition: DefinitionSnapshot | null): { testSelection?: string } {
  const owner = testSelectionOwnerOf(definition?.cr.steps);
  return owner === null ? {} : { testSelection: owner };
}

function fieldsOf(
  params: GatherContextParams,
  refs: ReturnType<typeof exactDesignRunReferences>,
  reads: UpstreamReads | undefined,
): GatheredRunFields {
  return {
    ...(reads === undefined ? {} : { upstreamRead: reads }),
    ...completionRunContextFieldsOf(refs),
    ...failedListField(
      refs.designCorrection !== undefined && params.panel?.role === 'member'
        ? undefined
        : params.failedList,
    ),
    ...(refs.designCorrection === undefined ? {} : { designCorrection: refs.designCorrection }),
    ...(refs.reviewedDeliveries === undefined
      ? {}
      : { reviewedDeliveries: refs.reviewedDeliveries }),
    ...(refs.upstream === undefined ? {} : { upstream: refs.upstream }),
    ...(refs.reviewed === undefined ? {} : { reviewed: refs.reviewed }),
  };
}
