// Whether a subscription harness is logged in on this environment
// (_plans/subscription-fallback/design.md, D2, D5 rule 1). One answer per
// harness, registered beside the harness in the composition root — the gate
// finds it by harness id without branching on one. A link whose harness has
// no login is skipped (`needs_login`) before a run is spent finding out.
//
// A login is a PLAN login: Codex's API-key login, or an API key standing in
// for a Grok plan, is no login (D12).

import type { HarnessId } from '../../../agent-execution/core/domain/execution-profile.js';
import { getLogger } from '../../../logger.js';

export interface ISubscriptionLogin {
  hasLogin(): Promise<boolean>;
}

const _byHarness = new Map<HarnessId, ISubscriptionLogin>();

export function registerSubscriptionLogin(harness: HarnessId, impl: ISubscriptionLogin): void {
  _byHarness.set(harness, impl);
}

// A harness with nothing registered has no way to log in here: no login.
export async function hasSubscriptionLogin(harness: HarnessId): Promise<boolean> {
  const login = _byHarness.get(harness);
  if (login === undefined) return false;
  try {
    return await login.hasLogin();
  } catch (error: unknown) {
    getLogger().warn({ err: error, loginHarness: harness }, 'subscription.login_check_failed');
    return false;
  }
}

export function resetSubscriptionLogins(): void {
  _byHarness.clear();
}
