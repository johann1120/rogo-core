// Approval and person acceptance refresh the same captured inputs without executing checks.
import type { CompletionAssessment, CompletionBinding } from '@rogo/api-schemas';

import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { commandKey } from '../../../shared/core/domain/command-key.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { assessCompletion } from '../doer-reviewer/completion-assessment.js';
import { CompletionAuthorizationStaleError } from '../doer-reviewer/completion-authorizations.js';
import {
  CHECK_FINGERPRINT_EXCLUSION,
  compareVerificationInputs,
  describeDrift,
} from '../domain/check-fingerprint.js';
import { resolveVerificationPolicy } from '../domain/verification-policy.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type { IVerificationRunner } from '../ports/VerificationRunner.port.js';
import { getVerificationRunner } from '../ports/VerificationRunner.port.js';
import type { DeliveredTreePort, DeliveredTreeTarget } from '../review-protocol/delivered-tree.js';
import { deliveredTreePort } from '../review-protocol/delivered-tree.js';
import {
  captureCheckFingerprint,
  comparisonInput,
  type TakenFingerprint,
} from './check-fingerprint.js';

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
      conditions: assessment.conditions.map((condition) =>
        condition.source.kind === 'verification'
          ? {
              ...condition,
              owner: { ...condition.owner, capability: 'environment_recovery' },
              permittedWork: [],
            }
          : condition,
      ),
      evidence: assessment.evidence.map(({ verificationDrift: _previous, ...fact }) => ({
        ...fact,
        state: 'unavailable',
        reason: error.reason,
        ...(error.drift === undefined ? {} : { verificationDrift: error.drift }),
      })),
      authorizations: [],
    });
  }
}

function assertVerificationCurrent(
  key: string,
  digests: CompletionBinding['verificationDigests'],
  actual: TakenFingerprint | null,
): void {
  const drift = compareVerificationInputs(
    digests === undefined ? { key } : { key, digests },
    actual && comparisonInput(actual),
  );
  if (drift !== undefined) throw new CompletionAuthorizationStaleError(describeDrift(drift), drift);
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
      throw new CompletionAuthorizationStaleError('The verification tree exclusions changed');
    const profile = binding.verificationProfile;
    if (profile !== 'completion' && profile !== 'phase' && profile !== 'managed')
      throw new CompletionAuthorizationStaleError(
        'The saved verification profile is not recognized',
      );
    const policy = resolveVerificationPolicy(ports.settings, profile);
    if (policy.error !== undefined)
      throw new CompletionAuthorizationStaleError('The verification policy cannot be resolved');
    const actual = await captureCheckFingerprint({
      target: { ...target, settings: ports.settings },
      options: policy.quickOptions,
      runner: ports.runner,
      git: ports.git,
      node: ports.node,
      platform: ports.platform,
    });
    assertVerificationCurrent(binding.verificationFingerprint, binding.verificationDigests, actual);
    return;
  }
  if (binding.tree === null) return;
  const actual = await ports.trees.underReview(target);
  if (actual === null || 'unreadable' in actual)
    throw new CompletionAuthorizationStaleError('The current delivery cannot be read');
  if (actual.exclusion !== binding.treeExclusion)
    throw new CompletionAuthorizationStaleError('The delivery tree exclusions changed');
  if (actual.tree !== binding.tree)
    throw new CompletionAuthorizationStaleError('The delivered files changed');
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
    if (repositoryId == null)
      throw new CompletionAuthorizationStaleError('The repository identity is missing');
    const repository = await getRepositoryService().findById(repositoryId);
    if (repository === null)
      throw new CompletionAuthorizationStaleError('The repository cannot be read');
    await assertCompletionBindingCurrent(assessment.binding, target, {
      runner: getVerificationRunner(),
      git: getGitService(),
      trees: deliveredTreePort(),
      settings: repository.settings,
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
    });
    assertManagedPlacement(assessment, repository.settings);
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
  if (profile !== 'managed' && profile !== 'phase')
    throw new CompletionAuthorizationStaleError(
      'The saved verification profile cannot prove phase checks',
    );
  if (assessment.transition === 'approve_aggregate' && profile !== 'managed')
    throw new CompletionAuthorizationStaleError('The aggregate requires managed verification');
  // Validate the receipt's declared execution placement. A managed receipt cannot lose its
  // required-script coverage merely because a phase reviewer consumes it.
  const placement = resolveVerificationPolicy(settings, profile);
  if (placement.error !== undefined)
    throw new CompletionAuthorizationStaleError(
      'The required verification policy cannot be resolved',
    );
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
    throw new CompletionAuthorizationStaleError(
      'The receipt no longer covers all required scripts',
    );
}
