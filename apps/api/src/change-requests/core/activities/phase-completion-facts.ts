// Phase review and closure consume the same prepared domain receipts and applicability.
import type { CompletionAssessment, CompletionTransition } from '@rogo/api-schemas';
import { reassessCompletion } from '../doer-reviewer/completion-assessment.js';
import {
  type AcceptedCompletion,
  settledCompletion,
} from '../doer-reviewer/completion-settlements.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import { recordedChecksCompletion } from '../doer-reviewer/recorded-check-completion.js';
import type { UpstreamReads } from '../domain/prior-output.js';
import { LEVEL_REGISTRY } from '../levels/registry.js';
import { PhaseSkips } from '../pipeline/owed-steps/owed-steps.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import { type ScopeReviewInput, scopeCompletionForReview } from '../scope/scope-receipt.js';
import { applicableSavedCheckWaivers } from '../submission-checks/saved-check-waivers.js';
import { currentVerificationCompletion } from '../verification/completion-receipt.js';
import { acceptedPlanOf } from './accepted-plan.js';
import { developerLevel } from './developer/level.js';
import { phaseDeliveryCompletion } from './phase-completion.js';
import { planPhaseAt } from './phase-planner/render.js';
import { readSavedRequirementProof, requirementCompletion } from './requirement-proof.js';

export interface PhaseCompletions {
  readonly plan: CompletionAssessment | null;
  readonly requirement: CompletionAssessment | null;
  readonly scope: CompletionAssessment | null;
  readonly verification: CompletionAssessment | null;
  readonly recorded: CompletionAssessment | null;
}

export async function phaseCompletionsFor(
  input: ScopeReviewInput & { acceptedCompletions?: readonly AcceptedCompletion[] },
  transition: CompletionTransition,
): Promise<PhaseCompletions> {
  const policy = input.completionPolicy;
  if (policy === undefined)
    return { plan: null, requirement: null, scope: null, verification: null, recorded: null };
  const [phase, scope, skips] = await Promise.all([
    phaseOf(input.phaseId),
    scopeCompletionForReview(input),
    PhaseSkips.of(input.changeRequestId),
  ]);
  const upstream: UpstreamReads = input.upstream ?? {
    levelDoers: new Set<string>(),
    deliveries: new Map(),
  };
  const source = upstream.deliveries.get(developerLevel.doer);
  const base = phaseDeliveryCompletion({
    transition,
    targetAttempt: input.activityRecordId,
    upstream,
    delivery: source,
    phase: phase === null ? null : { phaseId: phase.id, phaseNumber: phase.phaseNumber },
    generation: input.generation ?? null,
    policyRevision: policy.revision,
    level: developerLevel.id,
    contractId: 'developer@1',
    skips,
  });
  const accepted = input.acceptedCompletions ?? [];
  const waiverApplicability = await applicableSavedCheckWaivers(input.changeRequestId, source);
  const proof = readSavedRequirementProof(source?.output, developerLevel.id, waiverApplicability);
  const recorded = policy.sources.includes('obligation')
    ? recordedChecksCompletion({
        checks: LEVEL_REGISTRY.checksOf(developerLevel.id).filter(
          (check) => (check.completion?.source ?? 'obligation') === 'obligation',
        ),
        recorded: readDoerDelivery(source?.output).checks,
        binding: base.binding,
        transition,
        targetAttempt: input.activityRecordId,
        level: developerLevel.id,
        recordId: source?.recordId ?? null,
        waiverApplicability,
        permittedWork:
          phase === null || source === undefined
            ? []
            : plannedPaths(upstream, source, phase.phaseNumber),
      })
    : null;
  const requirement = policy.sources.includes('requirement')
    ? requirementCompletion({
        result:
          proof.outcome === 'saved'
            ? proof.result
            : {
                checkId: 'code.requirement-specs',
                findings: [],
                items: [],
                notChecked: proof.reason,
              },
        binding: base.binding,
        transition,
        targetAttempt: input.activityRecordId,
        level: developerLevel.id,
        recordId: source?.recordId ?? null,
        requireBinding: true,
        permittedWork:
          phase === null || source === undefined
            ? []
            : plannedPaths(upstream, source, phase.phaseNumber),
      })
    : null;
  const scopeAtBoundary =
    scope === null
      ? null
      : reassessCompletion(scope, { transition, targetAttempt: input.activityRecordId });
  const verification = policy.sources.includes('verification')
    ? await currentVerificationCompletion({
        target: input,
        source,
        upstream,
        generation: input.generation ?? null,
        revision: policy.revision,
        transition,
        targetAttempt: input.activityRecordId,
      })
    : null;
  return settledSources(
    {
      recorded,
      verification,
      plan: policy.sources.includes('plan') ? base : null,
      requirement,
      scope: scopeAtBoundary,
    },
    accepted,
  );
}

function settledSources(
  facts: PhaseCompletions,
  accepted: readonly AcceptedCompletion[],
): PhaseCompletions {
  const settle = (assessment: CompletionAssessment | null) =>
    assessment === null ? null : settledCompletion(assessment, accepted);
  return {
    plan: settle(facts.plan),
    requirement: settle(facts.requirement),
    scope: settle(facts.scope),
    verification: settle(facts.verification),
    recorded: settle(facts.recorded),
  };
}

async function phaseOf(id: string | null) {
  try {
    return id === null ? null : await getPhaseService().findById(id);
  } catch {
    return null; /* silent-catch-ok: absent metadata becomes an explicit unavailable assessment */
  }
}

function plannedPaths(
  upstream: Parameters<typeof acceptedPlanOf>[0],
  source: Parameters<typeof acceptedPlanOf>[1],
  number: number,
): string[] {
  try {
    const phase = planPhaseAt(acceptedPlanOf(upstream, source).plan, number);
    return phase === null
      ? []
      : [...new Set([...phase.files, ...phase.steps.flatMap((step) => step.files)])];
  } catch {
    return []; /* silent-catch-ok: no readable authoritative plan grants no repair files */
  }
}
