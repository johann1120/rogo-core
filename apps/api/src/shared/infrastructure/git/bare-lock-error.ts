// Whether a failed fetch into a shared bare clone lost a race for one of its
// lock files, and is worth trying again (_plans/chats-read-code.md 1.5).
//
// The api and the worker each build their own SimpleGitService, and develop
// binds the same bares as local, so two processes can fetch one bare at once.
// Git updates each ref under `<ref>.lock` (and the config under
// `config.lock`); the fetch that loses reads one of the messages below while
// the winner's update lands. A second try after a short wait finds the lock
// gone and the refs current. Nothing else is retried here: a dropped
// connection or an auth failure gets no second try from this helper.
import { setTimeout as sleepFor } from 'node:timers/promises';

import { errorMessage } from '@rogo/api-schemas/primitives';

const LOCK_RACES: readonly RegExp[] = [
  /cannot lock ref/i,
  /unable to create '[^']*\.lock': file exists/i,
  /unable to update local ref/i,
  /is at [0-9a-f]+ but expected/i,
  /could not lock config file/i,
];

export function isBareLockError(message: string): boolean {
  return LOCK_RACES.some((pattern) => pattern.test(message));
}

// Between attempts: three retries after the first try. Short, because the
// winner of the race is a fetch of the same bare and holds its locks briefly.
export const BARE_LOCK_RETRY_DELAYS_MS: readonly number[] = [500, 2000, 5000];

// Runs `run`, and again after each delay while it fails on a lock race. Any
// other failure, or the last lock race, is thrown as it came.
export async function retryBareLock<T>(
  run: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = sleepFor,
  delaysMs: readonly number[] = BARE_LOCK_RETRY_DELAYS_MS,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const message = errorMessage(error);
      const delay = delaysMs.at(attempt);
      if (delay === undefined || !isBareLockError(message)) throw error;
      await sleep(delay);
    }
  }
}
