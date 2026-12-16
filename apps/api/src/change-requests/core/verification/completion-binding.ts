// Approval and person acceptance refresh the same captured inputs without executing checks.
import type { CompletionAssessment, CompletionBinding } from '@rogo/api-schemas';

import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { commandKey } from '../../../shared/core/domain/command-key.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { assessCompletion } from '../doer-reviewer/completion-assessment.js';
import { CompletionAuthorizationStaleError } from '../doer-reviewer/completion-authorizations.js';
import { CHECK_FINGERPRINT_EXCLUSION } from '../domain/check-fingerprint.js';
import { resolveVerificationPolicy } from '../domain/verification-policy.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type { IVerificationRunner } from '../ports/VerificationRunner.port.js';
import { getVerificationRunner } from '../ports/VerificationRunner.port.js';
import type { DeliveredTreePort, DeliveredTreeTarget } from '../review-protocol/delivered-tree.js';
import { deliveredTreePort } from '../review-protocol/delivered-tree.js';
import { captureCheckFingerprint } from './check-fingerprint.js';

/** A changed dependency invalidates its receipt; it does not turn failed work into proof. */
export async function revalidateCompletionAssessment(
  assessment: CompletionAssessment,
  current: () => Promise<void>,
): Promise<CompletionAssessment> {
  try {
    await current();
    return assessment;
  } catch (error) {
    if (!(error instanceof CompletionAuthorizationStaleError)) throw error;
    if (assessment.conditions === undefined || assessment.evidence === undefined) throw error;
    return assessCompletion({
      transition: assessment.transition,
      targetAttempt: assessment.targetAttempt,
      binding: assessment.binding,
      conditions: assessment.conditions,
      evidence: assessment.evidence.map((fact) => ({
        ...fact,
        state: 'unavailable',
        reason: 'The delivered inputs changed after this evidence was collected',
      })),
      authorizations: [],
    });
  }
}

export async function assertCompletionBindingCurrent(
  binding: CompletionBinding,
  target: DeliveredTreeTarget,
  ports: {
    runner: IVerificationRunner;
    git: Pick<IGitService, 'snapshotWorkingTree'>;
    trees: Pick<DeliveredTreePort, 'underReview'>;
    settings: Record<string, unknown>;
    node: string;
    platform: string;
  },
): Promise<void> {
  if (binding.verificationFingerprint !== null) {
    if (binding.treeExclusion !== CHECK_FINGERPRINT_EXCLUSION)
      throw new CompletionAuthorizationStaleError();
    const profile = binding.verificationProfile;
    if (profile !== 'completion' && profile !== 'phase' && profile !== 'managed')
      throw new CompletionAuthorizationStaleError();
    const policy = resolveVerificationPolicy(ports.settings, profile);
    if (policy.error !== undefined) throw new CompletionAuthorizationStaleError();
    const actual = await captureCheckFingerprint({
      target: { ...target, settings: ports.settings },
      options: policy.quickOptions,
      runner: ports.runner,
      git: ports.git,
      node: ports.node,
      platform: ports.platform,
    });
    if (actual?.key !== binding.verificationFingerprint)
      throw new CompletionAuthorizationStaleError();
    return;
  }
  if (binding.tree === null) return;
  const actual = await ports.trees.underReview(target);
  if (
    actual === null ||
    'unreadable' in actual ||
    actual.tree !== binding.tree ||
    actual.exclusion !== binding.treeExclusion
  )
    throw new CompletionAuthorizationStaleError();
}

/** Refresh a prepared receipt using its repository's actual settings; this executes no check. */
export async function revalidateRunCompletion(
  assessment: CompletionAssessment,
  target: DeliveredTreeTarget,
): Promise<CompletionAssessment> {
  if (assessment.binding.tree === null && assessment.binding.verificationFingerprint === null)
    return assessment;
  return revalidateCompletionAssessment(assessment, async () => {
    const cr =
      target.repositoryId == null
        ? await getChangeRequestService().findById(target.changeRequestId)
        : null;
    const repositoryId = target.repositoryId ?? cr?.repositoryId;
    if (repositoryId == null) throw new CompletionAuthorizationStaleError();
    const repository = await getRepositoryService().findById(repositoryId);
    if (repository === null) throw new CompletionAuthorizationStaleError();
    assertManagedPlacement(assessment, repository.settings);
    await assertCompletionBindingCurrent(assessment.binding, target, {
      runner: getVerificationRunner(),
      git: getGitService(),
      trees: deliveredTreePort(),
      settings: repository.settings,
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
    });
  });
}

function assertManagedPlacement(
  assessment: CompletionAssessment,
  settings: Record<string, unknown>,
): void {
  const conditions =
    assessment.conditions?.filter((condition) => condition.source.kind === 'verification') ?? [];
  if (conditions.length === 0 || assessment.transition === 'finish_attempt') return;
  const profile = assessment.binding.verificationProfile;
  if (profile !== 'managed' && profile !== 'phase') throw new CompletionAuthorizationStaleError();
  if (assessment.transition === 'approve_aggregate' && profile !== 'managed')
    throw new CompletionAuthorizationStaleError();
  // Validate the receipt's declared execution placement. A managed receipt cannot lose its
  // required-script coverage merely because a phase reviewer consumes it.
  const placement = resolveVerificationPolicy(settings, profile);
  if (placement.error !== undefined) throw new CompletionAuthorizationStaleError();
  if (placement.requiredScripts.length === 0) return;
  const commands = new Set(assessment.binding.commands.map((command) => commandKey(command)));
  const proofs = new Set(conditions.map((condition) => commandKey(condition.source.id)));
  if (
    assessment.binding.verificationProfile !== 'managed' ||
    placement.requiredScripts.some(
      (script) =>
        !commands.has(commandKey(script.command)) || !proofs.has(commandKey(script.command)),
    )
  )
    throw new CompletionAuthorizationStaleError();
}
