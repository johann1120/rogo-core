// Which subscriptions the assignments use (_plans/subscription-fallback/design.md,
// D11): the harnesses an agent named by any assignment runs on, as its main or as
// a fallback. The readiness check fails only for these. An agent that sits only on
// a review panel is named by an assignment too (_plans/review-panels.md, 2.6).

import type { PrismaClient } from '@prisma/client';

import type { HarnessId } from '../../../../agent-execution/core/domain/execution-profile.js';
import { subscriptionHarnessesOf } from '../../../core/domain/subscriptions/chain.js';

export async function subscriptionHarnessesInUse(
  prisma: PrismaClient,
): Promise<ReadonlySet<HarnessId>> {
  const agents = await prisma.agent.findMany({
    where: { OR: [{ activityAgents: { some: {} } }, { panelMemberships: { some: {} } }] },
    select: { harness: true, subscriptionFallbacks: true },
  });
  return new Set(
    agents.flatMap((agent) => subscriptionHarnessesOf(agent.harness, agent.subscriptionFallbacks)),
  );
}
