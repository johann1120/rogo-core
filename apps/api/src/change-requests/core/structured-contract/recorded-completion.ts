// A contract injects its declaration; the framework reads exact saved facts without a live registry.
import type {
  CompletionAssessment,
  CompletionDeclaration,
  CompletionPart,
  UpstreamRef,
} from '@rogo/api-schemas';
import { completionAssessmentSchema, completionReviewReasonSchema } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import {
  completionBindingOf,
  completionDeliveryDigests,
} from '../doer-reviewer/completion-facts.js';
import {
  completionFailedEntries,
  completionReviewReasons,
} from '../doer-reviewer/completion-review-reasons.js';
import {
  type AcceptedCompletion,
  settledCompletion,
} from '../doer-reviewer/completion-settlements.js';
import {
  inDeliveryLayout,
  readDelivery,
  readDoerDelivery,
  recordCompletion,
} from '../doer-reviewer/delivery.js';
import {
  type RecordedCompletionCapability,
  recordedChecksCompletion,
} from '../doer-reviewer/recorded-check-completion.js';
import type { StructuredOutput } from '../domain/activity-output.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import { UpstreamRefusedError } from '../review-protocol/refusal.js';
import { applicableSavedCheckWaivers } from '../submission-checks/saved-check-waivers.js';
import type { GateFinding } from './gate-findings.js';

interface RecordedCompletionRun {
  readonly activityRecordId: string;
  readonly changeRequestId: string;
  readonly generation?: number;
  readonly completionPolicy?: CompletionDeclaration;
  readonly reviewed?: UpstreamRef;
  readonly upstreamRead?: { readonly reads: UpstreamReads };
}
interface RecordedCompletionGate<P> {
  readonly recordedCompletion?: RecordedCompletionCapability<P>;
  readonly attestsObligations?: {
    readonly verdictPolicy: { readonly approving: readonly string[] };
    verdictOf(payload: P): string;
  };
}
interface RecordedCompletionContract<P> extends RecordedCompletionGate<P> {
  readonly activityType: string;
  readonly reviewProtocol?: { readonly side: 'doer' | 'reviewer' };
}

export function preparedRecordedCompletion(context: unknown): CompletionAssessment | null {
  if (!isRecord(context)) return null;
  const parsed = completionAssessmentSchema.safeParse(context['recordedCompletionAssessment']);
  return parsed.success ? parsed.data : null;
}

export async function withRecordedCompletionOfRun<P, C>(
  contract: RecordedCompletionContract<P>,
  run: RecordedCompletionRun,
  context: C,
  accepted: readonly AcceptedCompletion[] = [],
): Promise<C> {
  const capability = contract.recordedCompletion;
  if (
    capability === undefined ||
    run.completionPolicy === undefined ||
    contract.reviewProtocol?.side !== 'reviewer' ||
    !isRecord(context)
  )
    return context;
  if (capability.revision !== run.completionPolicy.revision)
    throw new UpstreamRefusedError(
      'The recorded-check completion policy changed and requires revalidation',
    );
  const reads = run.upstreamRead?.reads;
  const ref = run.reviewed;
  const source =
    ref === undefined
      ? undefined
      : (reads?.deliveriesById?.get(ref.recordId) ??
        [...(reads?.deliveries.values() ?? [])].find((entry) => entry.recordId === ref.recordId));
  if (ref === undefined || source === undefined)
    throw new UpstreamRefusedError(
      'The current completion review names no accepted producer delivery',
    );
  const delivery = readDoerDelivery(source.output);
  const prepared = recordedChecksCompletion({
    checks: capability.checks.filter(
      (check) =>
        run.completionPolicy?.sources.includes(check.completion?.source ?? 'obligation') === true,
    ),
    recorded: delivery.checks,
    transition: 'approve_delivery',
    targetAttempt: run.activityRecordId,
    level: capability.levelId,
    recordId: source.recordId,
    waiverApplicability: await applicableSavedCheckWaivers(run.changeRequestId, source),
    binding: completionBindingOf({
      generation: run.generation ?? null,
      conditionSetRevision: run.completionPolicy.revision,
      deliveries: [...delivery.upstream, { level: capability.levelId, recordId: source.recordId }],
      deliveryDigests: completionDeliveryDigests(reads),
      tree: delivery.delivered.deliveredTree,
      treeExclusion: delivery.delivered.treeExclusion,
    }),
  });
  const assessment = settledCompletion(prepared, accepted);
  return {
    ...context,
    recordedCompletionAssessment: assessment,
    completionReasons: [...existingReasons(context), ...completionReviewReasons([assessment])],
  };
}

export function recordedCompletionGateFindings<P>(
  contract: RecordedCompletionGate<P>,
  payload: P,
  context: unknown,
): GateFinding[] {
  const assessment = preparedRecordedCompletion(context);
  const reviewer = contract.attestsObligations;
  const approved =
    contract.recordedCompletion?.approves?.(payload) ??
    reviewer?.verdictPolicy.approving.includes(reviewer.verdictOf(payload)) ??
    false;
  if (assessment === null || assessment.eligible || !approved) return [];
  const reasons = assessment.unresolved.map(
    (action) => `${action.conditionId}: ${action.evidence?.reason ?? action.reasonId}`,
  );
  return [
    {
      code: 'completion_not_eligible',
      reason: `The saved checks retain unresolved mandatory completion conditions: ${reasons.join('; ')}`,
    },
  ];
}

/** A non-ledger reviewer still sends prepared system reasons through the existing failed-list shape. */
export function recordedCompletionFailedList<P>(
  contract: RecordedCompletionContract<P>,
  payload: P,
  context: unknown,
) {
  const assessment = preparedRecordedCompletion(context);
  if (
    assessment === null ||
    contract.reviewProtocol?.side !== 'reviewer' ||
    contract.recordedCompletion?.approves?.(payload) !== false
  )
    return [];
  return completionFailedEntries(contract.activityType, completionReviewReasons([assessment]));
}

export async function withRecordedCompletionOutput<P>(
  contract: RecordedCompletionContract<P>,
  run: RecordedCompletionRun,
  context: unknown,
  output: StructuredOutput,
): Promise<StructuredOutput> {
  const capability = contract.recordedCompletion;
  if (capability === undefined || run.completionPolicy === undefined || !inDeliveryLayout(output))
    return output;
  if (capability.revision !== run.completionPolicy.revision)
    throw new UpstreamRefusedError(
      'The recorded-check completion policy changed and requires revalidation',
    );
  let assessment = preparedRecordedCompletion(context);
  if (contract.reviewProtocol?.side === 'doer') {
    const read = readDoerDelivery(output);
    const source = { recordId: run.activityRecordId, output };
    assessment = recordedChecksCompletion({
      checks: capability.checks.filter(
        (check) =>
          run.completionPolicy?.sources.includes(check.completion?.source ?? 'obligation') === true,
      ),
      recorded: read.checks,
      transition: 'record_submission',
      targetAttempt: run.activityRecordId,
      level: capability.levelId,
      recordId: run.activityRecordId,
      waiverApplicability: await applicableSavedCheckWaivers(run.changeRequestId, source),
      binding: completionBindingOf({
        generation: run.generation ?? null,
        conditionSetRevision: run.completionPolicy.revision,
        deliveries: [
          ...read.upstream,
          { level: capability.levelId, recordId: run.activityRecordId },
        ],
        deliveryDigests: [
          ...completionDeliveryDigests(run.upstreamRead?.reads),
          ...(read.delivered.payloadDigest === null
            ? []
            : [{ recordId: run.activityRecordId, digest: read.delivered.payloadDigest }]),
        ],
        tree: read.delivered.deliveredTree,
        treeExclusion: read.delivered.treeExclusion,
      }),
    });
  }
  if (assessment === null) return output;
  const sources: NonNullable<CompletionPart['sourceAssessments']> = [
    ...new Set(assessment.conditions?.map((condition) => condition.source.kind)),
  ].map((source) => ({ source, inputDigest: assessment.inputDigest }));
  const handoff = readDelivery(output).completion?.handoff;
  return recordCompletion(output, {
    assessments: [assessment],
    sourceAssessments: sources,
    ...(handoff === undefined ? {} : { handoff }),
  });
}

function existingReasons(context: Record<string, unknown>) {
  const parsed = completionReviewReasonSchema.array().safeParse(context['completionReasons'] ?? []);
  return parsed.success ? parsed.data : [];
}
