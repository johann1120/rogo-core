// `IPlanMonths` over the in-memory store (tokens-and-cost-everywhere 6.3): the month's stamped
// sessions added up through `sessionCostOf` — the rule the view's SQL restates — so the shared
// contract (`test/port-contracts/PlanMonths.contract.ts`), run against this fake and against the
// view, holds the two to the same answers. The store keeps no model requests, so the fake takes
// them, and the plans' prices, from its maker.

import { type CostedRequest, sessionCostOf } from '../../../../models/core/domain/session-cost.js';
import type { IPlanMonths, PlanMonthRow } from '../../../../models/core/ports/PlanMonths.port.js';
import type { AgentSessionRow } from './store/agents.js';
import type { InMemoryStore } from './store.js';

export interface FakePlanRequest extends CostedRequest {
  readonly agentSessionId: string;
}

export interface FakePlanMonthsSources {
  readonly requests?: () => readonly FakePlanRequest[];
  readonly priceOf?: (subscriptionId: string) => number | null;
}

const monthOfDate = (at: Date): string => at.toISOString().slice(0, 7);

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export class FakePlanMonths implements IPlanMonths {
  constructor(
    private readonly store: InMemoryStore,
    private readonly sources: FakePlanMonthsSources = {},
  ) {}

  readMonth(month: string): Promise<PlanMonthRow[]> {
    const requests = this.sources.requests?.() ?? [];
    const groups = new Map<string, Mutable<PlanMonthRow>>();
    for (const session of this.store.agentSessions.values()) {
      const subscriptionId = session.subscriptionId ?? null;
      if (subscriptionId === null || monthOfDate(session.startedAt) !== month) continue;
      const model = session.answeredModel ?? session.model;
      const key = `${subscriptionId}\n${model ?? ''}`;
      const row = groups.get(key) ?? this.emptyRow(month, subscriptionId, model);
      groups.set(key, row);
      this.add(
        row,
        session,
        requests.filter((r) => r.agentSessionId === session.id),
      );
    }
    return Promise.resolve(
      [...groups.values()].toSorted(
        (a, b) =>
          a.subscriptionId.localeCompare(b.subscriptionId) ||
          Number(a.model === null) - Number(b.model === null) ||
          (a.model ?? '').localeCompare(b.model ?? ''),
      ),
    );
  }

  private emptyRow(
    month: string,
    subscriptionId: string,
    model: string | null,
  ): Mutable<PlanMonthRow> {
    return {
      month,
      subscriptionId,
      model,
      planPriceUsdMonthly: this.sources.priceOf?.(subscriptionId) ?? null,
      sessions: 0,
      runningSessions: 0,
      unpricedSessions: 0,
      estimatedUsd: 0,
      unpricedKnownUsd: 0,
      tokensIn: 0,
      tokensOut: 0,
      tokensCached: 0,
      cacheKnownTokensIn: 0,
      cacheUnknownSessions: 0,
      pricedTokensIn: 0,
      pricedTokensOut: 0,
    };
  }

  private add(
    row: Mutable<PlanMonthRow>,
    session: AgentSessionRow,
    requests: readonly FakePlanRequest[],
  ): void {
    const cost = sessionCostOf(
      {
        authMode: session.authMode ?? null,
        hasSubscriptionLink: false,
        provider: session.provider ?? null,
        model: session.answeredModel ?? session.model,
        apiCostUsd: session.apiCostUsd,
        tokensInput: session.tokensInput,
        tokensOutput: session.tokensOutput,
        tokensCachedInput: session.tokensCachedInput ?? null,
      },
      requests,
    );
    row.sessions += 1;
    if (session.status === 'active') row.runningSessions += 1;
    if (cost.usd === null) {
      row.unpricedSessions += 1;
      row.unpricedKnownUsd += cost.knownUsd;
    } else {
      row.estimatedUsd += cost.usd;
      row.pricedTokensIn += session.tokensInput;
      row.pricedTokensOut += session.tokensOutput;
    }
    row.tokensIn += session.tokensInput;
    row.tokensOut += session.tokensOutput;
    if (cost.tokens.cached === null) {
      row.cacheUnknownSessions += 1;
    } else {
      row.tokensCached += cost.tokens.cached;
      row.cacheKnownTokensIn += session.tokensInput;
    }
  }
}
