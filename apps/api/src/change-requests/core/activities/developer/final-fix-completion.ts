// A final fix may honestly report that its accepted design must change. It grants no edit scope.
import type { CompletionBinding, CompletionHandoff } from '@rogo/api-schemas';
import type { AgentContext } from '../../../../agent-execution/core/domain/agent.js';
import { assessCompletion } from '../../doer-reviewer/completion-assessment.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
} from '../../doer-reviewer/completion-facts.js';
import { readDoerDelivery } from '../../doer-reviewer/delivery.js';

export const NEEDS_DESIGN_CHANGE_KEY = 'needsDesignChange';

export function finalFixDesignCompletion(
  context: Pick<
    AgentContext,
    'activityRecordId' | 'generation' | 'completionPolicy' | 'completionInput' | 'upstreamRead'
  >,
  output: Record<string, unknown>,
  reason: string,
  aggregateBinding?: CompletionBinding,
): CompletionHandoff | null {
  if (context.completionPolicy === undefined) return null;
  const read = readDoerDelivery(output);
  const level = context.completionInput?.level ?? read.identity.levelId ?? 'unavailable';
  const recordId = context.activityRecordId;
  const id = `plan.final_fix_design_change@${recordId}`;
  const binding =
    aggregateBinding ??
    completionBindingOf({
      generation: context.generation ?? null,
      conditionSetRevision: context.completionPolicy.revision,
      deliveries: [...read.upstream, { level, recordId }],
      deliveryDigests: [
        ...completionDeliveryDigests(context.upstreamRead),
        ...(read.delivered.payloadDigest === null
          ? []
          : [{ recordId, digest: read.delivered.payloadDigest }]),
      ],
      tree: read.delivered.deliveredTree,
      treeExclusion: read.delivered.treeExclusion,
    });
  return {
    kind: 'handoff_incomplete',
    assessment: assessCompletion({
      transition: 'finish_attempt',
      targetAttempt: recordId,
      binding,
      conditions: [
        {
          id,
          source: {
            kind: 'plan',
            id: 'final_fix.needs_design_change',
            revision: read.delivered.payloadDigest ?? 'unavailable',
          },
          owner: { level, recordId, capability: 'final_fix_design_change' },
          transitions: ['finish_attempt', 'approve_aggregate'],
          proof: 'analysis',
          enforcement: 'mandatory',
          admission: 'existing',
          unknown: 'block',
          permittedWork: [],
          requiresInputIdentity: true,
        },
      ],
      evidence: [
        {
          conditionId: id,
          sourceRecordId: recordId,
          receiptId: null,
          state: sourceBound(
            binding,
            { generation: context.generation ?? null, revision: context.completionPolicy.revision },
            level,
            recordId,
            read.delivered.payloadDigest,
          )
            ? 'failed'
            : 'unavailable',
          attribution: 'none',
          reason,
          binding,
        },
      ],
      authorizations: [],
    }),
  };
}

function sourceBound(
  binding: CompletionBinding,
  expected: { generation: number | null; revision: string },
  level: string,
  recordId: string,
  digest: string | null,
): boolean {
  return (
    binding.generation === expected.generation &&
    binding.conditionSetRevision === expected.revision &&
    binding.deliveries.some((ref) => ref.level === level && ref.recordId === recordId) &&
    digest !== null &&
    binding.deliveryDigests?.some((ref) => ref.recordId === recordId && ref.digest === digest) ===
      true
  );
}

/** Current payload first; the record reader supplies the named legacy routing fallback. */
export function finalFixDesignChangeReason(output: unknown): string | null {
  const read = readDoerDelivery(output);
  const reason = read.payload['needsDesignChange'] ?? read.forWorkflow.needsDesignChange;
  return typeof reason === 'string' && reason.trim() !== '' ? reason : null;
}
