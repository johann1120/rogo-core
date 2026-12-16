// The IPlanMonths contract against the in-memory fake — part of `pnpm check`. Its twin over the
// published view is test/e2e/models/plan-month.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import {
  FakePlanMonths,
  type FakePlanRequest,
} from '../../src/shared/core/ports/__fakes__/FakePlanMonths.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describePlanMonthsContract } from './PlanMonths.contract.js';

describePlanMonthsContract('FakePlanMonths', () => {
  const store = createInMemoryStore();
  const requests: FakePlanRequest[] = [];
  const prices = new Map<string, number | null>();
  return Promise.resolve({
    port: new FakePlanMonths(store, {
      requests: () => requests,
      priceOf: (id) => prices.get(id) ?? null,
    }),
    plans: ['claude_code', 'codex'] as const,
    seedSession: (session) => {
      const id = randomUUID();
      store.agentSessions.set(id, {
        id,
        activityRecordId: randomUUID(),
        agentId: randomUUID(),
        status: session.status ?? 'success',
        authMode: session.subscriptionId === null ? null : 'subscription',
        subscriptionId: session.subscriptionId,
        tokensInput: session.tokensInput,
        tokensOutput: session.tokensOutput,
        tokensCachedInput: session.tokensCachedInput,
        apiCostUsd: session.apiCostUsd,
        model: session.model,
        errorMessage: null,
        metadata: {},
        startedAt: session.startedAt,
        endedAt: session.status === 'active' ? null : session.startedAt,
      });
      for (const r of session.requests ?? []) {
        requests.push({
          agentSessionId: id,
          costUsd: r.costUsd,
          costSource: r.costUsd === null ? null : 'estimated',
          tokensCachedInput: r.tokensCachedInput,
        });
      }
      return Promise.resolve();
    },
    setPrice: (id, usd) => {
      prices.set(id, usd);
      return Promise.resolve();
    },
    reset: () => {
      store.agentSessions.clear();
      requests.length = 0;
      prices.clear();
      return Promise.resolve();
    },
  });
});
