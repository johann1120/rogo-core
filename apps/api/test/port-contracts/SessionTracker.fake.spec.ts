// The ISessionTracker contract against the in-memory fake — part of `pnpm check`. Its Prisma twin
// is test/e2e/agent-execution/session-tracker.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import { FakeSessionTracker } from '../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describeSessionTrackerContract } from './SessionTracker.contract.js';

describeSessionTrackerContract('FakeSessionTracker', () => {
  const store = createInMemoryStore();
  return Promise.resolve({
    port: new FakeSessionTracker(store),
    // The fake holds no records: a session names its record by id only.
    seedRecord: () => Promise.resolve({ activityRecordId: randomUUID(), agentId: randomUUID() }),
    readSession: (id) => {
      const row = store.agentSessions.get(id);
      return Promise.resolve(
        row === undefined
          ? null
          : {
              status: row.status,
              tokensInput: row.tokensInput,
              tokensOutput: row.tokensOutput,
              apiCostUsd: row.apiCostUsd,
              model: row.model,
              answeredModel: row.answeredModel ?? null,
              errorMessage: row.errorMessage,
              stopReason: row.stopReason ?? null,
              numTurns: row.numTurns ?? null,
              tokensCachedInput: row.tokensCachedInput ?? null,
              authMode: row.authMode ?? null,
              subscriptionId: row.subscriptionId ?? null,
              startedAt: row.startedAt,
              ended: row.endedAt !== null,
            },
      );
    },
    reset: () => {
      store.agentSessions.clear();
      return Promise.resolve();
    },
  });
});
