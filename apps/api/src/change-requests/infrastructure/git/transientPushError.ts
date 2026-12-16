// The predicate lives in core (`core/domain/transient-push-error.ts`) so the failure
// classification reads the same list (_plans/change-request-agent-interface.md, 3.2).

import { setTimeout as sleepFor } from 'node:timers/promises';

import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import type { GitPushRetryPolicy } from '../../../shared/core/ports/GitService.port.js';
import { gitErrorForLog } from '../../../shared/infrastructure/git/git-failure.js';
import { gitLimitsOf } from '../../core/domain/git-limits.js';
import { isTransientPushError } from '../../core/domain/transient-push-error.js';

// Runs `push`, and again after each delay while it fails transiently. A
// rejection, or the last transient failure, is thrown as it came. A retry
// after a push that did land is a no-op: git answers "up to date". Each retry
// is logged at warn with its attempt, its delay and the error — scrubbed by the
// `err` serializer, and without simple-git's task, whose command line holds the
// authed URL a push is given as its remote.
export async function retryTransientPush(
  push: () => Promise<unknown>,
  sleep: (ms: number) => Promise<void> = sleepFor,
  policy: GitPushRetryPolicy | readonly number[] = gitLimitsOf(null).push,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await push();
      return;
    } catch (error) {
      const message = errorMessage(error);
      const delay = delayFor(policy, attempt);
      if (delay === undefined || !isTransientPushError(message)) throw error;
      getLogger().warn(
        { attempt: attempt + 1, delayMs: delay, err: gitErrorForLog(error) },
        'git.push.retry',
      );
      await sleep(delay);
    }
  }
}

function delayFor(
  policy: GitPushRetryPolicy | readonly number[],
  retry: number,
): number | undefined {
  if (!('maxRetries' in policy)) return policy.at(retry);
  return retry >= policy.maxRetries
    ? undefined
    : Math.min(policy.initialDelayMs * policy.backoffCoefficient ** retry, policy.maxDelayMs);
}

export { isTransientPushError } from '../../core/domain/transient-push-error.js';
