// The resulting commit's code-map facts use the same adapter as its pre-review proof.
import type { CompletionAssessment } from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { AgentContext } from '../../../agent-execution/core/domain/agent.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { acceptedPhaseWork, acceptedPlanOf } from '../activities/accepted-plan.js';
import { planPhaseAt } from '../activities/phase-planner/render.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
  completionSourceReferences,
} from '../doer-reviewer/completion-facts.js';
import { scopeCompletion } from '../doer-reviewer/scope-completion.js';
import { currentFunctionalAreaList } from '../domain/functional-area-list.js';
import { LEVEL_REGISTRY } from '../levels/registry.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { deliveredTreePort } from '../review-protocol/delivered-tree.js';
import { changeBaseOf } from './change-tree-facts.js';
import type { AreaCheckOutcome } from './functional-area-check.js';
import { scopeAuthorityRevision } from './scope-authority.js';

export async function systemScopeAssessment(
  context: AgentContext,
  outcome: AreaCheckOutcome,
): Promise<CompletionAssessment | undefined> {
  const capability = context.completionInput;
  if (capability === undefined) return undefined;
  const level = LEVEL_REGISTRY.level(capability.level);
  const source = context.upstreamRead?.deliveries.get(level.doer);
  let planRevision: string | null = null;
  let plannedPaths: string[] | null = null;
  let areaRevision = 'unavailable';
  let areaEntries: Awaited<ReturnType<typeof currentFunctionalAreaList>> = null;
  let tree: string | null = null;
  let exclusion: string | null = null;
  let actual = outcome;
  let completesChange = false;
  try {
    if (context.upstreamRead === undefined || source === undefined)
      throw new Error('The accepted phase inputs are unavailable after commit');
    const plan = acceptedPlanOf(context.upstreamRead, source);
    planRevision = plan.recordId;
    const phase = planPhaseAt(plan.plan, context.phase?.phaseNumber ?? 0);
    if (phase === null) throw new Error('The accepted plan has no phase for the resulting commit');
    plannedPaths = acceptedPhaseWork(phase);
    completesChange = plan.plan.phases.at(-1)?.id === phase.id;
    const cr = await getChangeRequestService().findById(context.changeRequestId);
    if (cr === null) throw new Error('The change request is unavailable after commit');
    const [list, base, underReview] = await Promise.all([
      currentFunctionalAreaList(cr.id),
      changeBaseOf(cr, getGitService()),
      deliveredTreePort().underReview(context),
    ]);
    areaEntries = list;
    areaRevision = scopeAuthorityRevision(list, base);
    if (underReview !== null && !('unreadable' in underReview)) {
      tree = underReview.tree;
      exclusion = underReview.exclusion;
    }
  } catch (error) {
    actual = { kind: 'failed', reason: errorMessage(error) };
  }
  return scopeCompletion({
    transition: 'close_phase',
    targetAttempt: context.activityRecordId,
    level: level.id,
    recordId: context.activityRecordId,
    ownerRecordId: source?.recordId ?? null,
    binding: completionBindingOf({
      generation: context.generation ?? null,
      conditionSetRevision: context.completionPolicy?.revision ?? null,
      deliveries: completionSourceReferences(context.upstreamRead, {
        ...(context.reviewed === undefined ? {} : { reviewed: context.reviewed }),
      }),
      deliveryDigests: completionDeliveryDigests(context.upstreamRead),
      planRevision,
      tree,
      treeExclusion: exclusion,
    }),
    planRevision,
    plannedPaths,
    phasePaths: null,
    functionalAreas: actual,
    areaRevision,
    areaEntries: areaEntries?.entries ?? [],
    aggregate: false,
    completesChange,
  });
}
