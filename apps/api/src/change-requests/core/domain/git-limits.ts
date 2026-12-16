// Git operations carry a CR's frozen bounds across their ports. Adapters never
// infer an owner from a branch or resolve today's settings for an existing CR.
import { type FrozenSettings, frozenValue } from '../../../platform/core/domain/settings/frozen.js';
import {
  GIT_PUSH_MAX_RETRIES,
  GIT_PUSH_RETRY_BACKOFF_COEFFICIENT,
  GIT_PUSH_RETRY_INITIAL_DELAY_MS,
  GIT_PUSH_RETRY_MAX_DELAY_MS,
  GITHUB_MERGE_ATTEMPTS,
  GITHUB_MERGE_BACKOFF_MS,
} from '../../../platform/core/domain/settings/review-and-ship.js';
import { getFrozenSettings } from '../../../platform/core/ports/FrozenSettings.port.js';
import type { GitIntegrationLimits } from '../ports/ChangeIntegrator.port.js';

export function gitLimitsOf(frozen: FrozenSettings | null): GitIntegrationLimits {
  return {
    push: {
      maxRetries: frozenValue(frozen, GIT_PUSH_MAX_RETRIES),
      initialDelayMs: frozenValue(frozen, GIT_PUSH_RETRY_INITIAL_DELAY_MS),
      backoffCoefficient: frozenValue(frozen, GIT_PUSH_RETRY_BACKOFF_COEFFICIENT),
      maxDelayMs: frozenValue(frozen, GIT_PUSH_RETRY_MAX_DELAY_MS),
    },
    mergeAttempts: frozenValue(frozen, GITHUB_MERGE_ATTEMPTS),
    mergeBackoffMs: frozenValue(frozen, GITHUB_MERGE_BACKOFF_MS),
  };
}

export async function gitLimitsForCr(changeRequestId: string): Promise<GitIntegrationLimits> {
  return gitLimitsOf(await getFrozenSettings().read(changeRequestId));
}
