// What each model request of a run cost, found out after the run
// (pipeline-efficiency #15). No harness prices its requests: dsh's model
// library ignores the gateway's inline cost, and the one place that knows the
// charge is the provider ROUTE the request went through — so pricing is a
// question put to the route, keyed on the route and never on a harness id.
//
// Best-effort by contract: `price` NEVER throws and never fails a step. A
// request it cannot price comes back `null` (billed, amount unknown), and the
// session that holds it stays unpriced rather than summing a partial bill
// (`core/domain/request-cost.ts`).

import type {
  ModelRequest,
  RequestCostSource,
} from '../../../agent-execution/core/domain/agent.js';
import type { ProfileAuthMode } from '../../../agent-execution/core/domain/execution-profile.js';

export interface PriceRequestsInput {
  readonly requests: readonly ModelRequest[];
  // The route the run was pointed at (`RunResult.provider`). A request that
  // recorded no route of its own — one that never got a response — was sent
  // through this one.
  readonly route: string | null;
  // How the run authenticated. `none` is an unauthenticated route: free.
  readonly authMode: ProfileAuthMode | null;
  // The activity's cancellation: pricing stops, and what is left stays unpriced.
  readonly signal?: AbortSignal;
}

export interface RequestPrice {
  // USD; 0 = free; null = not priced.
  readonly costUsd: number | null;
  // Set only when `costUsd` is a number that somebody billed: `charged` from
  // the provider's own record, `estimated` from the route's rates.
  readonly costSource: RequestCostSource | null;
}

export interface IModelRequestPricer {
  // One price per request, in the same order.
  price(input: PriceRequestsInput): Promise<RequestPrice[]>;
}

let _impl: IModelRequestPricer | undefined;

export function registerModelRequestPricer(impl: IModelRequestPricer): void {
  _impl = impl;
}

// Null when none is wired — deliberately not a throw, unlike the other ports:
// pricing is best-effort, and a process with no routes to ask (a unit test, a
// replayed cassette) leaves every request unpriced and each run's own figure
// standing, exactly as before pricing existed.
export function getModelRequestPricer(): IModelRequestPricer | null {
  return _impl ?? null;
}

export function resetModelRequestPricer(): void {
  _impl = undefined;
}
