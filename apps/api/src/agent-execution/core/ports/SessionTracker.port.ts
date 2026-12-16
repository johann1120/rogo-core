// Brackets one logical agent run. BaseAgent calls startSession once and
// endSession once across all retry attempts (P4-D9). Writes to the
// agent_sessions table.

import type {
  EndSessionParams,
  StartSessionParams,
} from '../../../change-requests/core/domain/inputs.js';
import type { TokenUsage } from '../domain/agent.js';

// What a drive that died hard spent, as the next drive of its session measured it: its tokens,
// from the harness's own cumulative record (01-session-resume, Decision 4).
export interface InterruptedSpend {
  readonly usage: TokenUsage;
  readonly errorMessage: string;
}

export interface ContinuationSessionSpend {
  readonly usage: TokenUsage | null;
  readonly knownCostUsd: number | null;
  readonly segments: readonly Record<string, unknown>[];
}

export interface ISessionTracker {
  // Exact old row + record, active-only CAS. Unknown hard-death intervals remain unpriced.
  repairContinuationSession?(
    agentSessionId: string,
    activityRecordId: string,
    spend: ContinuationSessionSpend,
  ): Promise<boolean>;
  startSession(params: StartSessionParams): Promise<{ id: string }>;
  // Names (or clears) the subscription an ACTIVE row's spend counts against — the subscription
  // gate's stamp when it takes a lease, and its re-stamp on failover (tokens-and-cost-everywhere
  // 6.1). Touches that one row only, never its spend; repeating it changes nothing. False when no
  // active row has the id (ended, or gone).
  stampSubscription(id: string, subscriptionId: string | null): Promise<boolean>;
  endSession(id: string, result: EndSessionParams): Promise<void>;
  // Closes the record's session rows still `active` — a drive that died hard never ended its own
  // — as `failed`, with what it spent. Returns how many rows it closed.
  fileInterruptedSpend?(activityRecordId: string, spend: InterruptedSpend): Promise<number>;
}

let _impl: ISessionTracker | undefined;

export function registerSessionTracker(impl: ISessionTracker): void {
  _impl = impl;
}

export function getSessionTracker(): ISessionTracker {
  if (!_impl) {
    throw new Error('ISessionTracker not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetSessionTracker(): void {
  _impl = undefined;
}
