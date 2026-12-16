// Whole-change completion consumes exact phase statuses and the resulting tree's due proof.
// A final fix is not a phase; it replaces the due proof source while all phase statuses remain.
import type {
  CompletionAssessment,
  CompletionBinding,
  CompletionCondition,
  CompletionEvidence,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { payloadDigest } from '../../../../shared/core/domain/content-digest.js';
import { assessCompletion } from '../../doer-reviewer/completion-assessment.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
  completionSourceReferences,
} from '../../doer-reviewer/completion-facts.js';
import {
  deliveredIdentityOf,
  readDoerDelivery,
  reviewStalenessOf,
} from '../../doer-reviewer/delivery.js';
import { recordedChecksCompletion } from '../../doer-reviewer/recorded-check-completion.js';
import { exactPhaseOutputs, type UpstreamDelivery } from '../../domain/prior-output.js';
import { LEVEL_REGISTRY } from '../../levels/registry.js';
import { PhaseSkips } from '../../pipeline/owed-steps/owed-steps.js';
import { getPhaseService } from '../../ports/PhaseService.port.js';
import type { PhaseOutput } from '../../ports/PriorOutputReader.port.js';
import { deliveredTreePort } from '../../review-protocol/delivered-tree.js';
import { UpstreamRefusedError } from '../../review-protocol/exact-design-delivery.js';
import { REQUIREMENT_SPECS_CHECK_ID } from '../../structured-contract/checks/requirement-specs.js';
import type { GateContextInput } from '../../structured-contract/contract.js';
import { applicableSavedCheckWaivers } from '../../submission-checks/saved-check-waivers.js';
import { currentVerificationCompletion } from '../../verification/completion-receipt.js';
import { acceptedPlanOf } from '../accepted-plan.js';
import {
  finalFixDesignChangeReason,
  finalFixDesignCompletion,
} from '../developer/final-fix-completion.js';
import { developerLevel } from '../developer/level.js';
import { DEVELOPER_CONTRACT_ID } from '../developer/tools.js';
import { phaseDeliveryCompletion } from '../phase-completion.js';
import { plannerLevel } from '../release-plan/level.js';
import {
  readSavedRequirementProof,
  requirementCompletion,
  type SavedRequirementSpecs,
} from '../requirement-proof.js';

export interface AggregateCompletions {
  readonly plan: CompletionAssessment | null;
  readonly requirement: CompletionAssessment | null;
  readonly verification: CompletionAssessment | null;
  readonly recorded: CompletionAssessment | null;
}

export async function aggregateCompletionForReview(
  input: GateContextInput,
): Promise<AggregateCompletions> {
  const policy = input.completionPolicy;
  if (policy === undefined)
    return { plan: null, requirement: null, verification: null, recorded: null };
  const declaresPlan = policy.sources.includes('plan');
  const declaresRequirement = policy.sources.includes('requirement');
  const declaresRecorded = policy.sources.includes('obligation');
  const declaresVerification = policy.sources.includes('verification');
  if (!declaresPlan && !declaresRequirement && !declaresRecorded && !declaresVerification)
    return { plan: null, requirement: null, verification: null, recorded: null };
  let outputs: PhaseOutput[] = [];
  let metadata: { phaseId: string; phaseNumber: number }[] = [];
  let unread: string | null = null;
  try {
    const aggregate = input.upstream?.aggregate;
    if (aggregate === undefined) throw new Error('The accepted aggregate inputs are unavailable');
    const phases = await getPhaseService().findByCrId(input.changeRequestId);
    metadata = phases.map((phase) => ({ phaseId: phase.id, phaseNumber: phase.phaseNumber }));
    outputs = exactPhaseOutputs(aggregate, metadata);
    const missing = metadata.filter(
      (phase) => !outputs.some((output) => output.phaseId === phase.phaseId),
    );
    if (missing.length > 0)
      throw new Error(
        `Accepted phase deliveries are missing: ${missing.map((phase) => phase.phaseId).join(', ')}`,
      );
  } catch (error) {
    unread = errorMessage(error);
  }
  if (unread !== null && !declaresPlan && !declaresRequirement)
    throw new UpstreamRefusedError(unread);
  const binding = aggregateBinding(input, outputs);
  // Each phase owes its steps minus the skipped ones (`owedSteps`), as its own review held it.
  const plan = declaresPlan
    ? aggregatePlanCompletion(
        input,
        outputs,
        metadata,
        binding,
        unread,
        await PhaseSkips.of(input.changeRequestId),
      )
    : null;
  const requirement = declaresRequirement
    ? await aggregateRequirementCompletion(input, outputs, binding, unread)
    : null;
  const verification = declaresVerification
    ? await currentVerificationCompletion({
        target: input,
        source: input.upstream?.aggregate?.fix ?? lastPhase(outputs),
        upstream: input.upstream,
        generation: input.generation ?? null,
        revision: policy.revision,
        transition: 'approve_aggregate',
        targetAttempt: input.activityRecordId,
      })
    : null;
  const recorded = declaresRecorded
    ? await aggregateRecordedCompletion(input, outputs, binding)
    : null;
  return { plan, requirement, verification, recorded };
}

async function aggregateRecordedCompletion(
  input: GateContextInput,
  outputs: readonly PhaseOutput[],
  binding: CompletionBinding,
): Promise<CompletionAssessment> {
  const sources = [
    ...outputs,
    ...(input.upstream?.aggregate?.fix == null ? [] : [input.upstream.aggregate.fix]),
  ];
  const checks = LEVEL_REGISTRY.checksOf(developerLevel.id).filter(
    (check) => (check.completion?.source ?? 'obligation') === 'obligation',
  );
  const assessments = await Promise.all(
    sources.map(async (source) =>
      recordedChecksCompletion({
        checks,
        recorded: readDoerDelivery(source.output).checks,
        binding,
        transition: 'approve_aggregate',
        targetAttempt: input.activityRecordId,
        level: developerLevel.id,
        recordId: source.recordId,
        waiverApplicability: await applicableSavedCheckWaivers(input.changeRequestId, source),
      }),
    ),
  );
  return assessCompletion({
    transition: 'approve_aggregate',
    targetAttempt: input.activityRecordId,
    binding,
    conditions: assessments.flatMap((assessment) => assessment.conditions ?? []),
    evidence: assessments.flatMap((assessment) => assessment.evidence ?? []),
    authorizations: [],
  });
}

function aggregateBinding(
  input: GateContextInput,
  outputs: readonly PhaseOutput[],
): CompletionBinding {
  const refs = completionSourceReferences(input.upstream, { aggregate: true });
  const plans = new Set<string>();
  for (const output of outputs) {
    const planner = readDoerDelivery(output.output).upstream.find(
      (ref) => ref.level === plannerLevel.id,
    );
    if (planner !== undefined) plans.add(planner.recordId);
  }
  if (refs.length === 0 && input.upstream !== undefined) {
    try {
      const planner = acceptedPlanOf(input.upstream);
      refs.push(...readDoerDelivery(planner.output).upstream, {
        level: plannerLevel.id,
        recordId: planner.recordId,
      });
      plans.add(planner.recordId);
    } catch {
      // silent-catch-ok: absent binding identity is the result; the plan assessment records its unread source.
    }
  }
  const revisions = [...plans].toSorted((a, b) => a.localeCompare(b));
  let planRevision: string | null = null;
  if (revisions.length === 1) planRevision = revisions[0] ?? null;
  else if (revisions.length > 1) planRevision = payloadDigest(revisions);
  return completionBindingOf({
    generation: input.generation ?? null,
    conditionSetRevision: input.completionPolicy?.revision ?? null,
    deliveries: refs,
    deliveryDigests: completionDeliveryDigests(input.upstream),
    planRevision,
  });
}

function aggregatePlanCompletion(
  input: GateContextInput,
  outputs: readonly PhaseOutput[],
  metadata: readonly { phaseId: string; phaseNumber: number }[],
  binding: CompletionBinding,
  unread: string | null,
  skips: PhaseSkips,
): CompletionAssessment {
  const phases = aggregatePhaseCompletions(input, outputs, binding, skips);
  const fix = aggregateFixDesignChange(input, binding);
  const conditions = [
    ...phases.flatMap((assessment) => assessment.conditions ?? []),
    ...(fix?.conditions ?? []),
  ];
  const evidence = [
    ...phases.flatMap((assessment) => assessment.evidence ?? []),
    ...(fix?.evidence ?? []),
  ];
  let emptyPlan = false;
  if (outputs.length === 0 && unread === null) {
    try {
      if (input.upstream === undefined) throw new Error('The accepted plan is unavailable');
      emptyPlan = acceptedPlanOf(input.upstream).empty && metadata.length === 0;
    } catch (error) {
      unread = errorMessage(error);
    }
  }
  if (unread !== null || outputs.length === 0) {
    const fact = aggregatePlanFact(
      binding,
      input.activityRecordId,
      emptyPlan,
      unread ??
        (emptyPlan
          ? 'The accepted plan explicitly owes no phases'
          : 'The accepted plan has phases but none was handed'),
    );
    conditions.push(fact.condition);
    evidence.push(fact.evidence);
  }
  return assessCompletion({
    transition: 'approve_aggregate',
    targetAttempt: input.activityRecordId,
    binding,
    conditions,
    evidence,
    authorizations: [],
  });
}

function aggregatePhaseCompletions(
  input: GateContextInput,
  outputs: readonly PhaseOutput[],
  binding: CompletionBinding,
  skips: PhaseSkips,
): CompletionAssessment[] {
  const upstream = input.upstream;
  if (upstream === undefined) return [];
  return outputs.map((output) =>
    phaseDeliveryCompletion({
      transition: 'approve_aggregate',
      targetAttempt: input.activityRecordId,
      upstream,
      delivery: output,
      phase: output,
      generation: input.generation ?? null,
      policyRevision: input.completionPolicy?.revision ?? null,
      level: developerLevel.id,
      contractId: DEVELOPER_CONTRACT_ID,
      requireBinding: true,
      binding,
      skips,
    }),
  );
}

function aggregateFixDesignChange(
  input: GateContextInput,
  binding: CompletionBinding,
): CompletionAssessment | null {
  const fix = input.upstream?.aggregate?.fix;
  if (fix == null) return null;
  const reason = finalFixDesignChangeReason(fix.output);
  if (reason === null) return null;
  return (
    finalFixDesignCompletion(
      {
        activityRecordId: fix.recordId,
        ...(input.generation === undefined ? {} : { generation: input.generation }),
        ...(input.completionPolicy === undefined
          ? {}
          : { completionPolicy: input.completionPolicy }),
        ...(input.upstream === undefined ? {} : { upstreamRead: input.upstream }),
        completionInput: { level: developerLevel.id, aggregate: true },
      },
      fix.output,
      reason,
      binding,
    )?.assessment ?? null
  );
}

function aggregatePlanFact(
  binding: CompletionBinding,
  target: string,
  empty: boolean,
  reason: string,
): {
  condition: CompletionCondition;
  evidence: CompletionEvidence;
} {
  const id = `plan.aggregate_coverage@${target}`;
  return {
    condition: {
      id,
      source: {
        kind: 'plan',
        id: 'aggregate_phase_coverage',
        revision: binding.planRevision ?? 'unavailable',
      },
      owner: { level: developerLevel.id, recordId: null, capability: 'person_correction' },
      transitions: ['approve_aggregate'],
      proof: 'inspection',
      enforcement: 'mandatory',
      admission: 'existing',
      unknown: 'block',
      permittedWork: [],
      requiresInputIdentity: true,
    },
    evidence: {
      conditionId: id,
      sourceRecordId: null,
      receiptId: null,
      state: empty ? 'not_applicable' : 'unavailable',
      attribution: 'none',
      reason,
      binding,
    },
  };
}

async function aggregateRequirementCompletion(
  input: GateContextInput,
  outputs: readonly PhaseOutput[],
  aggregateBinding: CompletionBinding,
  unread: string | null,
): Promise<CompletionAssessment> {
  const source = input.upstream?.aggregate?.fix ?? lastPhase(outputs);
  const delivered = readDoerDelivery(source?.output);
  const binding = {
    ...aggregateBinding,
    tree: delivered.delivered.deliveredTree,
    treeExclusion: delivered.delivered.treeExclusion,
  };
  const result = await dueRequirementProof(input, source, unread);
  return requirementCompletion({
    result,
    binding,
    transition: 'approve_aggregate',
    targetAttempt: input.activityRecordId,
    level: developerLevel.id,
    recordId: source?.recordId ?? null,
    requireBinding: true,
    permittedWork: plannedWork(input, outputs),
  });
}

async function dueRequirementProof(
  input: GateContextInput,
  source: UpstreamDelivery | undefined,
  unread: string | null,
): Promise<SavedRequirementSpecs | null> {
  if (unread !== null) return unreadProof(unread);
  if (source === undefined) return emptyAggregateProof(input);
  const read = readSavedRequirementProof(
    source.output,
    developerLevel.id,
    await applicableSavedCheckWaivers(input.changeRequestId, source),
  );
  if (read.outcome === 'legacy')
    return unreadProof(`Saved requirement proof is unavailable: ${read.reason}`);
  if (read.result === null || read.result.notChecked !== undefined) return read.result;
  const current =
    input.treeUnderReview === undefined
      ? await deliveredTreePort().underReview(input)
      : input.treeUnderReview;
  const judged = {
    recordId: source.recordId,
    activityType: developerLevel.doer,
    delivered: deliveredIdentityOf(source.output),
  };
  const staleness = reviewStalenessOf({ judged, underReview: judged, treeUnderReview: current });
  if (staleness.status === 'current') return read.result;
  return unreadProof(staleness.status === 'stale' ? staleness.message : staleness.reason);
}

function emptyAggregateProof(input: GateContextInput): SavedRequirementSpecs | null {
  try {
    if (input.upstream === undefined || !acceptedPlanOf(input.upstream).empty)
      throw new Error('The aggregate has no resulting delivery for its due requirement proof');
    return null;
  } catch (error) {
    return unreadProof(errorMessage(error));
  }
}

function lastPhase(outputs: readonly PhaseOutput[]): UpstreamDelivery | undefined {
  let last: PhaseOutput | undefined;
  for (const phase of outputs)
    if (last === undefined || phase.phaseNumber > last.phaseNumber) last = phase;
  return last;
}

function plannedWork(input: GateContextInput, outputs: readonly PhaseOutput[]): string[] {
  if (input.upstream === undefined) return [];
  const paths = new Set<string>();
  for (const output of outputs) {
    try {
      const plan = acceptedPlanOf(input.upstream, output);
      for (const phase of plan.plan.phases)
        for (const file of [...phase.files, ...phase.steps.flatMap((step) => step.files)])
          paths.add(file);
    } catch {
      // silent-catch-ok: an unread plan grants no repair files; its source failure is already assessed.
    }
  }
  return [...paths];
}

function unreadProof(reason: string): SavedRequirementSpecs {
  return { checkId: REQUIREMENT_SPECS_CHECK_ID, findings: [], items: [], notChecked: reason };
}
