// The production executor over a spec's Prisma (one-cr-store 10.1): the executor reaches its
// attempts only through `ICrStore.attempts`, so the spec's Prisma — a stub recording each call, or
// a harness client — is registered as the store's attempts first (`attemptsThrough`), and the
// executor is built as wiring.ts builds it.

import type { ICrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { ActivityExecutor } from '../../src/change-requests/infrastructure/agents/execution/activity-executor.js';
import type { EvidenceAssignment } from '../../src/change-requests/infrastructure/agents/execution/review-experiment.js';
import type { IEventPublisher } from '../../src/shared/core/ports/EventPublisher.port.js';

import { attemptsThrough } from './attempts-through.js';

export function executorOver(
  publisher: IEventPublisher,
  prisma: unknown,
  others?: ICrStore,
  evidence?: EvidenceAssignment,
): ActivityExecutor {
  attemptsThrough(prisma, others);
  return new ActivityExecutor(publisher, undefined, evidence);
}
