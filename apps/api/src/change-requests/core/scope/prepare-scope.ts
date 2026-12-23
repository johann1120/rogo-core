// Capture once at submit. Reviewers consume this saved receipt, not a second execution of its rules.
import type {
  CompletionAssessment,
  CrFunctionalAreaEntry,
  SubmitFileChangesInput,
  UpstreamRef,
} from '@rogo/api-schemas';
import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { acceptedPhaseWork, acceptedPlanOf } from '../activities/accepted-plan.js';
import { developerLevel } from '../activities/developer/level.js';
import { plannerLevel } from '../activities/release-plan/level.js';
import {
  completionBindingOf,
  completionDeliveryDigests,
} from '../doer-reviewer/completion-facts.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';
import { scopeCompletion } from '../doer-reviewer/scope-completion.js';
import { currentFunctionalAreaList } from '../domain/functional-area-list.js';
import { isReviewableChange } from '../domain/worktree-path-policy.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getPhaseService } from '../ports/PhaseService.port.js';
import { deliveredTreePort } from '../review-protocol/delivered-tree.js';
import { exportProvenanceOf } from '../review-protocol/export-provenance.js';
import { withoutMergedIn } from '../review-protocol/revise-scope-rule.js';
import type { GateContextInput } from '../structured-contract/contract.js';
import { changedPathsOf, readChangeTreeFacts } from './change-tree-facts.js';
import { type AreaCheckOutcome, computeFunctionalAreaCheck } from './functional-area-check.js';
import { scopeAuthorityRevision } from './scope-authority.js';

export type ScopePreparationInput = Pick<
  GateContextInput,
  | 'changeRequestId'
  | 'worktreePath'
  | 'crDocsDir'
  | 'phaseId'
  | 'planPhaseId'
  | 'activityRecordId'
  | 'upstream'
  | 'generation'
  | 'completionPolicy'
>;

export interface PreparedScope {
  readonly assessment: CompletionAssessment;
  readonly functionalAreas: AreaCheckOutcome;
}

export async function prepareScopeCompletion(
  input: ScopePreparationInput,
  payload: SubmitFileChangesInput,
): Promise<PreparedScope> {
  let planRevision: string | null = null;
  let plannedPaths: string[] | null = null;
  let phasePaths: string[] | null = null;
  let functionalAreas: AreaCheckOutcome = {
    kind: 'failed',
    reason: 'The delivered scope facts could not be collected',
  };
  let areaRevision = 'unavailable';
  let areaEntries: CrFunctionalAreaEntry[] = [];
  let tree: string | null = null;
  let treeExclusion: string | null = null;
  let refs: UpstreamRef[] = [];
  let completesChange = input.phaseId === null;
  try {
    if (input.upstream === undefined) throw new Error('The accepted plan input is unavailable');
    const accepted = acceptedPlanOf(input.upstream);
    planRevision = accepted.recordId;
    const phase =
      input.phaseId === null
        ? null
        : accepted.plan.phases.find((entry) => entry.id === input.planPhaseId);
    if (phase === undefined) throw new Error('The accepted plan does not name this phase');
    const phases = phase === null ? accepted.plan.phases : [phase];
    completesChange = phase === null || accepted.plan.phases.at(-1)?.id === phase.id;
    plannedPaths = [...new Set(phases.flatMap((entry) => acceptedPhaseWork(entry)))];
    // These are the exact ancestors the accepted planner names, plus the planner itself.
    refs = [
      ...readDoerDelivery(accepted.output).upstream,
      { level: plannerLevel.id, recordId: accepted.recordId },
    ];
    const cr = await getChangeRequestService().findById(input.changeRequestId);
    if (cr === null) throw new Error('The change request is unavailable');
    const git = getGitService();
    const [facts, list, provenance] = await Promise.all([
      readChangeTreeFacts(input),
      currentFunctionalAreaList(cr.id),
      exportProvenanceOf({ changeRequestId: cr.id, repositoryId: cr.repositoryId }),
    ]);
    areaRevision = scopeAuthorityRevision(list, facts.baseSha);
    areaEntries = list?.entries ?? [];
    const owner = { ...input, repositoryId: cr.repositoryId, phase: null };
    functionalAreas = await computeFunctionalAreaCheck(
      owner,
      git,
      cr,
      cr.featureBranchName ?? '',
      null,
      { treeFacts: facts, phaseCreates: phase?.createsFunctionalAreas ?? [], list },
    );
    const delivered = await deliveredTreePort().underReview(owner);
    if (delivered !== null && !('unreadable' in delivered)) {
      tree = delivered.tree;
      treeExclusion = delivered.exclusion;
      try {
        const base = await phaseBaseOf(input, facts.baseSha);
        const changes = await withoutMergedIn(
          { id: 'scope-facts' },
          input.worktreePath,
          base,
          tree,
          await git.diffTrees(input.worktreePath, base, tree),
        );
        phasePaths = changedPathsOf(changes).filter((file) => isReviewableChange(file, provenance));
      } catch (error) {
        getLogger().warn(
          { err: error, changeRequestId: input.changeRequestId },
          'scope.phase_range_unavailable',
        );
        phasePaths = null;
      }
    }
  } catch (error) {
    functionalAreas = { kind: 'failed', reason: errorMessage(error) };
  }
  const binding = completionBindingOf({
    generation: input.generation ?? null,
    conditionSetRevision: input.completionPolicy?.revision ?? null,
    deliveries: [...refs, { level: developerLevel.id, recordId: input.activityRecordId }],
    deliveryDigests: [
      ...completionDeliveryDigests(input.upstream),
      { recordId: input.activityRecordId, digest: payloadDigest(payload) },
    ],
    planRevision,
    tree,
    treeExclusion,
  });
  return {
    functionalAreas,
    assessment: scopeCompletion({
      transition: 'approve_delivery',
      targetAttempt: input.activityRecordId,
      binding,
      level: developerLevel.id,
      recordId: input.activityRecordId,
      planRevision,
      plannedPaths,
      phasePaths,
      functionalAreas,
      areaRevision,
      areaEntries,
      aggregate: input.phaseId === null,
      completesChange,
    }),
  };
}

/** Each phase owns only its range, even though aggregate proof sees the cumulative CR tree. */
export async function phaseBaseOf(
  input: Pick<ScopePreparationInput, 'changeRequestId' | 'phaseId'>,
  crBase: string,
): Promise<string> {
  if (input.phaseId === null) return crBase;
  const phases = await getPhaseService().findByCrId(input.changeRequestId);
  const phase = phases.find((entry) => entry.id === input.phaseId);
  if (phase === undefined) throw new Error('The current phase identity is unavailable');
  if (phase.phaseNumber === 1) return crBase;
  const previous = phases.find((entry) => entry.phaseNumber === phase.phaseNumber - 1);
  if (previous?.commitSha == null) throw new Error('The preceding phase has no recorded commit');
  return previous.commitSha;
}
