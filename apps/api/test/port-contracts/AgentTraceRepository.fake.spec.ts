// The IAgentTraceRepository contract against the in-memory fake — part of
// `pnpm check`. Its Prisma twin is test/e2e/agent-execution/agent-trace-repository.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import { FakeAgentTraceRepository } from '../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';

import { describeAgentTraceContract } from './AgentTraceRepository.contract.js';

// Session then index, as the table orders them; a uuid sorts as its lowercase hex.
function bySessionThenIndex(
  a: { agentSessionId: string; index: number },
  b: { agentSessionId: string; index: number },
): number {
  if (a.agentSessionId === b.agentSessionId) return a.index - b.index;
  return a.agentSessionId < b.agentSessionId ? -1 : 1;
}

describeAgentTraceContract('FakeAgentTraceRepository', () => {
  const port = new FakeAgentTraceRepository();
  return Promise.resolve({
    port,
    // The fake holds no sessions: a turn names its session by id only.
    seedActivitySession: () =>
      Promise.resolve({
        agentSessionId: randomUUID(),
        activityRecordId: randomUUID(),
        changeRequestId: randomUUID(),
      }),
    seedFeatureSession: () => Promise.resolve(randomUUID()),
    // The fake keeps each request as recorded; its cost reads at the column's
    // scale, as Postgres would return it.
    storedActivityRequests: (activityRecordId) =>
      Promise.resolve(
        port.requests
          .filter((r) => r.activityRecordId === activityRecordId)
          .toSorted(bySessionThenIndex)
          .map((r) => ({
            agentSessionId: r.agentSessionId,
            index: r.index,
            startIsNull: r.startedAt === null,
            startedAt: r.startedAt,
            costUsd: r.costUsd === null || r.costUsd === undefined ? null : r.costUsd.toFixed(10),
            costSource: r.costSource ?? null,
          })),
      ),
    reset: () => {
      port.rows.length = 0;
      port.requests.length = 0;
      return Promise.resolve();
    },
  });
});
